import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createDb, type Database } from "../db";
import { createAuth } from "./config";

const origin = "https://agents.test";
const redirectUri = "http://127.0.0.1:47199/callback";
const clientId = "https://client.example/oauth/client.json";

let mf: Miniflare;
let db: Database;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "auth-cimd-test" },
		}),
	);
	const d1 = await mf.getD1Database("DB");
	const migrations = resolve(import.meta.dirname, "../../../migrations");
	for (const file of readdirSync(migrations)
		.filter((name) => name.endsWith(".sql"))
		.sort()) {
		const statements = readFileSync(join(migrations, file), "utf8")
			.split("--> statement-breakpoint")
			.map((statement) => statement.trim())
			.filter(Boolean);
		await d1.batch(statements.map((statement) => d1.prepare(statement)));
	}
	db = createDb(d1 as unknown as D1Database);
});

afterAll(async () => {
	await mf?.dispose();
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

async function post(
	auth: ReturnType<typeof createAuth>,
	path: string,
	cookie: string,
	body: object,
) {
	return auth.handler(
		new Request(`${origin}/api/auth${path}`, {
			method: "POST",
			headers: { "content-type": "application/json", origin, cookie },
			body: JSON.stringify(body),
		}),
	);
}

const metadataFetch: ClientMetadataResourceFetch = async (input) => {
	const url = new Request(input).url;
	if (url !== clientId) return new Response("not found", { status: 404 });
	return Response.json({
		client_id: clientId,
		client_name: "CIMD integration test",
		redirect_uris: [redirectUri],
		grant_types: ["authorization_code", "refresh_token"],
		response_types: ["code"],
		token_endpoint_auth_method: "none",
	});
};

it("admits a Client ID Metadata Document beside dynamic registration", async () => {
	const withoutCimd = createAuth({
		db,
		secret: "a-test-secret-that-is-long-enough-for-better-auth",
		baseURL: origin,
		mcpResource: `${origin}/mcp`,
	});
	const gatedMetadata = await withoutCimd.handler(
		new Request(`${origin}/api/auth/.well-known/oauth-authorization-server`),
	);
	expect((await gatedMetadata.json()) as Record<string, unknown>).not.toHaveProperty(
		"client_id_metadata_document_supported",
	);

	const auth = createAuth({
		db,
		secret: "a-test-secret-that-is-long-enough-for-better-auth",
		baseURL: origin,
		mcpResource: `${origin}/mcp`,
		cimd: { fetchClientMetadataResource: metadataFetch },
	});
	const metadata = await auth.handler(
		new Request(`${origin}/api/auth/.well-known/oauth-authorization-server`),
	);
	expect(metadata.status).toBe(200);
	expect(await metadata.json()).toMatchObject({
		client_id_metadata_document_supported: true,
		registration_endpoint: `${origin}/api/auth/oauth2/register`,
	});

	const signUp = await auth.api.signUpEmail({
		body: { name: "Rae", email: "rae@example.com", password: "a-long-test-password" },
		returnHeaders: true,
	});
	const cookie = signUp.headers
		.getSetCookie()
		.map((line) => line.split(";")[0])
		.join("; ");

	const verifier = base64url(randomBytes(32));
	const challenge = base64url(createHash("sha256").update(verifier).digest());
	const authorize = new URL(`${origin}/api/auth/oauth2/authorize`);
	authorize.search = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: redirectUri,
		scope: "openid offline_access agents",
		resource: `${origin}/mcp`,
		code_challenge: challenge,
		code_challenge_method: "S256",
		state: "cimd-state",
	}).toString();
	const first = await auth.handler(new Request(authorize, { headers: { cookie } }));
	expect([200, 302]).toContain(first.status);
	const consentUrl = await location(first);
	expect(consentUrl.pathname).toBe("/oauth/consent");

	const decision = await post(auth, "/oauth2/consent", cookie, {
		accept: true,
		oauth_query: consentUrl.search.slice(1),
	});
	expect(decision.status).toBe(200);
	const callback = await location(decision);
	expect(`${callback.origin}${callback.pathname}`).toBe(redirectUri);
	expect(callback.searchParams.get("state")).toBe("cimd-state");
	const code = callback.searchParams.get("code");
	expect(code).toBeTruthy();

	const token = await auth.handler(
		new Request(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				client_id: clientId,
				redirect_uri: redirectUri,
				resource: `${origin}/mcp`,
				code: code ?? "",
				code_verifier: verifier,
			}),
		}),
	);
	expect(token.status).toBe(200);
	const tokens = (await token.json()) as { access_token?: string; refresh_token?: string };
	expect(tokens.access_token).toBeTruthy();
	expect(tokens.refresh_token).toBeTruthy();

	const stored = await db.query.oauthClient.findFirst({
		where: (client, { eq }) => eq(client.clientId, clientId),
	});
	expect(stored).toMatchObject({ clientId, clientDiscoveryId: "cimd" });

	const refresh = await auth.handler(
		new Request(`${origin}/api/auth/oauth2/token`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded", origin },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: clientId,
				refresh_token: tokens.refresh_token ?? "",
				resource: `${origin}/mcp`,
			}),
		}),
	);
	expect(refresh.status).toBe(200);
	expect((await refresh.json()) as { access_token?: string }).toMatchObject({
		access_token: expect.any(String),
	});
});
