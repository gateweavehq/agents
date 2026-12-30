import {
	Client,
	StreamableHTTPClientTransport,
	UnauthorizedError,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { authApi, MemoryProvider, redirectUrl } from "./mcp-client";

// The agents:code scope (AGT-324) over OAuth: never a default, issued only when a client asks
// for it by its exact name, no change to the scopes older tokens carry, and absent from the demo.

type Agents = Awaited<ReturnType<typeof startAgents>>;
let registrations = 0;

async function register(agents: Agents, origin: string, scope?: string) {
	return agents.fetch(`${origin}/api/auth/oauth2/register`, {
		method: "POST",
		// Each from its own address: registration is rate limited per address.
		headers: {
			"content-type": "application/json",
			origin,
			"cf-connecting-ip": `203.0.113.${++registrations}`,
		},
		body: JSON.stringify({
			client_name: "Code scope test",
			redirect_uris: [redirectUrl],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
			...(scope && { scope }),
		}),
	});
}

async function scopesOffered(agents: Agents, origin: string) {
	const server = (await (
		await agents.fetch(`${origin}/.well-known/oauth-authorization-server/api/auth`)
	).json()) as { scopes_supported?: string[] };
	const resource = (await (
		await agents.fetch(`${origin}/.well-known/oauth-protected-resource/mcp`)
	).json()) as { scopes_supported?: string[] };
	return { server: server.scopes_supported ?? [], resource: resource.scopes_supported ?? [] };
}

describe("the agents:code scope", () => {
	const origin = "https://agents-scope.test";
	let agents: Agents;

	beforeAll(async () => {
		agents = await startAgents(origin);
	});

	afterAll(async () => {
		await agents?.dispose();
	});

	/** Runs the whole flow and returns the token's scope; `scope` replaces the challenge's. */
	async function tokenScope(cookie: string, scope?: string) {
		const provider = new MemoryProvider();
		const transport = () =>
			new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
				authProvider: provider,
				fetch: agents.fetch,
			});
		const client = new Client({ name: "code-scope-test", version: "1.0.0" });
		await expect(client.connect(transport())).rejects.toBeInstanceOf(UnauthorizedError);
		const authorize = provider.authorizationUrl;
		if (!authorize) throw new Error("The client was never sent to authorize");
		if (scope) authorize.searchParams.set("scope", scope);
		const toConsent = await agents.fetch(authorize, {
			headers: { cookie, accept: "application/json" },
		});
		const consent = new URL(((await toConsent.json()) as { url: string }).url, origin);
		const decision = await authApi(agents, origin, "/oauth2/consent", cookie, {
			accept: true,
			oauth_query: consent.search.slice(1),
		});
		const callback = new URL(((await decision.json()) as { url: string }).url);
		await transport().finishAuth(callback.searchParams);
		await client.connect(transport());
		await client.close();
		return (provider.savedTokens?.scope ?? "").split(" ");
	}

	it("is offered, but a client that does not ask for it gets the same scopes as before", async () => {
		const offered = await scopesOffered(agents, origin);
		expect(offered.server).toContain("agents:code");
		expect(offered.resource).toEqual(["agents", "agents:run", "agents:code"]);

		const owner = await signUp(agents, origin, "scope-default");
		// The challenge's own scope, as every client before AGT-324 asked.
		const scope = await tokenScope(owner.headers.cookie);
		expect(scope).toEqual(expect.arrayContaining(["agents", "agents:run"]));
		expect(scope).not.toContain("agents:code");
		// A registration's scope is the ceiling Better Auth stores for every dynamic client, as with
		// agents:run: what a token carries is what the client asked for and the person approved.
	});

	it("is issued when a client asks for it by name", async () => {
		const owner = await signUp(agents, origin, "scope-explicit");
		const scope = await tokenScope(
			owner.headers.cookie,
			"openid offline_access agents agents:code",
		);
		expect(scope).toEqual(expect.arrayContaining(["agents", "agents:code"]));
		expect(scope).not.toContain("agents:run");

		const registered = await register(agents, origin, "openid agents agents:code");
		expect(registered.status).toBeLessThan(300);
	});

	it("refuses names that only look like it", async () => {
		const owner = await signUp(agents, origin, "scope-lookalike");
		for (const lookalike of ["agents:code-x", "Agents:Code", "AGENTS:CODE", "agents:code:all"]) {
			expect((await register(agents, origin, `openid agents ${lookalike}`)).status).toBe(400);

			const authorize = new URL(`${origin}/api/auth/oauth2/authorize`);
			const client = (await (await register(agents, origin, "openid agents")).json()) as {
				client_id: string;
			};

			authorize.search = new URLSearchParams({
				response_type: "code",
				client_id: client.client_id,
				redirect_uri: redirectUrl,
				scope: `openid agents ${lookalike}`,
				resource: `${origin}/mcp`,
				code_challenge: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
				code_challenge_method: "S256",
				state: "lookalike",
			}).toString();
			const response = await agents.fetch(authorize, {
				headers: { cookie: owner.headers.cookie, accept: "application/json" },
				redirect: "manual",
			});
			const answer = response.headers.get("location") ?? (await response.text());
			expect(answer).toContain("invalid_scope");
		}
	});
});

describe("the agents:code scope on the public demo", () => {
	const origin = "https://agents-scope-demo.test";
	let agents: Agents;

	beforeAll(async () => {
		agents = await startAgents(origin, { settings: { AGENTS_DEMO: "1" } });
	});

	afterAll(async () => {
		await agents?.dispose();
	});

	it("is neither offered nor registered", async () => {
		const offered = await scopesOffered(agents, origin);
		expect(offered.server).not.toContain("agents:code");
		expect(offered.resource).toEqual(["agents", "agents:run"]);
		expect((await register(agents, origin, "openid agents agents:code")).status).toBe(400);
		expect((await register(agents, origin, "openid agents")).status).toBeLessThan(300);
	});
});
