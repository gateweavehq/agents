import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	CODE_MCP_BYTE_RULES,
	CODE_MCP_BYTES_PER_PERSON,
	CODE_MCP_CALLS_PER_PERSON,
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

	it("spends the byte budget in the Durable Object to the byte, even in parallel", async () => {
		const limiter = await agents.rateLimiter("code-mcp-bytes:boundary");
		const pinned = Date.UTC(2026, 11, 19);
		const chunk = CODE_MCP_BYTES_PER_PERSON / 64;
		// 80 reads of a 64th each, at once: exactly 64 fit.
		const decisions = await Promise.all(
			Array.from({ length: 80 }, () => limiter.consume(CODE_MCP_BYTE_RULES, pinned, chunk)),
		);
		expect(decisions.filter((each) => each.allowed)).toHaveLength(64);
		expect((await limiter.consume(CODE_MCP_BYTE_RULES, pinned, 1)).allowed).toBe(false);

		const exact = await agents.rateLimiter("code-mcp-bytes:exact");
		expect(
			(await exact.consume(CODE_MCP_BYTE_RULES, pinned, CODE_MCP_BYTES_PER_PERSON - 10)).allowed,
		).toBe(true);
		expect((await exact.consume(CODE_MCP_BYTE_RULES, pinned, 10)).allowed).toBe(true);
		expect((await exact.consume(CODE_MCP_BYTE_RULES, pinned, 1)).allowed).toBe(false);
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
