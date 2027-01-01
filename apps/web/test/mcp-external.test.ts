import type { OAuthClientInformationMixed } from "@modelcontextprotocol/client";
import {
	Client,
	StreamableHTTPClientTransport,
	UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { authApi, connectAgent, MemoryProvider, redirectUrl } from "./mcp-client";
import { decodeServerFn, serverFnRequest } from "./server-fn";

// The staging-gated external façade end to end: discovery, workspace-pinned consent,
// curated read-only tools, cross-workspace refusal and mixed-scope authorization refusal.

const origin = "https://agents-external.test";
let agents: Awaited<ReturnType<typeof startAgents>>;
const quotaClock = Date.now();

beforeAll(async () => {
	agents = await startAgents(origin, {
		settings: { EXTERNAL_MCP: "1", EXTERNAL_MCP_RATE_LIMIT_NOW: String(quotaClock) },
	});
});

afterAll(async () => {
	await agents?.dispose();
});

async function connectExternal(
	cookie: string,
	workspaceId: string,
	seed?: OAuthClientInformationMixed,
	clientIp?: string,
) {
	const provider = new MemoryProvider();
	if (seed) provider.saveClientInformation(seed);
	const transport = () =>
		new StreamableHTTPClientTransport(new URL(`${origin}/mcp/external`), {
			authProvider: provider,
			fetch: agents.fetch,
			requestInit: clientIp ? { headers: { "cf-connecting-ip": clientIp } } : undefined,
		});
	const client = new Client({ name: "external-test", version: "1.0.0" });
	await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
	const authorize = provider.authorizationUrl;
	if (!authorize) throw new Error("The client was never sent to authorize");
	expect(authorize.searchParams.get("resource")).toBe(`${origin}/mcp/external`);
	expect(authorize.searchParams.get("scope")).toContain("agents:external-read");
	const toWorkspace = await agents.fetch(authorize, {
		headers: { cookie, accept: "application/json" },
	});
	expect(toWorkspace.status).toBe(200);
	const choose = new URL(((await toWorkspace.json()) as { url: string }).url, origin);
	expect(choose.pathname).toBe("/oauth/workspace");
	const chosen = await authApi(agents, origin, "/oauth2/choose-external-workspace", cookie, {
		workspaceId,
		oauth_query: choose.search.slice(1),
	});
	const { oauthQuery } = (await chosen.json()) as { oauthQuery: string };
	const continued = await authApi(agents, origin, "/oauth2/continue", cookie, {
		postLogin: true,
		oauth_query: oauthQuery,
	});
	const consent = new URL(((await continued.json()) as { url: string }).url, origin);
	expect(consent.pathname).toBe("/oauth/consent");
	const decision = await authApi(agents, origin, "/oauth2/consent", cookie, {
		accept: true,
		oauth_query: consent.search.slice(1),
	});
	const callback = new URL(((await decision.json()) as { url: string }).url);
	expect(`${callback.origin}${callback.pathname}`).toBe(redirectUrl);
	await transport().finishAuth(callback.searchParams);
	await client.connect(transport());
	return { client, provider };
}

type BatchResult = {
	result?: { isError?: boolean; content?: unknown };
	error?: { message?: string };
};

// One batch request carries the many calls a quota test needs, so a test does not depend on
// thirty separate round trips finishing inside one rate-limit minute.
async function batchToolCalls(
	token: string,
	calls: { name: string; arguments: Record<string, unknown> }[],
	clientIp?: string,
): Promise<BatchResult[]> {
	const body = calls.map((call, index) => ({
		jsonrpc: "2.0",
		id: index + 1,
		method: "tools/call",
		params: call,
	}));
	const response = await agents.fetch(`${origin}/mcp/external`, {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			...(clientIp ? { "cf-connecting-ip": clientIp } : {}),
		},
		body: JSON.stringify(body),
	});
	expect(response.status).toBe(200);
	const text = await response.text();
	if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
		const results: BatchResult[] = [];
		for (const line of text.split("\n")) {
			if (line.startsWith("data:")) {
				const parsed = JSON.parse(line.slice(5).trim()) as BatchResult & { id?: number };
				if (parsed.id !== undefined) results.push(parsed);
			}
		}
		return results;
	}
	return JSON.parse(text) as BatchResult[];
}

