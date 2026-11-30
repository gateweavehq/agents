import {
	Client,
	StreamableHTTPClientTransport,
	UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { authApi, MemoryProvider, redirectUrl } from "./mcp-client";

// The staging-gated external façade end to end: discovery, workspace-pinned consent,
// curated read-only tools, cross-workspace refusal and mixed-scope authorization refusal.

const origin = "https://agents-external.test";
let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin, { settings: { EXTERNAL_MCP: "1" } });
});

afterAll(async () => {
	await agents?.dispose();
});

function mergeCookies(base: string, setCookies: string[]): string {
	const jar = new Map<string, string>();
	for (const part of base.split(";")) {
		const [name, ...value] = part.trim().split("=");
		if (name) jar.set(name, value.join("="));
	}
	for (const header of setCookies) {
		const [first] = header.split(";");
		const [name, ...value] = (first ?? "").trim().split("=");
		if (name) jar.set(name, value.join("="));
	}
	return Array.from(jar, ([name, value]) => `${name}=${value}`).join("; ");
}

async function connectExternal(cookie: string, workspaceId: string) {
	const provider = new MemoryProvider();
	const transport = () =>
		new StreamableHTTPClientTransport(new URL(`${origin}/mcp/external`), {
			authProvider: provider,
			fetch: agents.fetch,
		});
	const client = new Client({ name: "external-test", version: "1.0.0" });
	await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
	const authorize = provider.authorizationUrl;
	if (!authorize) throw new Error("The client was never sent to authorize");
	expect(authorize.searchParams.get("resource")).toBe(`${origin}/mcp/external`);
	expect(authorize.searchParams.get("scope")).toContain("agents:external-read");
	const toWorkspace = await agents.fetch(authorize, { headers: { cookie } });
	expect(toWorkspace.status).toBe(200);
	const choose = new URL(((await toWorkspace.json()) as { url: string }).url, origin);
	expect(choose.pathname).toBe("/oauth/workspace");
	const active = await authApi(agents, origin, "/organization/set-active", cookie, {
		organizationId: workspaceId,
	});
	const continuedCookie = mergeCookies(cookie, active.headers.getSetCookie());
	const continued = await authApi(agents, origin, "/oauth2/continue", continuedCookie, {
		postLogin: true,
		oauth_query: choose.search.slice(1),
	});
	const consent = new URL(((await continued.json()) as { url: string }).url, origin);
	expect(consent.pathname).toBe("/oauth/consent");
	const decision = await authApi(agents, origin, "/oauth2/consent", continuedCookie, {
		accept: true,
		oauth_query: consent.search.slice(1),
	});
	const callback = new URL(((await decision.json()) as { url: string }).url);
	expect(`${callback.origin}${callback.pathname}`).toBe(redirectUrl);
	await transport().finishAuth(callback.searchParams);
	await client.connect(transport());
	return { client, provider };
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
			scopes_supported: ["agents:external-read"],
		});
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
			.prepare("SELECT tool, outcome, workspace_slug FROM external_mcp_audit WHERE client_id = ?")
			.bind(provider.client?.client_id ?? "")
			.all<{ tool: string; outcome: string; workspace_slug: string | null }>();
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
		await client.close();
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
		expect(response.status).toBe(302);
		const target = new URL(response.headers.get("location") ?? "");
		expect(`${target.origin}${target.pathname}`).toBe(redirectUrl);
		expect(target.searchParams.get("error")).toBe("invalid_scope");
		await client.close();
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
});
