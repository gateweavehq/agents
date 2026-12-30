import { createHash } from "node:crypto";
import {
	Client,
	StreamableHTTPClientTransport,
	UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { authApi as authApiIn, connectAgent, MemoryProvider, redirectUrl } from "./mcp-client";

// An AI agent connecting to Agents' own /mcp from scratch, against the built Worker in workerd:
// discovery, dynamic client registration, sign-in, consent, the PKCE code exchange and a tool
// call. (`mcp-oauth.test.ts` is the other direction: Agents' agents reaching library servers.)

const origin = "https://agents.test";

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin);
});

afterAll(async () => {
	await agents?.dispose();
});

function authApi(path: string, cookie: string, body: object) {
	return authApiIn(agents, origin, path, cookie, body);
}

const listTools = {
	method: "POST",
	headers: {
		"content-type": "application/json",
		accept: "application/json, text/event-stream",
	},
	body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
};

describe("MCP over OAuth, in the Workers runtime", () => {
	it("connects an agent from scratch and lets it see only its person's workspaces", async () => {
		const maya = await signUp(agents, origin, "maya");
		await createWorkspace(agents, origin, maya.headers, "acme");
		const sam = await signUp(agents, origin, "sam");
		await createWorkspace(agents, origin, sam.headers, "someone-elses");
		const cookie = maya.headers.cookie;

		const provider = new MemoryProvider();
		const transport = () =>
			new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
				authProvider: provider,
				fetch: agents.fetch,
			});

		// Without a token, the agent is sent to authorize, after registering itself.
		const client = new Client({ name: "agents-test", version: "1.0.0" });
		await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
		expect(provider.client?.client_id).toBeTruthy();
		const authorize = provider.authorizationUrl;
		if (!authorize) throw new Error("The agent was never sent to authorize");
		expect(authorize.searchParams.get("resource")).toBe(`${origin}/mcp`);

		// Signed in, the person lands on the consent page and allows the agent. The test asks for
		// JSON, so Better Auth answers with where to go next instead of redirecting.
		const toConsent = await agents.fetch(authorize, {
			headers: { cookie, accept: "application/json" },
		});
		const consent = new URL(((await toConsent.json()) as { url: string }).url, origin);
		expect(consent.pathname).toBe("/oauth/consent");
		const consentPage = await agents.fetch(consent, { headers: { cookie } });
		const consentHtml = await consentPage.text();
		expect(consentHtml).toContain("Starting a task needs that agent");
		expect(consentHtml).toContain("Reading a run follows workspace membership and run visibility");
		expect(consentHtml).not.toContain("only for agents whose owner allowed tasks from outside");
		const decision = await authApi("/oauth2/consent", cookie, {
			accept: true,
			oauth_query: consent.search.slice(1),
		});
		const callback = new URL(((await decision.json()) as { url: string }).url);
		expect(`${callback.origin}${callback.pathname}`).toBe(redirectUrl);

		const code = callback.searchParams.get("code") ?? "";
		const hashedCode = createHash("sha256").update(code).digest("base64url");
		const [authorization, approval] = await Promise.all([
			agents.db
				.prepare("SELECT value FROM verification WHERE identifier = ?")
				.bind(hashedCode)
				.first(),
			agents.db
				.prepare("SELECT id FROM oauth_consent WHERE client_id = ? AND user_id = ?")
				.bind(provider.client?.client_id ?? "", maya.userId)
				.first(),
		]);
		const authorizationValue = JSON.parse(
			(authorization as { value?: string } | null)?.value ?? "{}",
		) as { consentId?: unknown };
		const approvalId = (approval as { id?: unknown } | null)?.id;
		expect(typeof approvalId).toBe("string");
		expect(typeof authorizationValue.consentId).toBe("string");
		expect(authorizationValue.consentId).toBe(approvalId);

		// The agent redeems the code with its PKCE verifier and calls the tool with the token.
		await transport().finishAuth(callback.searchParams);
		expect(provider.savedTokens?.scope).toContain("agents");
		await client.connect(transport());
		const workspaces = await client.callTool({ name: "list_workspaces", arguments: {} });
		await client.close();

		expect(workspaces.structuredContent).toEqual({
			workspaces: [{ slug: "acme", name: "acme", role: "owner" }],
		});
		expect(agents.outbound).toEqual([]);
	});

	it("serves the consent page with the page policy", async () => {
		const page = await agents.fetch(`${origin}/oauth/consent?client_id=nobody`);
		expect(page.status).toBe(200);
		expect(page.headers.get("content-security-policy")).toMatch(/script-src 'self' 'nonce-/);
		expect(page.headers.get("x-frame-options")).toBe("DENY");
	});

	it("answers no token with a challenge pointing at the resource metadata", async () => {
		const response = await agents.fetch(`${origin}/mcp`, listTools);

		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
		const metadata = await agents.fetch(`${origin}/.well-known/oauth-protected-resource/mcp`);
		expect(metadata.status).toBe(200);
		const document = (await metadata.json()) as {
			resource: string;
			dpop_signing_alg_values_supported?: string[];
		};
		expect(document.resource).toBe(`${origin}/mcp`);
		expect(document.dpop_signing_alg_values_supported).toContain("ES256");
	});

	it("lets a scope-less operator registration ask for run access", async () => {
		const owner = await signUp(agents, origin, "scopeless-owner");
		const registered = await agents.fetch(`${origin}/api/auth/oauth2/register`, {
			method: "POST",
			headers: { "content-type": "application/json", origin },
			body: JSON.stringify({
				client_name: "Scopeless operator test",
				redirect_uris: [redirectUrl],
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
				token_endpoint_auth_method: "none",
			}),
		});
		expect(registered.status).toBeLessThan(300);
		const client = (await registered.json()) as { client_id?: string };
		expect(client.client_id).toBeTruthy();

		const authorize = new URL(`${origin}/api/auth/oauth2/authorize`);
		authorize.search = new URLSearchParams({
			response_type: "code",
			client_id: client.client_id ?? "",
			redirect_uri: redirectUrl,
			scope: "openid offline_access agents agents:run",
			resource: `${origin}/mcp`,
			code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
			code_challenge_method: "S256",
			state: "scopeless",
		}).toString();
		const response = await agents.fetch(authorize, {
			headers: { cookie: owner.headers.cookie, accept: "application/json" },
			redirect: "manual",
		});
		expect(response.status).toBe(200);
		const continued = new URL(((await response.json()) as { url: string }).url, origin);
		expect(continued.pathname).toBe("/oauth/consent");
	});

	it("answers a bad token with a challenge, not an error", async () => {
		const response = await agents.fetch(`${origin}/mcp`, {
			...listTools,
			headers: { ...listTools.headers, authorization: "Bearer not.a.token" },
		});

		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toContain("resource_metadata=");
	});

	it("refuses a session cookie alone", async () => {
		const { headers } = await signUp(agents, origin, "cookie-only");
		const response = await agents.fetch(`${origin}/mcp`, {
			...listTools,
			headers: { ...listTools.headers, cookie: headers.cookie, origin },
		});

		expect(response.status).toBe(401);
	});
});