describe("the read-only external MCP façade", () => {
	it("discovers, consents to one workspace, exposes only curated reads and refuses writes", async () => {
		const owner = await signUp(agents, origin, "external-owner");
		const workspaceId = await createWorkspace(agents, origin, owner.headers, "approved-space");
		await createWorkspace(agents, origin, owner.headers, "other-space");

		const metadata = await agents.fetch(
			`${origin}/.well-known/oauth-protected-resource/mcp/external`,
		);
		expect(metadata.status).toBe(200);
		expect(await metadata.json()).toMatchObject({
			resource: `${origin}/mcp/external`,
			authorization_servers: [`${origin}/api/auth`],
			dpop_signing_alg_values_supported: ["EdDSA", "ES256", "ES512", "PS256", "RS256"],
			dpop_bound_access_tokens_required: false,
			scopes_supported: ["agents:external-read"],
		});
		const operatorMetadata = await agents.fetch(
			`${origin}/.well-known/oauth-protected-resource/mcp`,
		);
		expect(operatorMetadata.status).toBe(200);
		const operatorResource = (await operatorMetadata.json()) as {
			scopes_supported?: string[];
			dpop_signing_alg_values_supported?: string[];
			dpop_bound_access_tokens_required?: boolean;
		};
		expect(operatorResource.scopes_supported).toEqual(["agents", "agents:run", "agents:code"]);
		expect(operatorResource.dpop_signing_alg_values_supported).toEqual([
			"EdDSA",
			"ES256",
			"ES512",
			"PS256",
			"RS256",
		]);
		expect(operatorResource.dpop_bound_access_tokens_required).toBe(false);
		const rootMetadata = await agents.fetch(`${origin}/.well-known/oauth-protected-resource`);
		expect(rootMetadata.status).toBe(200);
		const rootResource = (await rootMetadata.json()) as {
			resource?: string;
			scopes_supported?: string[];
		};
		expect(rootResource.resource).toBe(`${origin}/mcp`);
		expect(rootResource.scopes_supported).toEqual(["agents", "agents:run", "agents:code"]);
		const operatorScopes = operatorResource.scopes_supported;
		expect(operatorScopes).not.toContain("agents:external-read");

		const unauthenticated = await agents.fetch(`${origin}/mcp/external`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(unauthenticated.status).toBe(401);

		const { client, provider } = await connectExternal(owner.headers.cookie, workspaceId);
		const { tools } = await client.listTools();
		expect(tools.map((tool) => tool.name).sort()).toEqual(["get_run", "list_workspaces"]);
		const listed = (await client.callTool({ name: "list_workspaces", arguments: {} }))
			.structuredContent as { workspaces: { slug: string }[] };
		expect(listed.workspaces).toEqual([
			expect.objectContaining({ slug: "approved-space", role: "owner" }),
		]);

		const crossWorkspace = await client.callTool({
			name: "get_run",
			arguments: { workspace: "other-space", runId: "missing-run" },
		});
		expect(crossWorkspace.isError).toBe(true);
		expect(JSON.stringify(crossWorkspace.content)).toContain(
			"not approved for this external MCP grant",
		);
		await expect(
			client.callTool({
				name: "run_agent",
				arguments: { workspace: "approved-space", agent: "a", task: "x", requestId: "r" },
			}),
		).rejects.toThrow();

		const rows = await agents.db
			.prepare(
				"SELECT tool, outcome, workspace_slug, workspace_id FROM external_mcp_audit WHERE client_id = ?",
			)
			.bind(provider.client?.client_id ?? "")
			.all<{
				tool: string;
				outcome: string;
				workspace_slug: string | null;
				workspace_id: string | null;
			}>();
		expect(
			rows.results?.every(
				(row: { workspace_id: string | null }) => row.workspace_id === workspaceId,
			),
		).toBe(true);
		expect(rows.results).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ tool: "list_workspaces", outcome: "success" }),
				expect.objectContaining({
					tool: "get_run",
					outcome: "refused",
					workspace_slug: "other-space",
				}),
				expect.objectContaining({
					tool: "run_agent",
					outcome: "refused",
					workspace_slug: "approved-space",
				}),
			]),
		);

		const reconnected = new Client({ name: "external-reconnect-test", version: "1.0.0" });
		await reconnected.connect(
			new StreamableHTTPClientTransport(new URL(`${origin}/mcp/external`), {
				authProvider: provider,
				fetch: agents.fetch,
			}),
		);
		expect((await reconnected.listTools()).tools.map((tool) => tool.name).sort()).toEqual([
			"get_run",
			"list_workspaces",
		]);
		await reconnected.close();

		const refreshed = await agents.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: provider.client?.client_id ?? "",
				refresh_token: provider.savedTokens?.refresh_token ?? "",
				resource: `${origin}/mcp/external`,
			}),
		});
		expect(refreshed.status).toBe(200);
		const renewed = (await refreshed.json()) as { access_token?: string };
		const renewedCall = await agents.fetch(`${origin}/mcp/external`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${renewed.access_token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(renewedCall.status).toBe(200);

		await agents.db
			.prepare("DELETE FROM oauth_consent WHERE client_id = ? AND user_id = ?")
			.bind(provider.client?.client_id ?? "", owner.userId)
			.run();
		const revoked = await agents.fetch(`${origin}/mcp/external`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${provider.savedTokens?.access_token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(revoked.status).toBe(401);
		await client.close();
	});

	it("summarizes the signed workspace even when another workspace is active", async () => {
		const owner = await signUp(agents, origin, "summary-owner");
		const signedWorkspaceId = await createWorkspace(agents, origin, owner.headers, "signed-space");
		const activeWorkspaceId = await createWorkspace(agents, origin, owner.headers, "active-space");
		await agents.db
			.prepare("UPDATE session SET active_organization_id = ? WHERE user_id = ?")
			.bind(activeWorkspaceId, owner.userId)
			.run();

		const provider = new MemoryProvider();
		const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp/external`), {
			authProvider: provider,
			fetch: agents.fetch,
			requestInit: { headers: { "cf-connecting-ip": "203.0.113.231" } },
		});
		const client = new Client({ name: "summary-test", version: "1.0.0" });
		await expect(client.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);
		const authorize = provider.authorizationUrl;
		if (!authorize || !provider.client) throw new Error("The client was never sent to authorize");
		const toWorkspace = await agents.fetch(authorize, {
			headers: { cookie: owner.headers.cookie, accept: "application/json" },
		});
		expect(toWorkspace.status).toBe(200);
		const choose = new URL(((await toWorkspace.json()) as { url: string }).url, origin);
		const chosen = await authApi(
			agents,
			origin,
			"/oauth2/choose-external-workspace",
			owner.headers.cookie,
			{
				workspaceId: signedWorkspaceId,
				oauth_query: choose.search.slice(1),
			},
		);
		const { oauthQuery } = (await chosen.json()) as { oauthQuery: string };
		const continued = await authApi(agents, origin, "/oauth2/continue", owner.headers.cookie, {
			postLogin: true,
			oauth_query: oauthQuery,
		});
		const consent = new URL(((await continued.json()) as { url: string }).url, origin);
		expect(consent.pathname).toBe("/oauth/consent");

		const response = await agents.fetch(
			serverFnRequest(origin, "getConsentRequest", {
				method: "GET",
				data: {
					clientId: provider.client.client_id,
					oauthQuery: consent.search.slice(1),
				},
				headers: { origin, cookie: owner.headers.cookie },
			}),
		);
		expect(response.status).toBe(200);
		const payload = decodeServerFn(await response.json()) as {
			result: { workspaceName?: string | null } | null;
		};
		expect(payload.result?.workspaceName).toBe("signed-space");
		await client.close();
	});

	it("checks operator grant revocation on /mcp while the gate is on", async () => {
		const owner = await signUp(agents, origin, "operator-revoke-owner");
		const provider = new MemoryProvider();
		const operator = await connectAgent(agents, origin, owner.headers.cookie, provider);
		expect((await operator.listTools()).tools.length).toBeGreaterThan(0);
		await operator.close();

		await agents.db
			.prepare("DELETE FROM oauth_consent WHERE client_id = ? AND user_id = ?")
			.bind(provider.client?.client_id ?? "", owner.userId)
			.run();
		const revoked = await agents.fetch(`${origin}/mcp`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${provider.savedTokens?.access_token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(revoked.status).toBe(401);
	});

	it("refuses mixed operator and external scopes at authorize time", async () => {
		const owner = await signUp(agents, origin, "mixed-owner");
		const provider = new MemoryProvider();
		const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp/external`), {
			authProvider: provider,
			fetch: agents.fetch,
		});
		const client = new Client({ name: "mixed-scope-test", version: "1.0.0" });
		await expect(client.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);
		if (!provider.client) throw new Error("registration did not happen");
		const mixed = new URL(`${origin}/api/auth/oauth2/authorize`);
		mixed.search = new URLSearchParams({
			response_type: "code",
			client_id: provider.client.client_id,
			redirect_uri: redirectUrl,
			scope: "openid offline_access agents agents:external-read",
			resource: `${origin}/mcp/external`,
			code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
			code_challenge_method: "S256",
			state: "mixed",
		}).toString();
		const response = await agents.fetch(mixed, {
			headers: { cookie: owner.headers.cookie },
			redirect: "manual",
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			message: "External read access cannot be combined with operator access",
		});

		const baseParameters = new URLSearchParams({
			response_type: "code",
			client_id: provider.client.client_id,
			redirect_uri: redirectUrl,
			scope: "openid offline_access agents agents:external-read",
			resource: `${origin}/mcp`,
			code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
			code_challenge_method: "S256",
			state: "mixed-post",
		});
		const posted = await agents.fetch(`${origin}/api/auth/oauth2/authorize?scope=openid`, {
			method: "POST",
			headers: {
				cookie: owner.headers.cookie,
				origin,
				"content-type": "application/x-www-form-urlencoded",
			},
			body: baseParameters,
			redirect: "manual",
		});
		expect(posted.status).toBe(400);
		expect(await posted.json()).toMatchObject({
			message: "External read access cannot be combined with operator access",
		});

		const noScope = new URL(`${origin}/api/auth/oauth2/authorize`);
		noScope.search = new URLSearchParams({
			response_type: "code",
			client_id: provider.client.client_id,
			redirect_uri: redirectUrl,
			resource: `${origin}/mcp`,
			code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
			code_challenge_method: "S256",
			state: "mixed-default",
		}).toString();
		const defaulted = await agents.fetch(noScope, {
			headers: { cookie: owner.headers.cookie },
			redirect: "manual",
		});
		expect(defaulted.status).toBe(400);
		expect(await defaulted.json()).toMatchObject({
			message: "External read access cannot be combined with operator access",
		});
		await client.close();
	});

	it("limits refused-call audit writes after the workspace quota is used up", async () => {
		const owner = await signUp(agents, origin, "quota-owner");
		const workspaceId = await createWorkspace(agents, origin, owner.headers, "quota-space");
		const { client, provider } = await connectExternal(owner.headers.cookie, workspaceId);
		const tooLarge = JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/list",
			padding: "x".repeat(1024 * 1024),
		});
		const large = await agents.fetchLarge(`${origin}/mcp/external`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${provider.savedTokens?.access_token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: tooLarge,
		});
		expect(large.status).toBe(413);
		expect(await large.json()).toEqual({
			jsonrpc: "2.0",
			error: { code: -32000, message: "External MCP request is too large" },
			id: null,
		});

		const firstCalls = await batchToolCalls(
			provider.savedTokens?.access_token ?? "",
			Array.from({ length: 25 }, () => ({ name: "list_workspaces", arguments: {} })),
		);
		expect(firstCalls).toHaveLength(25);
		for (const call of firstCalls) expect(call.result?.isError).not.toBe(true);

		// Hidden calls consume quota like visible ones: 25 accepted plus 10 hidden pass the
		// 30-a-minute workspace quota, so the next visible call only fails when they count.
		const hidden = Array.from({ length: 10 }, (_, n) => ({
			jsonrpc: "2.0",
			id: n + 100,
			method: "tools/call",
			params: { name: `quota-hidden-${n}`, arguments: { workspace: "quota-space" } },
		}));
		const batch = await agents.fetch(`${origin}/mcp/external`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${provider.savedTokens?.access_token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify(hidden),
		});
		expect(batch.status).toBeLessThan(500);
		const rows = await agents.db
			.prepare(
				"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND tool LIKE 'quota-hidden-%'",
			)
			.bind(provider.client?.client_id ?? "")
			.first<{ n: number }>();
		expect(rows?.n).toBe(1);

		const over = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(over.isError).toBe(true);
		const overAgain = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(overAgain.isError).toBe(true);
		const rateLimitRows = await agents.db
			.prepare(
				"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND tool = 'list_workspaces' AND outcome = 'refused'",
			)
			.bind(provider.client?.client_id ?? "")
			.first<{ n: number }>();
		expect(rateLimitRows?.n).toBe(1);

		// A cross-workspace refusal is a different kind, so it is audited even though this
		// caller's rate-limit and hidden-tool refusal audits for the minute are already used.
		await createWorkspace(agents, origin, owner.headers, "quota-other-space");
		const firstProbe = await client.callTool({
			name: "get_run",
			arguments: { workspace: "quota-other-space", runId: "missing-run" },
		});
		expect(firstProbe.isError).toBe(true);
		const workspaceRows = async (clientId: string) =>
			agents.db
				.prepare(
					"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND tool = 'get_run' AND outcome = 'refused' AND workspace_slug = 'quota-other-space'",
				)
				.bind(clientId)
				.first<{ n: number }>();
		expect((await workspaceRows(provider.client?.client_id ?? ""))?.n).toBe(1);

		// A second probe by the same caller in the same minute leaves no second row.
		const secondProbe = await client.callTool({
			name: "get_run",
			arguments: { workspace: "quota-other-space", runId: "missing-run" },
		});
		expect(secondProbe.isError).toBe(true);
		expect((await workspaceRows(provider.client?.client_id ?? ""))?.n).toBe(1);

		// A second client approved for the same workspace still gets its own refusal row.
		const second = await connectExternal(owner.headers.cookie, workspaceId);
		expect(second.provider.client?.client_id).not.toBe(provider.client?.client_id);
		const otherProbe = await second.client.callTool({
			name: "get_run",
			arguments: { workspace: "quota-other-space", runId: "missing-run" },
		});
		expect(otherProbe.isError).toBe(true);
		expect((await workspaceRows(second.provider.client?.client_id ?? ""))?.n).toBe(1);
		await second.client.close();

		// A second person approved for the same workspace still gets their own refusal row even
		// when both share one client id, as every user of a hosted AI client does.
		const member = await signUp(agents, origin, "quota-member");
		await agents.db
			.prepare(
				"INSERT INTO member(id, organization_id, user_id, role, created_at) VALUES(?,?,?,?,?)",
			)
			.bind(`member-${member.userId}`, workspaceId, member.userId, "member", Date.now())
			.run();
		const shared = await connectExternal(member.headers.cookie, workspaceId, provider.client);
		expect(shared.provider.client?.client_id).toBe(provider.client?.client_id);
		const memberProbe = await shared.client.callTool({
			name: "get_run",
			arguments: { workspace: "quota-other-space", runId: "missing-run" },
		});
		expect(memberProbe.isError).toBe(true);
		const memberRows = await agents.db
			.prepare(
				"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND user_id = ? AND outcome = 'refused' AND workspace_slug = 'quota-other-space'",
			)
			.bind(provider.client?.client_id ?? "", member.userId)
			.first<{ n: number }>();
		expect(memberRows?.n).toBe(1);
		await shared.client.close();
		await client.close();
	});

	it("charges cross-workspace probes against the pinned workspace allowance", async () => {
		const owner = await signUp(agents, origin, "probe-owner");
		const workspaceId = await createWorkspace(agents, origin, owner.headers, "probe-space");
		const { client, provider } = await connectExternal(
			owner.headers.cookie,
			workspaceId,
			undefined,
			"203.0.113.90",
		);
		const probeToken = provider.savedTokens?.access_token ?? "";
		const probes = await batchToolCalls(
			probeToken,
			Array.from({ length: 30 }, () => ({
				name: "get_run",
				arguments: { workspace: "probe-other", runId: "missing-run" },
			})),
			"203.0.113.90",
		);
		expect(probes).toHaveLength(30);
		for (const probe of probes) {
			expect(probe.result?.isError).toBe(true);
			expect(JSON.stringify(probe.result?.content)).toContain("not approved");
		}
		// 30 probes spend the caller's allowance in their own pinned workspace, so the next real
		// call there is rate limited — without the charge in the workspace branch it would pass.
		const real = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(real.isError).toBe(true);
		expect(JSON.stringify(real.content)).toContain("Rate limit exceeded");
		await client.close();
	});

	it("keeps the same workspace and quota when the workspace is renamed", async () => {
		const owner = await signUp(agents, origin, "rename-owner");
		const workspaceId = await createWorkspace(agents, origin, owner.headers, "rename-space");
		const { client, provider: renameProvider } = await connectExternal(
			owner.headers.cookie,
			workspaceId,
			undefined,
			"203.0.113.96",
		);
		const renameToken = renameProvider.savedTokens?.access_token ?? "";
		const before = await batchToolCalls(
			renameToken,
			Array.from({ length: 29 }, () => ({ name: "list_workspaces", arguments: {} })),
			"203.0.113.96",
		);
		expect(before).toHaveLength(29);
		for (const call of before) expect(call.result?.isError).not.toBe(true);

		await authApi(agents, origin, "/organization/update", owner.headers.cookie, {
			organizationId: workspaceId,
			data: { slug: "renamed-space" },
		});
		const listed = (await client.callTool({ name: "list_workspaces", arguments: {} }))
			.structuredContent as { workspaces: { slug: string; name: string }[] };
		expect(listed.workspaces).toEqual([
			expect.objectContaining({ slug: "renamed-space", name: "rename-space" }),
		]);

		// That was the thirtieth call of the same workspace grant. A slug-keyed limiter would
		// restart the allowance at the rename and let this one through too.
		const over = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(over.isError).toBe(true);
		expect(JSON.stringify(over.content)).toContain("Rate limit exceeded");
		await client.close();
	});

	it("does not follow a reused old slug to another workspace", async () => {
		const owner = await signUp(agents, origin, "recycle-owner");
		const workspaceId = await createWorkspace(agents, origin, owner.headers, "recycled-space");
		const { client } = await connectExternal(
			owner.headers.cookie,
			workspaceId,
			undefined,
			"203.0.113.97",
		);
		await authApi(agents, origin, "/organization/update", owner.headers.cookie, {
			organizationId: workspaceId,
			data: { slug: "approved-renamed" },
		});
		await createWorkspace(agents, origin, owner.headers, "recycled-space");

		const listed = (await client.callTool({ name: "list_workspaces", arguments: {} }))
			.structuredContent as { workspaces: { slug: string }[] };
		expect(listed.workspaces).toEqual([expect.objectContaining({ slug: "approved-renamed" })]);
		const reused = await client.callTool({
			name: "get_run",
			arguments: { workspace: "recycled-space", runId: "missing-run" },
		});
		expect(reused.isError).toBe(true);
		expect(JSON.stringify(reused.content)).toContain("not approved");
		const reached = await client.callTool({
			name: "get_run",
			arguments: { workspace: "approved-renamed", runId: "missing-run" },
		});
		expect(JSON.stringify(reached.content)).toContain("no such run");
		await client.close();
	});

	it("prunes external MCP audit rows after thirty days", async () => {
		const now = Date.now();
		const day = 24 * 60 * 60 * 1000;
		for (const [id, createdAt] of [
			["audit-old", now - 31 * day],
			["audit-new", now - 2 * day],
		] as const) {
			await agents.db
				.prepare(
					"INSERT INTO external_mcp_audit(id,user_id,client_id,consent_id,workspace_slug,tool,input_hash,outcome,created_at,finished_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
				)
				.bind(
					id,
					"user",
					"client",
					"consent",
					"space",
					"list_workspaces",
					"0".repeat(64),
					"success",
					createdAt,
					createdAt,
				)
				.run();
		}

		await agents.runScheduled();

		const rows = await agents.db
			.prepare(
				"SELECT id FROM external_mcp_audit WHERE id IN ('audit-old','audit-new') ORDER BY id",
			)
			.all<{ id: string }>();
		expect(rows.results).toEqual([{ id: "audit-new" }]);
	});

	it("uses the pinned clock for external quota decisions", async () => {
		const owner = await signUp(agents, origin, "clock-owner");
		const workspaceId = await createWorkspace(agents, origin, owner.headers, "clock-space");
		const { provider } = await connectExternal(
			owner.headers.cookie,
			workspaceId,
			undefined,
			"203.0.113.120",
		);
		const token = provider.savedTokens?.access_token ?? "";
		const spent = await batchToolCalls(
			token,
			Array.from({ length: 30 }, () => ({ name: "list_workspaces", arguments: {} })),
			"203.0.113.120",
		);
		expect(spent).toHaveLength(30);
		for (const call of spent) expect(call.result?.isError).not.toBe(true);
		const [limited] = await batchToolCalls(token, [{ name: "list_workspaces", arguments: {} }]);
		expect(limited?.result?.isError).toBe(true);

		await agents.restartWith({ EXTERNAL_MCP_RATE_LIMIT_NOW: String(quotaClock + 60_000) });
		const [refilled] = await batchToolCalls(token, [{ name: "list_workspaces", arguments: {} }]);
		expect(refilled?.result?.isError).not.toBe(true);
	});

	it("keeps refusal-audit dedupe with the clock pinned two minutes behind", async () => {
		// The wall clock running past a pinned time must not let the limiter's alarm wipe
		// allowances: the first refusal of a kind in a minute is audited once, however far
		// behind the pin is.
		const db = await agents.restartWith({
			EXTERNAL_MCP_RATE_LIMIT_NOW: String(Date.now() - 120_000),
		});
		const owner = await signUp(agents, origin, "past-clock-owner");
		const workspaceId = await createWorkspace(agents, origin, owner.headers, "past-clock-space");
		const { provider } = await connectExternal(
			owner.headers.cookie,
			workspaceId,
			undefined,
			"203.0.113.130",
		);
		const token = provider.savedTokens?.access_token ?? "";
		const spent = await batchToolCalls(
			token,
			Array.from({ length: 30 }, () => ({ name: "list_workspaces", arguments: {} })),
			"203.0.113.130",
		);
		for (const call of spent) expect(call.result?.isError).not.toBe(true);
		const [firstRefusal] = await batchToolCalls(token, [
			{ name: "list_workspaces", arguments: {} },
		]);
		expect(firstRefusal?.result?.isError).toBe(true);
		const [secondRefusal] = await batchToolCalls(token, [
			{ name: "list_workspaces", arguments: {} },
		]);
		expect(secondRefusal?.result?.isError).toBe(true);
		const rows = await db
			.prepare(
				"SELECT count(*) AS n FROM external_mcp_audit WHERE client_id = ? AND tool = 'list_workspaces' AND outcome = 'refused'",
			)
			.bind(provider.client?.client_id ?? "")
			.first<{ n: number }>();
		expect(rows?.n).toBe(1);
	});

	it("stays closed without the staging gate", async () => {
		const offOrigin = "https://agents-external-off.test";
		const off = await startAgents(offOrigin);
		try {
			const endpoint = await off.fetch(`${offOrigin}/mcp/external`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			});
			expect(endpoint.status).toBe(404);
		} finally {
			await off.dispose();
		}
	});

	it("refuses a pinned refresh when only the operator consent keeps offline access", async () => {
		const owner = await signUp(agents, origin, "pinned-split-owner");
		const workspaceId = await createWorkspace(agents, origin, owner.headers, "pinned-space");
		// The same client holds an operator consent and a workspace-pinned one. The pinned
		// token must rest on its own row only.
		const operator = new MemoryProvider();
		const operatorClient = await connectAgent(
			agents,
			origin,
			owner.headers.cookie,
			operator,
			"203.0.113.41",
		);
		await operatorClient.close();
		const pinned = await connectExternal(
			owner.headers.cookie,
			workspaceId,
			operator.client,
			"203.0.113.42",
		);
		expect(pinned.provider.client?.client_id).toBe(operator.client?.client_id);
		await pinned.client.close();

		const pinnedRow = (await agents.db
			.prepare(
				"SELECT scopes FROM oauth_consent WHERE client_id = ? AND user_id = ? AND reference_id = ?",
			)
			.bind(operator.client?.client_id ?? "", owner.userId, workspaceId)
			.first()) as { scopes: string } | null;
		if (!pinnedRow) throw new Error("no pinned consent row");
		let scopes = JSON.parse(pinnedRow.scopes) as string[] | string;
		if (typeof scopes === "string") scopes = JSON.parse(scopes) as string[];
		await agents.db
			.prepare(
				"UPDATE oauth_consent SET scopes = ? WHERE client_id = ? AND user_id = ? AND reference_id = ?",
			)
			.bind(
				JSON.stringify(scopes.filter((scope) => scope !== "offline_access")),
				operator.client?.client_id ?? "",
				owner.userId,
				workspaceId,
			)
			.run();

		const refreshed = await agents.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: pinned.provider.client?.client_id ?? "",
				refresh_token: pinned.provider.savedTokens?.refresh_token ?? "",
				resource: `${origin}/mcp/external`,
			}),
		});
		expect(refreshed.status).toBe(400);
		const body = (await refreshed.json()) as { error?: string };
		expect(body.error).toBe("invalid_grant");
	});
});
