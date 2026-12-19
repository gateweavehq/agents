import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Database, schema } from "../db";
import { hasConsent, operatorApprovalBinding, operatorConsentRequirements } from "./grants";

let mf: Miniflare;
let db: Database;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "operator-consent-test" },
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
	const now = new Date();
	await db.insert(schema.user).values({
		id: "user-1",
		name: "Synthetic User",
		email: "synthetic@example.test",
		emailVerified: true,
		createdAt: now,
		updatedAt: now,
	});
	await db.insert(schema.oauthClient).values({
		id: "client-row-1",
		clientId: "client-1",
		redirectUris: ["https://client.test/callback"],
		applicationType: "web",
		tokenEndpointAuthMethod: "none",
		grantTypes: ["authorization_code"],
		responseTypes: ["code"],
		requirePKCE: true,
		scopes: ["openid", "offline_access", "agents", "agents:run"],
		createdAt: now,
		updatedAt: now,
	});
	await db.insert(schema.oauthClient).values({
		id: "client-row-2",
		clientId: "client-2",
		redirectUris: ["https://other.test/callback"],
		applicationType: "web",
		tokenEndpointAuthMethod: "none",
		grantTypes: ["authorization_code"],
		responseTypes: ["code"],
		requirePKCE: true,
		scopes: ["openid", "offline_access", "agents"],
		createdAt: now,
		updatedAt: now,
	});
	await db.insert(schema.oauthConsent).values({
		id: "consent-1",
		clientId: "client-1",
		userId: "user-1",
		scopes: ["openid", "offline_access", "agents", "agents:run"],
		createdAt: now,
		updatedAt: now,
	});
});

afterAll(async () => {
	await mf?.dispose();
});

describe("operator consent predicates", () => {
	it("withholds an exact binding when a token cannot name an approval", () => {
		expect(operatorApprovalBinding({ sub: "user-1", azp: "client-1", scope: "agents" })).toBeNull();
		expect(
			operatorApprovalBinding({
				sub: "user-1",
				azp: "client-1",
				consent_id: "consent-1",
				scope: "agents agents:run",
			}),
		).toEqual({
			userId: "user-1",
			clientId: "client-1",
			consentId: "consent-1",
			required: ["agents", "agents:run"],
		});
	});

	it("requires read access for every token and task consent only for task tokens", () => {
		expect(operatorConsentRequirements("openid agents")).toEqual(["agents"]);
		expect(operatorConsentRequirements(["openid", "agents", "agents:run"])).toEqual([
			"agents",
			"agents:run",
		]);
	});

	it("requires code consent for a token that carries agents:code, and only then", () => {
		expect(operatorConsentRequirements("agents agents:code")).toEqual(["agents", "agents:code"]);
		expect(operatorConsentRequirements("agents agents:run agents:code")).toEqual([
			"agents",
			"agents:run",
			"agents:code",
		]);
		expect(operatorConsentRequirements("agents agents:run")).not.toContain("agents:code");
	});

	it("accepts only the exact active approval for the same person and client", async () => {
		await expect(
			hasConsent(db, "user-1", "consent-1", ["agents", "agents:run"], "client-1"),
		).resolves.toBe(true);
		await expect(hasConsent(db, "user-1", "consent-1", ["agents"], "client-2")).resolves.toBe(
			false,
		);
		await expect(hasConsent(db, "user-2", "consent-1", ["agents"], "client-1")).resolves.toBe(
			false,
		);
		await expect(hasConsent(db, "user-1", "another-consent", ["agents"], "client-1")).resolves.toBe(
			false,
		);
	});

	it("does not treat operator read consent as task consent", async () => {
		const now = new Date();
		await db.insert(schema.oauthConsent).values({
			id: "consent-read",
			clientId: "client-1",
			userId: "user-1",
			scopes: ["openid", "offline_access", "agents"],
			createdAt: now,
			updatedAt: now,
		});
		await expect(
			hasConsent(
				db,
				"user-1",
				"consent-read",
				operatorConsentRequirements("agents agents:run"),
				"client-1",
			),
		).resolves.toBe(false);
		await expect(
			hasConsent(db, "user-1", "consent-read", operatorConsentRequirements("agents"), "client-1"),
		).resolves.toBe(true);
	});
});
