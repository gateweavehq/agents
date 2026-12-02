import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { authApi, connectAgent, MemoryProvider } from "./mcp-client";

// The account page's assistant grants through the built Worker: exact external workspace pinning,
// membership-bound resolution, and taking access back without exposing token material.

const origin = "https://agents.test";
const redirectUrl = "http://127.0.0.1:47199/callback";

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin);
});

afterAll(async () => {
	await agents?.dispose();
});

/** The URL the built app serves a server function at, found by its name in the build's manifest. */
function serverFnUrl(name: string) {
	const assets = join(resolve(import.meta.dirname, ".."), "dist/server/assets");
	const pattern = new RegExp(
		`"([0-9a-f]{64})": \\{\\s*functionName: "${name}_createServerFn_handler"`,
	);
	for (const file of readdirSync(assets).filter((f) =>
		f.startsWith("__23tanstack-start-server-fn"),
	)) {
		const match = pattern.exec(readFileSync(join(assets, file), "utf8"));
		if (match) return `${origin}/_serverFn/${match[1]}`;
	}
	throw new Error(`Could not find ${name} in the build`);
}

/** Reads the plain values (objects, arrays, strings, numbers, booleans, null) of Seroval's JSON. */
function decode(node: unknown): unknown {
	const { t, s, a, p } = node as {
		t: number;
		s?: unknown;
		a?: unknown[];
		p?: { k: string[]; v: unknown[] };
	};
	switch (t) {
		case 0:
		case 1:
			return s;
		case 2:
			return [null, undefined, true, false][s as number];
		case 9:
			return (a ?? []).map(decode);
		case 10:
			return Object.fromEntries((p?.k ?? []).map((key, i) => [key, decode(p?.v[i])]));
		default:
			throw new Error(`Unexpected node type ${t}`);
	}
}

interface Grant {
	clientId: string;
	clientHost: string | null;
	name: string | null;
	goesTo: string;
	operatorAccess: boolean;
	taskAccess: boolean;
	externalWorkspaces: ({ name: string; slug: string } | null)[];
	allowedAt: number;
	lastUsedAt: number | null;
}

/** Calls a server function as the browser does and returns what it answered. */
async function serverFn(name: string, cookie: string, data?: string) {
	const post = data !== undefined;
	const body = {
		t: {
			t: 10,
			i: 0,
			p: {
				k: ["data", "context"],
				v: [
					{ t: 1, s: data },
					{ t: 10, i: 1, p: { k: [], v: [] }, o: 0 },
				],
			},
			o: 0,
		},
		f: 0,
		m: [],
	};
	const response = await agents.fetch(serverFnUrl(name), {
		method: post ? "POST" : "GET",
		headers: {
			cookie,
			origin,
			"x-tsr-serverFn": "true",
			accept: "application/json",
			...(post && { "content-type": "application/json" }),
		},
		...(post && { body: JSON.stringify(body) }),
	});
	const text = await response.text();
	const { result } = decode(JSON.parse(text)) as { result: unknown };
	return { text, result };
}

const grantsOf = async (cookie: string) =>
	(await serverFn("getAssistantGrants", cookie)).result as Grant[];

const operatorToolsList = (accessToken: string | undefined) =>
	agents.fetch(`${origin}/mcp`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			authorization: `Bearer ${accessToken}`,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
	});

type TakeBackStatus = "signed-out" | "taken-back" | "already-gone";
const takeBack = async (cookie: string, clientId: string) =>
	((await serverFn("takeBackAssistant", cookie, clientId)).result as { status: TakeBackStatus })
		.status;

/** Approves an operator MCP authorization again, with the scopes this request asks for. */
async function reapproveOperator(cookie: string, clientId: string, scope: string) {
	const authorize = new URL(`${origin}/api/auth/oauth2/authorize`);
	authorize.search = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: redirectUrl,
		scope,
		resource: `${origin}/mcp`,
		code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
		code_challenge_method: "S256",
		state: `reapproval-${crypto.randomUUID()}`,
	}).toString();
	const response = await agents.fetch(authorize, { headers: { cookie } });
	expect(response.status).toBe(200);
	const consent = new URL(((await response.json()) as { url: string }).url, origin);
	expect(consent.pathname).toBe("/oauth/consent");
	const decision = await authApi(agents, origin, "/oauth2/consent", cookie, {
		accept: true,
		oauth_query: consent.search.slice(1),
	});
	expect(decision.status).toBe(200);
}

