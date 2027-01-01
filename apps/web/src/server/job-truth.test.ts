import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createDb, type Database, schema } from "./db";
import { clearAlarmStep, noteAlarmStep, readJobHealth } from "./job-health";
import { moveWorkspaces } from "./move";

// Real D1: what `/health/jobs` reads, and which workspaces a run moves.

const world = vi.hoisted(() => ({ moveWorkspace: vi.fn(), tried: [] as string[] }));

vi.mock("cloudflare:workers", () => ({ env: { REGISTRY: {}, CONVERSATIONS: {} } }));
vi.mock("./jurisdiction", () => ({ deploymentJurisdiction: () => "eu" }));
vi.mock("@gateweave/agents-registry", () => ({
	METER_NAME: "meter",
	moveWorkspace: world.moveWorkspace,
	objectsIn: () => ({
		getByName: () => ({ moveForget: async () => "forgotten" }),
	}),
}));
vi.mock("agents", () => ({ getAgentByName: vi.fn() }));
vi.mock("@gateweave/agents-runtime", () => ({ conversationName: vi.fn(), MOVED_IN: "moved-in" }));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
let mf: Miniflare;
let db: Database;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "job-truth-test" },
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
	await db.delete(schema.alarmNote).run();
	await db.delete(schema.moveWait).run();
	await db.delete(schema.organization).run();
	world.moveWorkspace.mockReset();
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});

const state = async (name: string, now = Date.now()) =>
	(await readJobHealth(db, false, now)).find((job) => job.name === name)?.state;

it("calls a daily job late an hour after its interval", async () => {
	const now = Date.now() + 30 * DAY;
	await db
		.insert(schema.jobRun)
		.values({ name: "pruning", ranAt: now - DAY - 2 * HOUR, ok: true })
		.onConflictDoUpdate({ target: schema.jobRun.name, set: { ranAt: now - DAY - 2 * HOUR } })
		.run();
	expect(await state("pruning", now)).toBe("late");
});

it("shows a workspace's step from its second failure in a row until it works", async () => {
	await noteAlarmStep(db, "one", "scans", 1);
	expect(await state("registry-alarms")).toBe("ok");
	await noteAlarmStep(db, "one", "scans", 2);
	await noteAlarmStep(db, "two", "scans", 3);
	expect(await state("registry-alarms")).toBe("failed");
	// Still there an hour on: only the step working takes it away.
	expect(await state("registry-alarms", Date.now() + HOUR)).toBe("failed");
	await clearAlarmStep(db, "one", "scans", 2);
	expect(await state("registry-alarms")).toBe("failed");
	await clearAlarmStep(db, "two", "scans", 3);
	expect(await state("registry-alarms")).toBe("ok");
});

async function workspaces(ids: string[]) {
	await db.$client.batch(
		ids.map((id, at) =>
			db.$client
				.prepare("INSERT INTO organization (id, name, slug, created_at) VALUES (?1, ?1, ?1, ?2)")
				.bind(id, at + 1),
		),
	);
}

it("does not let three that keep failing hold the rest", async () => {
	await workspaces(["bad-1", "bad-2", "bad-3", "good"]);
	world.tried.length = 0;
	world.moveWorkspace.mockImplementation(async () => {
		throw new Error("The copy differs");
	});
	const log = vi.mocked(console.error);
	for (
		let run = 0;
		run < 60 && !log.mock.calls.some(([line]) => String(line).includes("good"));
		run++
	) {
		await expect(moveWorkspaces(db)).rejects.toThrow("moves to eu failed");
	}
	expect(log.mock.calls.some(([line]) => String(line).includes("good"))).toBe(true);
});

it("fails once a workspace has waited every time for more than 7 days", async () => {
	await workspaces(["busy"]);
	world.moveWorkspace.mockResolvedValue({ moved: false, busy: 1 });
	await moveWorkspaces(db);
	await moveWorkspaces(db);
	await db
		.update(schema.moveWait)
		.set({ since: Date.now() - 8 * DAY })
		.run();
	await expect(moveWorkspaces(db)).rejects.toThrow("waited more than 7 days");
	// A try that fails for another reason starts the count again.
	world.moveWorkspace.mockRejectedValueOnce(new Error("unreachable"));
	await expect(moveWorkspaces(db)).rejects.toThrow("1 moves to eu failed");
	expect(
		await db.select().from(schema.moveWait).where(eq(schema.moveWait.workspaceId, "busy")).get(),
	).toBeUndefined();
	await moveWorkspaces(db);
});
