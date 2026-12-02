import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { and, eq } from "drizzle-orm";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signedOAuthQuery } from "../../lib/oauth-query";
import { createDb, type Database, schema } from "../db";
import { createAuth, externalWorkspaceReference } from "./config";
import {
	bindWorkspaceToSignedQuery,
	signedExternalWorkspaceName,
	validSignedQuery,
} from "./external-consent";
import { EXTERNAL_MCP_SCOPE } from "./scopes";

const SECRET = "a-test-secret-that-is-long-enough-for-better-auth";
const BASE = "https://agents.test";
const EXTERNAL = `${BASE}/mcp/external`;
const CLIENT = "https://client.test/metadata.json";
const REDIRECT = "https://client.test/callback";

let mf: Miniflare;
let db: Database;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "external-consent-test" },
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

function auth() {
	return createAuth({
		db,
		secret: SECRET,
		baseURL: BASE,
		mcpResource: `${BASE}/mcp`,
		externalMcpResource: EXTERNAL,
	});
}

async function signIn(instance: ReturnType<typeof auth>, email: string) {
	const { headers, response } = await instance.api.signUpEmail({
		body: { name: "Morgan", email, password: "a-long-test-password" },
		returnHeaders: true,
	});
	return {
		userId: response.user.id,
		cookie: headers
			.getSetCookie()
			.map((line) => line.split(";")[0])
			.join("; "),
	};
}

async function workspace(id: string, userId: string) {
	const now = new Date();
	await db.insert(schema.organization).values({ id, name: id, slug: id, createdAt: now });
	await db.insert(schema.member).values({
		id: `member-${id}`,
		organizationId: id,
		userId,
		role: "owner",
		createdAt: now,
	});
}

async function client() {
	if (await db.query.oauthClient.findFirst({ where: eq(schema.oauthClient.clientId, CLIENT) }))
		return;
	const now = new Date();
	await db.insert(schema.oauthClient).values({
		id: `oauth-client-${crypto.randomUUID()}`,
		clientId: CLIENT,
		redirectUris: [REDIRECT],
		applicationType: "web",
		tokenEndpointAuthMethod: "none",
		grantTypes: ["authorization_code"],
		responseTypes: ["code"],
		requirePKCE: false,
		scopes: ["openid", "profile", "email", "offline_access", EXTERNAL_MCP_SCOPE],
		createdAt: now,
		updatedAt: now,
	});
	await db.insert(schema.oauthClientResource).values({
		id: `oauth-client-resource-${crypto.randomUUID()}`,
		clientId: CLIENT,
		resourceId: EXTERNAL,
		createdAt: now,
	});
}

function request(instance: ReturnType<typeof auth>, path: string, cookie: string, body?: object) {
	return instance.handler(
		new Request(`${BASE}/api/auth${path}`, {
			method: body ? "POST" : "GET",
			headers: {
				cookie,
				origin: BASE,
				accept: "application/json",
				...(body ? { "content-type": "application/json" } : {}),
			},
			...(body ? { body: JSON.stringify(body) } : {}),
		}),
	);
}

async function redirectTarget(response: Response): Promise<string> {
	const location = response.headers.get("location");
	if (location) return new URL(location, BASE).href;
	const body = (await response.json()) as { url?: string; redirect?: boolean };
	if (!body.url) throw new Error(`no redirect in ${response.status}`);
	return new URL(body.url, BASE).href;
}

async function begin(instance: ReturnType<typeof auth>, cookie: string) {
	const query = new URLSearchParams({
		response_type: "code",
		client_id: CLIENT,
		redirect_uri: REDIRECT,
		scope: `openid profile email offline_access ${EXTERNAL_MCP_SCOPE}`,
		resource: EXTERNAL,
		state: "client-state",
		code_challenge: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		code_challenge_method: "S256",
	});
	const response = await request(instance, `/oauth2/authorize?${query}`, cookie);
	expect(response.status).not.toBe(404);
	const target = new URL(await redirectTarget(response));
	return target;
}

