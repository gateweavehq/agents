import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	CODE_MCP_BYTES_PER_PERSON,
	CODE_MCP_CALLS_PER_PERSON,
	codeLimits,
} from "../src/server/mcp/code-limits";
import { startAgents } from "./agents-worker";

// The audit of code read over MCP: the migration's table and check, and its thirty-day retention.

const origin = "https://agents-code-audit.test";
let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin);
});

afterAll(async () => {
	await agents?.dispose();
});

const day = 24 * 60 * 60 * 1000;

async function insert(id: string, createdAt: number, outcome = "success") {
	await agents.db
		.prepare(
			"INSERT INTO code_mcp_audit(id,user_id,client_id,consent_id,workspace_id,repository_id,tool,pull_request,head_sha,base_sha,bytes,outcome,status,created_at,finished_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
		)
		.bind(
			id,
			"user",
			"client",
			"consent",
			"workspace",
			"repository",
			"read_file",
			7,
			"a".repeat(40),
			"b".repeat(40),
			1024,
			outcome,
			200,
			createdAt,
			createdAt,
		)
		.run();
}

describe("code MCP audit", () => {
	it("refuses an outcome the audit does not know", async () => {
		await expect(insert("code-audit-bad", Date.now(), "maybe")).rejects.toThrow();
	});

	it("prunes code MCP audit rows after thirty days", async () => {
		const now = Date.now();
		await insert("code-audit-old", now - 31 * day);
		await insert("code-audit-new", now - 2 * day);

		await agents.runScheduled();

		const rows = await agents.db
			.prepare(
				"SELECT id FROM code_mcp_audit WHERE id IN ('code-audit-old','code-audit-new') ORDER BY id",
			)
			.all<{ id: string }>();
		expect(rows.results).toEqual([{ id: "code-audit-new" }]);
	});

	it("decides parallel calls at the limit one at a time in the Durable Object", async () => {
		const limiter = await agents.rateLimiter("code-mcp-person:parallel");
		const pinned = Date.UTC(2026, 11, 19);
		const decisions = await Promise.all(
			Array.from({ length: 150 }, () => limiter.consume(CODE_MCP_CALLS_PER_PERSON, pinned)),
		);
		expect(decisions.filter((each) => each.allowed)).toHaveLength(120);
		expect(decisions.find((each) => !each.allowed)?.retryAfter).toBeGreaterThan(0);
	});

	it("keeps each person's byte budget to the UTC day in the Durable Object", async () => {
		// The real limits over the real object, on a clock the test sets.
		const clock = { now: Date.UTC(2026, 11, 19, 1) };
		const limits = codeLimits(
			async () => ({ allowed: true, retryAfter: null }),
			async (key, max, cost, resetAt) =>
				(await agents.rateLimiter(key)).spend(max, cost, resetAt, clock.now),
			() => clock.now,
		);
		const thirtyTwo = 32 * 1024 * 1024;
		expect((await limits.bytes("ledger-person", thirtyTwo)).allowed).toBe(true);
		clock.now = Date.UTC(2026, 11, 19, 13);
		expect(await limits.bytes("ledger-person", thirtyTwo)).toEqual({
			allowed: false,
			retryAfter: 11 * 60 * 60,
		});
		// What is left today still fits, to the byte, and not a byte more.
		const left = CODE_MCP_BYTES_PER_PERSON - thirtyTwo;
		expect((await limits.bytes("ledger-person", left)).allowed).toBe(true);
		expect((await limits.bytes("ledger-person", 1)).allowed).toBe(false);
		clock.now = Date.UTC(2026, 11, 20) + 1;
		expect((await limits.bytes("ledger-person", thirtyTwo)).allowed).toBe(true);
	});

	it("lets parallel charges in one day spend exactly the budget", async () => {
		const clock = { now: Date.UTC(2026, 11, 19, 9) };
		const limits = codeLimits(
			async () => ({ allowed: true, retryAfter: null }),
			async (key, max, cost, resetAt) =>
				(await agents.rateLimiter(key)).spend(max, cost, resetAt, clock.now),
			() => clock.now,
		);
		const chunk = CODE_MCP_BYTES_PER_PERSON / 64;
		const decisions = await Promise.all(
			Array.from({ length: 80 }, () => limits.bytes("parallel-person", chunk)),
		);
		expect(decisions.filter((each) => each.allowed)).toHaveLength(64);
		expect((await limits.bytes("parallel-person", 1)).allowed).toBe(false);
	});
});

describe("code MCP audit prune, on a pinned clock", () => {
	const pinnedOrigin = "https://agents-code-audit-pinned.test";
	const now = Date.UTC(2026, 11, 19, 3, 29);
	let pinned: Awaited<ReturnType<typeof startAgents>>;

	beforeAll(async () => {
		pinned = await startAgents(pinnedOrigin, {
			settings: {
				CODE_MCP_AUDIT_PRUNE_TEST: JSON.stringify({ now, batch: 2, maxBatches: 2 }),
			},
		});
	});

	afterAll(async () => {
		await pinned?.dispose();
	});

	async function insertAt(id: string, createdAt: number) {
		await pinned.db
			.prepare(
				"INSERT INTO code_mcp_audit(id,user_id,client_id,tool,bytes,outcome,created_at) VALUES(?,?,?,?,?,?,?)",
			)
			.bind(id, "user", "client", "read_file", 0, "success", createdAt)
			.run();
	}

	const left = async () =>
		(
			await pinned.db
				.prepare("SELECT id FROM code_mcp_audit ORDER BY created_at DESC, id")
				.all<{ id: string }>()
		).results.map((row: { id: string }) => row.id);

	it("keeps a row of exactly thirty days and deletes at most its batches per run", async () => {
		await insertAt("boundary", now - 30 * day);
		for (let row = 0; row < 7; row++) await insertAt(`old-${row}`, now - 30 * day - 1 - row);

		await pinned.runScheduled();
		// Two batches of two: four of the seven older rows go, the boundary row stays.
		expect(await left()).toHaveLength(4);
		expect(await left()).toContain("boundary");

		await pinned.runScheduled();
		await pinned.runScheduled();
		expect(await left()).toEqual(["boundary"]);
	});
});