describe("without BETTER_AUTH_URL", () => {
	it("has no /mcp", async () => {
		const bare = await startAgents(origin, { settings: { BETTER_AUTH_URL: "" } });
		try {
			const response = await bare.fetch(`${origin}/mcp`, listTools);
			expect(response.status).toBe(404);
		} finally {
			await bare.dispose();
		}
	});

	it("issues a bound access token from a valid refresh grant", async () => {
		const owner = await signUp(agents, origin, "refresh-bound-owner");
		const provider = new MemoryProvider();
		const client = await connectAgent(
			agents,
			origin,
			owner.headers.cookie,
			provider,
			"203.0.113.10",
		);
		await client.close();
		await agents.restartWith({ EXTERNAL_MCP: "1" });
		let refreshed: Response;
		let rotated: Response;
		try {
			refreshed = await agents.fetch(`${origin}/api/auth/oauth2/token`, {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded", origin },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: provider.client?.client_id ?? "",
					refresh_token: provider.savedTokens?.refresh_token ?? "",
					resource: `${origin}/mcp`,
				}),
			});
			expect(refreshed.status).toBe(200);
			const first = (await refreshed.json()) as { refresh_token?: string };
			rotated = await agents.fetch(`${origin}/api/auth/oauth2/token`, {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded", origin },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: provider.client?.client_id ?? "",
					refresh_token: first.refresh_token ?? "",
					resource: `${origin}/mcp`,
				}),
			});
		} finally {
			await agents.restartWith({ EXTERNAL_MCP: null });
		}
		expect(rotated.status).toBe(200);
		const renewed = (await rotated.json()) as { access_token?: string; refresh_token?: string };
		const payload = renewed.access_token?.split(".")[1] ?? "";
		const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as {
			consent_id?: unknown;
		};
		expect(typeof claims.consent_id).toBe("string");
		const consent = (await agents.db
			.prepare("SELECT * FROM oauth_consent WHERE client_id = ? AND user_id = ?")
			.bind(provider.client?.client_id ?? "", owner.userId)
			.first()) as Record<string, unknown>;
		expect(claims.consent_id).toBe(consent.id);
		const refreshRows = (await agents.db
			.prepare(
				"SELECT consent_id, revoked FROM oauth_refresh_token WHERE client_id = ? AND user_id = ?",
			)
			.bind(provider.client?.client_id ?? "", owner.userId)
			.all()) as { results: { consent_id?: string | null; revoked?: number | null }[] };
		expect(
			refreshRows.results.some((row) => row.consent_id === consent.id && row.revoked == null),
		).toBe(true);
		const tools = await agents.fetch(`${origin}/mcp`, {
			...listTools,
			headers: { ...listTools.headers, authorization: `Bearer ${renewed.access_token}` },
		});
		expect(tools.status).toBe(200);

		// A later approval is another approval: it must not adopt the credentials authorized by
		// the consent it replaced, even when it keeps the same client, person and scopes.
		await agents.db.prepare("DELETE FROM oauth_consent WHERE id = ?").bind(consent.id).run();
		await agents.db
			.prepare(
				"INSERT INTO oauth_consent(id,client_id,user_id,reference_id,resources,requested_user_info_claims,scopes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
			)
			.bind(
				`${consent.id}-again`,
				consent.client_id,
				consent.user_id,
				consent.reference_id ?? null,
				consent.resources ?? null,
				consent.requested_user_info_claims ?? null,
				consent.scopes,
				consent.created_at,
				consent.updated_at,
			)
			.run();
		const replayed = await agents.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: provider.client?.client_id ?? "",
				refresh_token: renewed.refresh_token ?? "",
				resource: `${origin}/mcp`,
			}),
		});
		expect(replayed.status).toBe(400);
		const replayedBody = (await replayed.json()) as { error?: string };
		expect(replayedBody.error).toBe("invalid_grant");
	});

	it("narrows a refreshed token to the consent that remains after a re-approval", async () => {
		const owner = await signUp(agents, origin, "narrowing-owner");
		const provider = new MemoryProvider();
		const client = await connectAgent(
			agents,
			origin,
			owner.headers.cookie,
			provider,
			"203.0.113.11",
		);
		await client.close();
		// Rows written before lineage keep the legacy referenceId boundary during migration.
		await agents.db
			.prepare(
				"UPDATE oauth_refresh_token SET consent_id = NULL WHERE client_id = ? AND user_id = ?",
			)
			.bind(provider.client?.client_id ?? "", owner.userId)
			.run();
		// A re-approval that drops task access updates the consent in place.
		await agents.db
			.prepare("UPDATE oauth_consent SET scopes = ? WHERE client_id = ? AND user_id = ?")
			.bind(
				JSON.stringify(["openid", "profile", "email", "offline_access", "agents"]),
				provider.client?.client_id ?? "",
				owner.userId,
			)
			.run();
		const refreshed = await agents.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: provider.client?.client_id ?? "",
				refresh_token: provider.savedTokens?.refresh_token ?? "",
				resource: `${origin}/mcp`,
			}),
		});
		expect(refreshed.status).toBe(200);
		const renewed = (await refreshed.json()) as { access_token?: string };
		const payload = renewed.access_token?.split(".")[1] ?? "";
		const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as {
			scope?: string;
		};
		expect(claims.scope ?? "").toContain("agents");
		expect(claims.scope ?? "").not.toContain("agents:run");
	});

	it("refuses a refresh token whose consent no longer allows offline access", async () => {
		const owner = await signUp(agents, origin, "offline-drop-owner");
		const provider = new MemoryProvider();
		const client = await connectAgent(
			agents,
			origin,
			owner.headers.cookie,
			provider,
			"203.0.113.12",
		);
		await client.close();
		await agents.db
			.prepare("UPDATE oauth_consent SET scopes = ? WHERE client_id = ? AND user_id = ?")
			.bind(
				JSON.stringify(["openid", "profile", "email", "agents", "agents:run"]),
				provider.client?.client_id ?? "",
				owner.userId,
			)
			.run();
		const refreshed = await agents.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: provider.client?.client_id ?? "",
				refresh_token: provider.savedTokens?.refresh_token ?? "",
				resource: `${origin}/mcp`,
			}),
		});
		expect(refreshed.status).toBe(400);
		const body = (await refreshed.json()) as { error?: string };
		expect(body.error).toBe("invalid_grant");
	});

	it("lets a read-only operator token without task access use /mcp", async () => {
		const owner = await signUp(agents, origin, "readonly-owner");
		const cookie = owner.headers.cookie;
		const provider = new MemoryProvider();
		const transport = () =>
			new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
				authProvider: provider,
				fetch: agents.fetch,
				requestInit: { headers: { "cf-connecting-ip": "203.0.113.15" } },
			});
		const client = new Client({ name: "readonly-test", version: "1.0.0" });
		await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
		const authorize = provider.authorizationUrl;
		if (!authorize) throw new Error("The client was never sent to authorize");
		// The server challenge asks for task access; a read-only operator asks without it.
		authorize.searchParams.set("scope", "openid offline_access agents");
		const toConsent = await agents.fetch(authorize, {
			headers: { cookie, accept: "application/json" },
		});
		const consent = new URL(((await toConsent.json()) as { url: string }).url, origin);
		const decision = await authApi("/oauth2/consent", cookie, {
			accept: true,
			oauth_query: consent.search.slice(1),
		});
		const callback = new URL(((await decision.json()) as { url: string }).url);
		await transport().finishAuth(callback.searchParams);
		await client.connect(transport());
		const scope = provider.savedTokens?.scope ?? "";
		expect(scope).toContain("agents");
		expect(scope).not.toContain("agents:run");
		const tools = await client.listTools();
		expect(tools.tools.length).toBeGreaterThan(0);
		await client.close();
	});

	it("refuses a refresh when only another consent of the client keeps offline access", async () => {
		const owner = await signUp(agents, origin, "split-consent-owner");
		const provider = new MemoryProvider();
		const client = await connectAgent(
			agents,
			origin,
			owner.headers.cookie,
			provider,
			"203.0.113.13",
		);
		await client.close();
		// One client can also hold a workspace-pinned consent for the same person, which keeps
		// its own scopes. It must not keep the operator token's offline access alive.
		const consent = (await agents.db
			.prepare("SELECT * FROM oauth_consent WHERE client_id = ? AND user_id = ?")
			.bind(provider.client?.client_id ?? "", owner.userId)
			.first()) as Record<string, unknown>;
		await agents.db
			.prepare(
				"INSERT INTO oauth_consent(id,client_id,user_id,reference_id,resources,requested_user_info_claims,scopes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
			)
			.bind(
				`${consent.id}-pinned`,
				consent.client_id,
				consent.user_id,
				"some-pinned-workspace",
				consent.resources ?? null,
				consent.requested_user_info_claims ?? null,
				JSON.stringify(["openid", "offline_access", "agents:external-read"]),
				consent.created_at,
				consent.updated_at,
			)
			.run();
		await agents.db
			.prepare(
				"UPDATE oauth_consent SET scopes = ? WHERE client_id = ? AND user_id = ? AND reference_id IS NULL",
			)
			.bind(
				JSON.stringify(["openid", "profile", "email", "agents", "agents:run"]),
				provider.client?.client_id ?? "",
				owner.userId,
			)
			.run();
		const refreshed = await agents.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: provider.client?.client_id ?? "",
				refresh_token: provider.savedTokens?.refresh_token ?? "",
				resource: `${origin}/mcp`,
			}),
		});
		expect(refreshed.status).toBe(400);
		const body = (await refreshed.json()) as { error?: string };
		expect(body.error).toBe("invalid_grant");
	});

	it("scopes a requested refresh down to the consent that remains", async () => {
		const owner = await signUp(agents, origin, "scope-down-owner");
		const provider = new MemoryProvider();
		const client = await connectAgent(
			agents,
			origin,
			owner.headers.cookie,
			provider,
			"203.0.113.14",
		);
		await client.close();
		// A re-approval drops task access. A refresh asking for offline access only must not
		// come back with the agents scope the client never asked for this time.
		await agents.db
			.prepare("UPDATE oauth_consent SET scopes = ? WHERE client_id = ? AND user_id = ?")
			.bind(
				JSON.stringify(["openid", "profile", "email", "offline_access", "agents"]),
				provider.client?.client_id ?? "",
				owner.userId,
			)
			.run();
		const refreshed = await agents.fetch(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: provider.client?.client_id ?? "",
				refresh_token: provider.savedTokens?.refresh_token ?? "",
				resource: `${origin}/mcp`,
				scope: "offline_access",
			}),
		});
		expect(refreshed.status).toBe(200);
		const renewed = (await refreshed.json()) as { access_token?: string };
		const payload = renewed.access_token?.split(".")[1] ?? "";
		const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as {
			scope?: string;
		};
		expect(claims.scope ?? "").toContain("offline_access");
		expect(claims.scope ?? "").not.toContain("agents");
	});
});