describe("external MCP consent workspace binding", () => {
	it("keeps the approved workspace when the active workspace changes before approval", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "morgan@example.com");
		await workspace("w-shown", userId);
		await workspace("w-other", userId);
		await client();

		const chooser = await begin(instance, cookie);
		expect(chooser.pathname).toBe("/oauth/workspace");
		const unsignedQuery = chooser.search.slice(1);
		const chosen = await request(instance, "/oauth2/choose-external-workspace", cookie, {
			workspaceId: "w-shown",
			oauth_query: unsignedQuery,
		});
		expect(chosen.status).toBe(200);
		const { oauthQuery } = (await chosen.json()) as { oauthQuery: string };
		expect(new URLSearchParams(oauthQuery).get("agents_workspace")).toBe("w-shown");

		const continued = await request(instance, "/oauth2/continue", cookie, {
			postLogin: true,
			oauth_query: oauthQuery,
		});
		const consent = new URL(await redirectTarget(continued));
		expect(consent.pathname).toBe("/oauth/consent");
		const consentQuery = consent.search.slice(1);
		expect(new URLSearchParams(consentQuery).get("agents_workspace")).toBe("w-shown");

		await db
			.update(schema.session)
			.set({ activeOrganizationId: "w-other" })
			.where(eq(schema.session.userId, userId));
		const approved = await request(instance, "/oauth2/consent", cookie, {
			accept: true,
			oauth_query: consentQuery,
		});
		expect(approved.status).toBe(200);

		const grant = await db.query.oauthConsent.findFirst({
			where: eq(schema.oauthConsent.userId, userId),
		});
		expect(grant?.referenceId).toBe("w-shown");
		const active = await db
			.select({ activeOrganizationId: schema.session.activeOrganizationId })
			.from(schema.session)
			.where(eq(schema.session.userId, userId))
			.get();
		expect(active?.activeOrganizationId).toBe("w-other");
	});

	it("fails closed when the signed request does not name a workspace", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "no-workspace@example.com");
		await workspace("w-no-choice", userId);
		await client();
		const chooser = await begin(instance, cookie);
		const response = await request(instance, "/oauth2/consent", cookie, {
			accept: true,
			oauth_query: chooser.search.slice(1),
		});
		expect(response.status).toBe(400);
	});

	it("fails closed when membership in the signed workspace is gone at approval", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "removed@example.com");
		await workspace("w-removed", userId);
		await client();
		const chooser = await begin(instance, cookie);
		const chosen = await request(instance, "/oauth2/choose-external-workspace", cookie, {
			workspaceId: "w-removed",
			oauth_query: chooser.search.slice(1),
		});
		const { oauthQuery } = (await chosen.json()) as { oauthQuery: string };
		const continued = await request(instance, "/oauth2/continue", cookie, {
			postLogin: true,
			oauth_query: oauthQuery,
		});
		const consentQuery = new URL(await redirectTarget(continued)).search.slice(1);
		await db
			.insert(schema.user)
			.values({ id: "u-remaining", name: "Rin", email: "rin@example.com" });
		await db.insert(schema.member).values({
			id: "member-remaining",
			organizationId: "w-removed",
			userId: "u-remaining",
			role: "owner",
			createdAt: new Date(),
		});
		await db
			.delete(schema.member)
			.where(and(eq(schema.member.organizationId, "w-removed"), eq(schema.member.userId, userId)));
		const response = await request(instance, "/oauth2/consent", cookie, {
			accept: true,
			oauth_query: consentQuery,
		});
		expect([400, 403]).toContain(response.status);
	});

	it("denies access without writing a grant or changing the active workspace", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "denies@example.com");
		await workspace("w-denied", userId);
		await workspace("w-active-denied", userId);
		await client();
		const chooser = await begin(instance, cookie);
		const chosen = await request(instance, "/oauth2/choose-external-workspace", cookie, {
			workspaceId: "w-denied",
			oauth_query: chooser.search.slice(1),
		});
		const { oauthQuery } = (await chosen.json()) as { oauthQuery: string };
		const continued = await request(instance, "/oauth2/continue", cookie, {
			postLogin: true,
			oauth_query: oauthQuery,
		});
		const consentQuery = new URL(await redirectTarget(continued)).search.slice(1);
		await db
			.insert(schema.user)
			.values({ id: "u-denied-owner", name: "Rin", email: "rin-denied@example.com" });
		await db.insert(schema.member).values({
			id: "member-denied-owner",
			organizationId: "w-denied",
			userId: "u-denied-owner",
			role: "owner",
			createdAt: new Date(),
		});
		await db
			.delete(schema.member)
			.where(and(eq(schema.member.organizationId, "w-denied"), eq(schema.member.userId, userId)));
		await db
			.update(schema.session)
			.set({ activeOrganizationId: "w-active-denied" })
			.where(eq(schema.session.userId, userId));
		const denied = await request(instance, "/oauth2/consent", cookie, {
			accept: false,
			oauth_query: consentQuery,
		});
		expect(denied.status).toBe(200);
		const callback = new URL(await redirectTarget(denied));
		expect(`${callback.origin}${callback.pathname}`).toBe(REDIRECT);
		expect(callback.searchParams.get("error")).toBe("access_denied");
		const grant = await db.query.oauthConsent.findFirst({
			where: eq(schema.oauthConsent.userId, userId),
		});
		expect(grant).toBeUndefined();
		const active = await db
			.select({ activeOrganizationId: schema.session.activeOrganizationId })
			.from(schema.session)
			.where(eq(schema.session.userId, userId))
			.get();
		expect(active?.activeOrganizationId).toBe("w-active-denied");
	});

	it("names the signed workspace rather than the active workspace", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "summary@example.com");
		await workspace("w-summary-signed", userId);
		await workspace("w-summary-active", userId);
		await client();
		const chooser = await begin(instance, cookie);
		const chosen = await request(instance, "/oauth2/choose-external-workspace", cookie, {
			workspaceId: "w-summary-signed",
			oauth_query: chooser.search.slice(1),
		});
		expect(chosen.status).toBe(200);
		const { oauthQuery } = (await chosen.json()) as { oauthQuery: string };
		await db
			.update(schema.session)
			.set({ activeOrganizationId: "w-summary-active" })
			.where(eq(schema.session.userId, userId));

		await expect(signedExternalWorkspaceName(db, SECRET, userId, oauthQuery)).resolves.toBe(
			"w-summary-signed",
		);
	});

	it("refuses a workspace changed after the query was signed", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "helper-tampered@example.com");
		await workspace("w-helper-signed", userId);
		await workspace("w-helper-other", userId);
		await client();
		const chooser = await begin(instance, cookie);
		const signed = await bindWorkspaceToSignedQuery(
			chooser.search.slice(1),
			"w-helper-signed",
			SECRET,
		);
		const tampered = new URLSearchParams(signed);
		tampered.set("agents_workspace", "w-helper-other");
		await expect(validSignedQuery(tampered.toString(), SECRET)).resolves.toBe(false);
		await expect(
			bindWorkspaceToSignedQuery(tampered.toString(), "w-helper-other", SECRET),
		).rejects.toMatchObject({ status: "BAD_REQUEST" });
		await expect(
			signedExternalWorkspaceName(db, SECRET, userId, tampered.toString()),
		).rejects.toMatchObject({ status: "BAD_REQUEST" });
	});

	it("withholds a signed workspace name without a membership join", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "helper-member@example.com");
		await workspace("w-helper-member", userId);
		const now = new Date();
		await db.insert(schema.organization).values({
			id: "w-helper-not-member",
			name: "w-helper-not-member",
			slug: "w-helper-not-member",
			createdAt: now,
		});
		await client();
		const chooser = await begin(instance, cookie);
		const signed = await bindWorkspaceToSignedQuery(
			chooser.search.slice(1),
			"w-helper-not-member",
			SECRET,
		);
		await expect(signedExternalWorkspaceName(db, SECRET, userId, signed)).resolves.toBeNull();
	});

	it("fails closed without a request-local external workspace", async () => {
		const instance = auth();
		const { userId } = await signIn(instance, "request-local@example.com");
		await workspace("w-request-local", userId);
		await expect(
			externalWorkspaceReference(db, userId, {
				session: { activeOrganizationId: "w-request-local" },
			}),
		).resolves.toBeUndefined();
		await expect(
			externalWorkspaceReference(db, userId, {
				session: { externalWorkspaceId: "w-request-local" },
			}),
		).resolves.toBe("w-request-local");
	});

	it("rejects a tampered authorization query at the workspace chooser", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "chooser-tampered@example.com");
		await workspace("w-chooser-tampered", userId);
		await client();
		const chooser = await begin(instance, cookie);
		const tampered = new URLSearchParams(chooser.search.slice(1));
		tampered.set("state", "forged-state");
		const response = await request(instance, "/oauth2/choose-external-workspace", cookie, {
			workspaceId: "w-chooser-tampered",
			oauth_query: tampered.toString(),
		});
		expect(response.status).toBe(400);
	});

	it("rejects a chooser workspace the person does not belong to", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "chooser-nonmember@example.com");
		await workspace("w-chooser-mine", userId);
		const now = new Date();
		await db.insert(schema.organization).values({
			id: "w-chooser-other",
			name: "w-chooser-other",
			slug: "w-chooser-other",
			createdAt: now,
		});
		await client();
		const chooser = await begin(instance, cookie);
		const response = await request(instance, "/oauth2/choose-external-workspace", cookie, {
			workspaceId: "w-chooser-other",
			oauth_query: chooser.search.slice(1),
		});
		expect(response.status).toBe(403);
	});

	it("accepts the signed part of a query carrying an unsigned tracking parameter", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "tracking@example.com");
		await workspace("w-tracking", userId);
		await client();
		const chooser = await begin(instance, cookie);
		const signedPart = signedOAuthQuery(`${chooser.search.slice(1)}&utm_source=share`);
		expect(signedPart).toBeTruthy();
		expect(new URLSearchParams(signedPart ?? "").has("utm_source")).toBe(false);
		const response = await request(instance, "/oauth2/choose-external-workspace", cookie, {
			workspaceId: "w-tracking",
			oauth_query: signedPart ?? "",
		});
		expect(response.status).toBe(200);
	});

	it("rejects a workspace changed after the query was signed", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "tampered@example.com");
		await workspace("w-signed", userId);
		await workspace("w-substituted", userId);
		await client();
		const chooser = await begin(instance, cookie);
		const chosen = await request(instance, "/oauth2/choose-external-workspace", cookie, {
			workspaceId: "w-signed",
			oauth_query: chooser.search.slice(1),
		});
		const { oauthQuery } = (await chosen.json()) as { oauthQuery: string };
		const tamperedParams = new URLSearchParams(oauthQuery);
		tamperedParams.set("agents_workspace", "w-substituted");
		const continued = await request(instance, "/oauth2/continue", cookie, {
			postLogin: true,
			oauth_query: tamperedParams.toString(),
		});
		expect(continued.status).toBe(400);
	});

	it("rejects consent when the signed query itself is missing", async () => {
		const instance = auth();
		const { userId, cookie } = await signIn(instance, "missing-query@example.com");
		await workspace("w-missing-query", userId);
		const response = await request(instance, "/oauth2/consent", cookie, { accept: true });
		expect(response.status).toBe(400);
	});
});
