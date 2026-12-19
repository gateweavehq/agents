import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
});
