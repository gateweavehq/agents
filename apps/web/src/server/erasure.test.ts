import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createDb, type Database, schema } from "./db";
import { forgetInWorkspaces, retryErasures } from "./erasure";

// Real D1 queries, with a stand-in for the registries: these tests are about what fails.
const unreachable = vi.hoisted(() => new Set<string>());
vi.mock("./registry", () => ({
	findRegistry: async (_db: unknown, workspaceId: string) => ({
		forgetPerson: async () => {
			if (unreachable.has(workspaceId)) throw new Error("unreachable");
		},
	}),
}));

const DAY = 24 * 60 * 60 * 1000;
const { organization, pendingErasure } = schema;
let mf: Miniflare;
let db: Database;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "erasure-test" },
		}),
	);
	const d1 = await mf.getD1Database("DB");
	const migrations = resolve(import.meta.dirname, "../../migrations");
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

beforeEach(async () => {
	unreachable.clear();
	vi.spyOn(console, "error").mockImplementation(() => {});
	await db.delete(organization).run();
});

async function pending(organizationId: string, age: number, lastTriedAt: number | null = null) {
	await db
		.insert(organization)
		.values({
			id: organizationId,
			name: organizationId,
			slug: organizationId,
			createdAt: new Date(0),
		})
		.run();
	await db
		.insert(pendingErasure)
		.values({ userId: "ada", organizationId, createdAt: Date.now() - age, lastTriedAt })
		.run();
}

const left = async () =>
	(await db.select().from(pendingErasure).all()).map((row) => row.organizationId).sort();

it("leaves a workspace that did not answer for tomorrow, and fails once it is a day old", async () => {
	await pending("fresh", DAY / 2);
	await pending("fine", 2 * DAY);
	unreachable.add("fresh");
	await retryErasures(db);
	expect(await left()).toEqual(["fresh"]);

	await pending("old", DAY + 1000);
	unreachable.add("old");
	await expect(retryErasures(db)).rejects.toThrow("1 erasures are more than a day old");
	expect(await left()).toEqual(["fresh", "old"]);
});

it("fails for an old one that this run did not get to", async () => {
	await pending("waiting", 3 * DAY, Date.now());
	for (let index = 0; index < 20; index++) await pending(`new-${index}`, 1000);
	await expect(retryErasures(db)).rejects.toThrow("1 erasures are more than a day old");
	expect(await left()).toEqual(["waiting"]);
	await retryErasures(db);
	expect(await left()).toEqual([]);
});

it.each([
	["the time of a try", "UPDATE", true],
	["that it is done", "DELETE", false],
])(
	"fails at once when D1 does not note %s, but not for the one who deleted the account",
	async (_what, statement, fails) => {
		await pending("fresh", 1000);
		if (fails) unreachable.add("fresh");
		await db.run(
			`CREATE TRIGGER unnoted BEFORE ${statement} ON pending_erasure BEGIN SELECT RAISE(ABORT, 'no'); END`,
		);
		try {
			await expect(retryErasures(db)).rejects.toThrow("1 were not noted");
			await forgetInWorkspaces(db, "ada");
		} finally {
			await db.run("DROP TRIGGER unnoted");
		}
	},
);
