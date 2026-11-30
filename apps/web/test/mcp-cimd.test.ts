import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { authApi, redirectUrl } from "./mcp-client";

// Client metadata documents through the built Worker, so the default transport runs in workerd.

const origin = "https://agents-cimd.test";
const clientId = "https://gateweave.com/oauth/client.json";
const redirectingClientId = "https://gateweave.com/oauth/redirecting-client.json";
const redirectTarget = "https://gateweave.com/oauth/redirect-target.json";

let agents: Awaited<ReturnType<typeof startAgents>>;

function documentFor(id: string) {
	return {
		client_id: id,
		client_name: "CIMD workerd integration test",
		redirect_uris: [redirectUrl],
		grant_types: ["authorization_code", "refresh_token"],
		response_types: ["code"],
		token_endpoint_auth_method: "none",
	};
}

beforeAll(async () => {
	agents = await startAgents(origin, {
		settings: { OAUTH_CIMD: "1" },
		hosts: {
			"gateweave.com": (request) => {
				if (request.url === clientId || request.url === redirectTarget) {
					return Response.json(documentFor(request.url));
				}
				if (request.url === redirectingClientId) {
					return new Response(null, { status: 302, headers: { location: redirectTarget } });
				}
				return new Response("not found", { status: 404 });
			},
		},
	});
});

afterAll(async () => {
	await agents?.dispose();
});

function base64url(input: Uint8Array) {
	return Buffer.from(input).toString("base64url");
}

async function location(response: Response) {
	const header = response.headers.get("location");
	if (header) return new URL(header, origin);
	const body = (await response.json()) as { url?: string };
	if (!body.url) throw new Error(`Expected a redirect or url, got ${response.status}`);
	return new URL(body.url, origin);
}

function authorization(id: string) {
	const verifier = base64url(randomBytes(32));
	const challenge = base64url(createHash("sha256").update(verifier).digest());
	const url = new URL(`${origin}/api/auth/oauth2/authorize`);
	url.search = new URLSearchParams({
		response_type: "code",
		client_id: id,
		redirect_uri: redirectUrl,
		scope: "openid offline_access agents",
		resource: `${origin}/mcp`,
		code_challenge: challenge,
		code_challenge_method: "S256",
		state: "workerd-cimd",
	}).toString();
	return { url, verifier };
}

describe("Client ID Metadata Documents in workerd", () => {
	it("uses the default Workers transport without following redirects", async () => {
		const owner = await signUp(agents, origin, "cimd-workerd-owner");
		const first = await agents.fetch(authorization(clientId).url, { headers: owner.headers });
		expect([200, 302]).toContain(first.status);
		const consentUrl = await location(first);
		expect(consentUrl.pathname).toBe("/oauth/consent");
		const decision = await authApi(agents, origin, "/oauth2/consent", owner.headers.cookie, {
			accept: true,
			oauth_query: consentUrl.search.slice(1),
		});
		expect(decision.status).toBe(200);
		expect(agents.outbound).toContain(clientId);

		const redirected = await agents.fetch(authorization(redirectingClientId).url, {
			headers: owner.headers,
		});
		expect(redirected.status).toBe(400);
		expect(agents.outbound.filter((url) => url === redirectingClientId)).toHaveLength(1);
		expect(agents.outbound).not.toContain(redirectTarget);
	});

	it("keeps auth usable when the CIMD flag is set without a pinned auth URL", async () => {
		await agents.restartWith({ BETTER_AUTH_URL: null });
		const owner = await signUp(agents, origin, "cimd-without-base-url");
		expect(owner.userId).toBeTruthy();
	});
});
