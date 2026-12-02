import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { authApi, redirectUrl } from "./mcp-client";

// Client metadata documents through the built Worker, so the default transport runs in workerd.

const origin = "https://agents-cimd.test";
const clientId = "https://gateweave.com/oauth/client.json";
const redirectingClientId = "https://gateweave.com/oauth/redirecting-client.json";
const longClientId = `https://gateweave.com/oauth/${"long-client-".repeat(24)}.json`;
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
			// workerd's node:dns lookup uses DNS over HTTPS, which the harness also intercepts.
			"cloudflare-dns.com": (request) => {
				const query = new URL(request.url).searchParams;
				const type = query.get("type");
				const answer =
					type === "A"
						? [{ name: query.get("name"), type: 1, TTL: 60, data: "93.184.216.34" }]
						: type === "AAAA"
							? [
									{
										name: query.get("name"),
										type: 28,
										TTL: 60,
										data: "2606:2800:220:1:248:1893:25c8:1946",
									},
								]
							: [];
				return Response.json({
					Status: 0,
					TC: false,
					RD: true,
					RA: true,
					AD: false,
					CD: false,
					Question: [{ name: query.get("name"), type: type === "AAAA" ? 28 : 1 }],
					Answer: answer,
				});
			},
			"gateweave.com": (request) => {
				if (
					request.url === clientId ||
					request.url === redirectTarget ||
					request.url === longClientId
				) {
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

function authorization(id: string, base = origin) {
	const verifier = base64url(randomBytes(32));
	const challenge = base64url(createHash("sha256").update(verifier).digest());
	const url = new URL(`${base}/api/auth/oauth2/authorize`);
	url.search = new URLSearchParams({
		response_type: "code",
		client_id: id,
		redirect_uri: redirectUrl,
		scope: "openid offline_access agents",
		resource: `${base}/mcp`,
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

	it("lets a long metadata client reach the consent page", async () => {
		expect(longClientId.length).toBeGreaterThan(256);
		expect(longClientId.length).toBeLessThanOrEqual(2048);
		const owner = await signUp(agents, origin, "cimd-long-client-owner");
		const first = await agents.fetch(authorization(longClientId).url, { headers: owner.headers });
		expect([200, 302]).toContain(first.status);
		const consentUrl = await location(first);
		expect(consentUrl.pathname).toBe("/oauth/consent");

		const page = await agents.fetch(consentUrl, { headers: owner.headers });
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain("CIMD workerd integration test");
		expect(html).toContain("identifies itself at");
		expect(html).toMatch(/identifies itself at[\s\S]{0,120}gateweave\.com/);
		expect(html).not.toContain("This request is no longer valid");
		expect(agents.outbound).toContain(longClientId);
	});

	it("shows the invalid-request page instead of a 500 for an over-long client id", async () => {
		const overlongId = `https://gateweave.com/oauth/${"x".repeat(2049)}.json`;
		expect(overlongId.length).toBeGreaterThan(2048);
		const owner = await signUp(agents, origin, "cimd-overlong-owner");
		const page = await agents.fetch(
			`${origin}/oauth/consent?client_id=${encodeURIComponent(overlongId)}`,
			{ headers: owner.headers },
		);
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain("This request is no longer valid");
	});

	it("keeps auth usable when the CIMD flag is set without a pinned auth URL", async () => {
		await agents.restartWith({ BETTER_AUTH_URL: null });
		const owner = await signUp(agents, origin, "cimd-without-base-url");
		expect(owner.userId).toBeTruthy();
	});

	it("stays closed without the CIMD gate", async () => {
		const offOrigin = "https://agents-cimd-off.test";
		const off = await startAgents(offOrigin);
		try {
			const metadata = await off.fetch(
				`${offOrigin}/api/auth/.well-known/oauth-authorization-server`,
			);
			expect(metadata.status).toBe(200);
			expect(await metadata.json()).not.toHaveProperty("client_id_metadata_document_supported");

			const owner = await signUp(off, offOrigin, "cimd-gate-off-owner");
			const id = "https://gateweave.com/oauth/gate-off-client.json";
			const response = await off.fetch(authorization(id, offOrigin).url, {
				headers: owner.headers,
				redirect: "manual",
			});
			// Better Auth answers an unknown client through its normal error redirect; every form is a refusal.
			expect([400, 302, 200]).toContain(response.status);
			if (response.status === 302) {
				expect(response.headers.get("location")).toContain("error=invalid_client");
			} else {
				const body = (await response.json()) as { error?: string; url?: string };
				expect(body.error ?? body.url).toContain("invalid_client");
			}
			expect(off.outbound).toEqual([]);
		} finally {
			await off.dispose();
		}
	});
});