async function createNamedWorkspace(cookie: string, name: string, slug: string) {
	const response = await agents.fetch(`${origin}/api/auth/organization/create`, {
		method: "POST",
		headers: { "content-type": "application/json", origin, cookie },
		body: JSON.stringify({ name, slug }),
	});
	expect(response.status).toBe(200);
	return ((await response.json()) as { id: string }).id;
}

describe("assistant grants on the account page", () => {
	it("shows exact external workspaces without exposing unresolved memberships", async () => {
		const owner = await signUp(agents, origin, "grant-owner");
		const cookie = owner.headers.cookie;
		const alphaId = await createNamedWorkspace(cookie, "Alpha Workspace", "alpha-agents");
		const betaId = await createNamedWorkspace(cookie, "Beta Workspace", "beta-agents");
		const hiddenId = await createNamedWorkspace(cookie, "Hidden Workspace", "hidden-agents");
		const backup = await signUp(agents, origin, "backup-owner");
		const now = Date.now();
		await agents.db
			.prepare("INSERT INTO member(id,organization_id,user_id,role,created_at) VALUES(?,?,?,?,?)")
			.bind(crypto.randomUUID(), hiddenId, backup.userId, "owner", now)
			.run();
		await agents.db
			.prepare("DELETE FROM member WHERE organization_id = ? AND user_id = ?")
			.bind(hiddenId, owner.userId)
			.run();

		async function client(clientId: string, name: string) {
			await agents.db
				.prepare(
					"INSERT INTO oauth_client(id,client_id,redirect_uris,name,token_endpoint_auth_method,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
				)
				.bind(`row-${clientId}`, clientId, JSON.stringify([redirectUrl]), name, "none", now, now)
				.run();
		}
		async function consent(
			id: string,
			clientId: string,
			scopes: string[],
			referenceId: string | null,
		) {
			await agents.db
				.prepare(
					"INSERT INTO oauth_consent(id,client_id,user_id,reference_id,scopes,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
				)
				.bind(id, clientId, owner.userId, referenceId, JSON.stringify(scopes), now, now)
				.run();
		}

		await client("external-multi", "External Multi");
		await consent("consent-alpha", "external-multi", ["openid", "agents:external-read"], alphaId);
		await consent("consent-beta", "external-multi", ["openid", "agents:external-read"], betaId);
		await client("external-hidden", "External Hidden");
		await consent(
			"consent-hidden",
			"external-hidden",
			["openid", "agents:external-read"],
			hiddenId,
		);
		await client("operator-wide", "Operator Wide");
		await consent("consent-operator", "operator-wide", ["openid", "agents"], null);
		await agents.db
			.prepare(
				"INSERT INTO oauth_refresh_token(id,token,client_id,user_id,expires_at,created_at,scopes) VALUES(?,?,?,?,?,?,?)",
			)
			.bind(
				"refresh-external-hidden",
				"refresh-token-that-must-not-leak",
				"external-hidden",
				owner.userId,
				now + 60_000,
				now,
				JSON.stringify(["openid", "agents:external-read"]),
			)
			.run();
		await agents.db
			.prepare(
				"INSERT INTO oauth_access_token(id,token,client_id,user_id,expires_at,created_at,scopes) VALUES(?,?,?,?,?,?,?)",
			)
			.bind(
				"access-external-hidden",
				"access-token-that-must-not-leak",
				"external-hidden",
				owner.userId,
				now + 60_000,
				now,
				JSON.stringify(["openid", "agents:external-read"]),
			)
			.run();

		const beforeTakeBack = await grantsOf(cookie);
		const multi = beforeTakeBack.find((grant) => grant.clientId === "external-multi");
		expect(multi?.operatorAccess).toBe(false);
		expect(multi?.externalWorkspaces).toHaveLength(2);
		expect(multi?.externalWorkspaces).toEqual(
			expect.arrayContaining([
				{ name: "Alpha Workspace", slug: "alpha-agents" },
				{ name: "Beta Workspace", slug: "beta-agents" },
			]),
		);
		expect(
			beforeTakeBack.find((grant) => grant.clientId === "external-hidden")?.externalWorkspaces,
		).toEqual([null]);
		expect(JSON.stringify(beforeTakeBack)).not.toContain("Hidden Workspace");
		expect(JSON.stringify(beforeTakeBack)).not.toContain("token-that-must-not-leak");
		const operator = beforeTakeBack.find((grant) => grant.clientId === "operator-wide");
		expect(operator?.clientHost).toBeNull();
		expect(operator?.operatorAccess).toBe(true);
		expect(operator?.taskAccess).toBe(false);
		expect(operator?.externalWorkspaces).toEqual([]);

		const intruder = await signUp(agents, origin, "grant-intruder");
		await agents.db.batch([
			agents.db
				.prepare(
					"INSERT INTO oauth_consent(id,client_id,user_id,reference_id,scopes,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
				)
				.bind(
					"consent-hidden-intruder",
					"external-hidden",
					intruder.userId,
					hiddenId,
					JSON.stringify(["openid", "agents:external-read"]),
					now,
					now,
				),
			agents.db
				.prepare(
					"INSERT INTO oauth_refresh_token(id,token,client_id,user_id,expires_at,created_at,scopes) VALUES(?,?,?,?,?,?,?)",
				)
				.bind(
					"refresh-hidden-intruder",
					"intruder-refresh-token",
					"external-hidden",
					intruder.userId,
					now + 60_000,
					now,
					JSON.stringify(["openid", "agents:external-read"]),
				),
			agents.db
				.prepare(
					"INSERT INTO oauth_access_token(id,token,client_id,user_id,expires_at,created_at,scopes) VALUES(?,?,?,?,?,?,?)",
				)
				.bind(
					"access-hidden-intruder",
					"intruder-access-token",
					"external-hidden",
					intruder.userId,
					now + 60_000,
					now,
					JSON.stringify(["openid", "agents:external-read"]),
				),
		]);
		const countsFor = async (userId: string) =>
			await agents.db
				.prepare(
					"SELECT (SELECT count(*) FROM oauth_consent WHERE client_id = 'external-hidden' AND user_id = ?) AS consents, (SELECT count(*) FROM oauth_refresh_token WHERE client_id = 'external-hidden' AND user_id = ?) AS refreshes, (SELECT count(*) FROM oauth_access_token WHERE client_id = 'external-hidden' AND user_id = ?) AS accesses",
				)
				.bind(userId, userId, userId)
				.first<{ consents: number; refreshes: number; accesses: number }>();
		expect(await grantsOf("")).toEqual([]);
		expect(await takeBack("", "external-hidden")).toBe("signed-out");
		expect(await takeBack(intruder.headers.cookie, "external-hidden")).toBe("taken-back");
		expect(await countsFor(intruder.userId)).toEqual({ consents: 0, refreshes: 0, accesses: 0 });
		expect(await countsFor(owner.userId)).toEqual({ consents: 1, refreshes: 1, accesses: 1 });

		expect(await takeBack(cookie, "external-hidden")).toBe("taken-back");
		expect((await grantsOf(cookie)).some((grant) => grant.clientId === "external-hidden")).toBe(
			false,
		);
		expect(await countsFor(owner.userId)).toEqual({ consents: 0, refreshes: 0, accesses: 0 });
		expect(await takeBack(cookie, "external-hidden")).toBe("already-gone");
	});

	it("accepts a long client metadata URL and shows the client's host", async () => {
		const owner = await signUp(agents, origin, "long-client-owner");
		const longClientId = `https://metadata.example/oauth/${"long-client-".repeat(24)}.json`;
		expect(longClientId.length).toBeGreaterThan(256);
		expect(longClientId.length).toBeLessThanOrEqual(2048);
		const now = Date.now();
		await agents.db
			.prepare(
				"INSERT INTO oauth_client(id,client_id,redirect_uris,name,token_endpoint_auth_method,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
			)
			.bind(
				"row-long-client",
				longClientId,
				JSON.stringify(["https://metadata.example/callback"]),
				"Long Metadata Client",
				"none",
				now,
				now,
			)
			.run();
		await agents.db
			.prepare(
				"INSERT INTO oauth_consent(id,client_id,user_id,reference_id,scopes,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
			)
			.bind(
				"consent-long-client",
				longClientId,
				owner.userId,
				null,
				JSON.stringify(["openid", "agents"]),
				now,
				now,
			)
			.run();

		const grant = (await grantsOf(owner.headers.cookie)).find(
			(candidate) => candidate.clientId === longClientId,
		);
		expect(grant?.clientHost).toBe("metadata.example");
		expect(grant?.goesTo).toBe("metadata.example");
		expect(await takeBack(owner.headers.cookie, longClientId)).toBe("taken-back");
	});

	it("ends an operator token at once when access is taken back with the facade gate off", async () => {
		const owner = await signUp(agents, origin, "operator-grant-owner");
		await createWorkspace(agents, origin, owner.headers, "operator-grant-space");
		const provider = new MemoryProvider();
		const client = await connectAgent(agents, origin, owner.headers.cookie, provider);
		await client.close();
		const accessToken = provider.savedTokens?.access_token;
		const clientId = provider.client?.client_id;
		expect(accessToken).toBeTruthy();
		expect(clientId).toBeTruthy();

		expect(await takeBack(owner.headers.cookie, clientId ?? "")).toBe("taken-back");
		const response = await agents.fetch(`${origin}/mcp`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				authorization: `Bearer ${accessToken}`,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});

		expect(response.status).toBe(401);
	});

	it("reports an expired session without touching the grant", async () => {
		const owner = await signUp(agents, origin, "expired-grant-owner");
		const now = Date.now();
		await agents.db.batch([
			agents.db
				.prepare(
					"INSERT INTO oauth_client(id,client_id,redirect_uris,name,token_endpoint_auth_method,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
				)
				.bind(
					"row-expired-client",
					"expired-client",
					JSON.stringify([redirectUrl]),
					"Expired Client",
					"none",
					now,
					now,
				),
			agents.db
				.prepare(
					"INSERT INTO oauth_consent(id,client_id,user_id,reference_id,scopes,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
				)
				.bind(
					"consent-expired-client",
					"expired-client",
					owner.userId,
					null,
					JSON.stringify(["openid", "agents"]),
					now,
					now,
				),
		]);
		await agents.db.prepare("DELETE FROM session WHERE user_id = ?").bind(owner.userId).run();

		expect(await takeBack(owner.headers.cookie, "expired-client")).toBe("signed-out");
		expect(
			await agents.db
				.prepare("SELECT count(*) AS n FROM oauth_consent WHERE client_id = 'expired-client'")
				.first<{ n: number }>(),
		).toEqual({ n: 1 });
	});

	it("names every registered callback host and labels use as refresh-based", async () => {
		const owner = await signUp(agents, origin, "destination-grant-owner");
		const now = Date.now();
		await agents.db.batch([
			agents.db
				.prepare(
					"INSERT INTO oauth_client(id,client_id,redirect_uris,name,token_endpoint_auth_method,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
				)
				.bind(
					"row-two-hosts",
					"two-hosts",
					JSON.stringify(["https://first.example/callback", "https://second.example/callback"]),
					"Two Hosts",
					"none",
					now,
					now,
				),
			agents.db
				.prepare(
					"INSERT INTO oauth_consent(id,client_id,user_id,reference_id,scopes,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
				)
				.bind(
					"consent-two-hosts",
					"two-hosts",
					owner.userId,
					null,
					JSON.stringify(["openid", "agents"]),
					now,
					now,
				),
		]);

		const grant = (await grantsOf(owner.headers.cookie)).find(
			(candidate) => candidate.clientId === "two-hosts",
		);
		expect(grant?.goesTo).toBe("first.example or second.example");
		const page = await agents.fetch(`${origin}/settings/account`, { headers: owner.headers });
		expect(await page.text()).toContain("Not refreshed yet");
	});

	it("resolves more than one hundred pinned workspaces through a join", async () => {
		const owner = await signUp(agents, origin, "many-pins-owner");
		const now = Date.now();
		const workspaceId = crypto.randomUUID();
		await agents.db.batch([
			agents.db
				.prepare("INSERT INTO organization(id,name,slug,created_at) VALUES(?,?,?,?)")
				.bind(workspaceId, "Pinned Workspace", "pinned-workspace", now),
			agents.db
				.prepare("INSERT INTO member(id,organization_id,user_id,role,created_at) VALUES(?,?,?,?,?)")
				.bind(crypto.randomUUID(), workspaceId, owner.userId, "owner", now),
			agents.db
				.prepare(
					"INSERT INTO oauth_client(id,client_id,redirect_uris,name,token_endpoint_auth_method,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
				)
				.bind(
					"row-many-pins",
					"many-pins",
					JSON.stringify([redirectUrl]),
					"Many Pins",
					"none",
					now,
					now,
				),
		]);
		for (let index = 0; index < 101; index += 1) {
			await agents.db
				.prepare(
					"INSERT INTO oauth_consent(id,client_id,user_id,reference_id,scopes,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
				)
				.bind(
					`consent-pin-${index}`,
					"many-pins",
					owner.userId,
					index === 0 ? workspaceId : `missing-pin-${index}`,
					JSON.stringify(["openid", "agents:external-read"]),
					now,
					now,
				)
				.run();
		}

		const grant = (await grantsOf(owner.headers.cookie)).find(
			(candidate) => candidate.clientId === "many-pins",
		);
		expect(grant?.externalWorkspaces).toHaveLength(101);
		expect(grant?.externalWorkspaces.filter(Boolean)).toEqual([
			{ name: "Pinned Workspace", slug: "pinned-workspace" },
		]);
		expect(grant?.externalWorkspaces.filter((workspace) => !workspace)).toHaveLength(100);
	});
	it("keeps a pre-gate operator token valid across the facade rollout until take-back", async () => {
		const owner = await signUp(agents, origin, "legacy-operator-owner");
		await createWorkspace(agents, origin, owner.headers, "legacy-operator-space");
		const provider = new MemoryProvider();
		const original = await connectAgent(agents, origin, owner.headers.cookie, provider);
		await original.close();
		const accessToken = provider.savedTokens?.access_token;
		const clientId = provider.client?.client_id;
		expect(accessToken).toBeTruthy();
		expect(clientId).toBeTruthy();

		await agents.restartWith({ EXTERNAL_MCP: "1" });
		const metadata = await agents.fetch(`${origin}/.well-known/oauth-protected-resource/mcp`);
		expect(metadata.status).toBe(200);
		const originalTokenReplay = await agents.fetch(`${origin}/mcp`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				authorization: `Bearer ${accessToken}`,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(originalTokenReplay.status).toBe(200);

		const upgraded = new Client({ name: "agents-upgrade-test", version: "1.0.0" });
		await upgraded.connect(
			new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
				authProvider: provider,
				fetch: agents.fetch,
			}),
		);
		const workspaces = await upgraded.callTool({ name: "list_workspaces", arguments: {} });
		await upgraded.close();
		expect(workspaces.structuredContent).toEqual({
			workspaces: [{ slug: "legacy-operator-space", name: "legacy-operator-space", role: "owner" }],
		});

		expect(await takeBack(owner.headers.cookie, clientId ?? "")).toBe("taken-back");
		const response = await agents.fetch(`${origin}/mcp`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				authorization: `Bearer ${accessToken}`,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(response.status).toBe(401);
	});

	it.each([
		["without exact consent ids", null],
		["with exact consent ids", "1"],
	])(
		"ends an old token's task access when re-approval narrows its consent %s",
		async (_mode, externalMcp) => {
			await agents.restartWith({ EXTERNAL_MCP: externalMcp });
			const owner = await signUp(agents, origin, `narrowed-consent-owner-${crypto.randomUUID()}`);
			await createWorkspace(agents, origin, owner.headers, `narrowed-${crypto.randomUUID()}`);
			const provider = new MemoryProvider();
			const first = await connectAgent(agents, origin, owner.headers.cookie, provider);
			await first.close();
			const oldAccessToken = provider.savedTokens?.access_token;
			const clientId = provider.client?.client_id;
			expect(oldAccessToken).toBeTruthy();
			expect(clientId).toBeTruthy();
			expect(provider.savedTokens?.scope).toContain("agents:run");
			expect((await operatorToolsList(oldAccessToken)).status).toBe(200);

			await reapproveOperator(owner.headers.cookie, clientId ?? "", "openid offline_access agents");
			const narrowed = (await grantsOf(owner.headers.cookie)).find(
				(grant) => grant.clientId === clientId,
			);
			expect(narrowed?.operatorAccess).toBe(true);
			expect(narrowed?.taskAccess).toBe(false);

			expect((await operatorToolsList(oldAccessToken)).status).toBe(401);
		},
	);

	it("refuses an old exact consent after take-back and a fresh approval of the same client", async () => {
		await agents.restartWith({ EXTERNAL_MCP: "1" });
		const owner = await signUp(agents, origin, "exact-consent-owner");
		await createWorkspace(agents, origin, owner.headers, "exact-consent-space");
		const firstProvider = new MemoryProvider();
		const first = await connectAgent(agents, origin, owner.headers.cookie, firstProvider);
		await first.close();
		const oldAccessToken = firstProvider.savedTokens?.access_token;
		const clientId = firstProvider.client?.client_id;
		expect(oldAccessToken).toBeTruthy();
		expect(clientId).toBeTruthy();

		expect(await takeBack(owner.headers.cookie, clientId ?? "")).toBe("taken-back");
		const secondProvider = new MemoryProvider();
		secondProvider.client = firstProvider.client;
		const second = await connectAgent(agents, origin, owner.headers.cookie, secondProvider);
		await second.close();
		const newAccessToken = secondProvider.savedTokens?.access_token;
		expect(newAccessToken).toBeTruthy();

		// A user/client/scope fallback would accept the old token because the fresh approval exists.
		expect((await operatorToolsList(oldAccessToken)).status).toBe(401);
		expect((await operatorToolsList(newAccessToken)).status).toBe(200);
	});
});
