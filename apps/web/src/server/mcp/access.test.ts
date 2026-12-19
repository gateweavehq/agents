import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Database, schema } from "../db";

const deps = vi.hoisted(() => ({
	database: null as Database | null,
	getRun: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("../jurisdiction", () => ({ deploymentJurisdiction: () => null }));
vi.mock("../auth", () => ({
	get db() {
		return deps.database;
	},
	externalMcpResource: "https://agents.example.com/mcp/external",
	getAuth: () => null,
	mcpResource: "https://agents.example.com/mcp",
}));
vi.mock("../auth/config", () => ({ MCP_RUN_SCOPE: "agents:run", MCP_SCOPE: "agents" }));
vi.mock("../demo/mode", () => ({ demoEnabled: () => false }));
vi.mock("./code-access", () => ({ codeAccessFor: () => null }));
vi.mock("../registry", () => ({
	conversationFor: () => ({ runAnswer: async () => null }),
	registryFor: () => ({ getRun: deps.getRun }),
}));

import { accessFor } from "./index";

let mf: Miniflare;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "mcp-access-test" },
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
	deps.database = createDb(d1 as unknown as D1Database);
});

afterAll(async () => {
	await mf?.dispose();
});

describe("accessFor", () => {
	it("does not follow a reused slug away from the pinned workspace of a run read", async () => {
		const db = deps.database;
		if (!db) throw new Error("database is not ready");
		const now = new Date();
		await db
			.insert(schema.user)
			.values({ id: "u-owner", name: "Owner", email: "owner@example.com" });
		for (const [id, slug] of [
			["w-pinned", "new-slug"],
			["w-other", "reused-slug"],
		] as const) {
			await db.insert(schema.organization).values({ id, name: id, slug, createdAt: now });
			await db.insert(schema.member).values({
				id: `member-${id}`,
				organizationId: id,
				userId: "u-owner",
				role: "owner",
				createdAt: now,
			});
		}
		deps.getRun.mockResolvedValue({
			id: "run-1",
			status: "finished",
			error: null,
			agentName: "agent",
			steps: 1,
			inputTokens: 0,
			outputTokens: 0,
			cost: 0,
			startedAt: 1,
			endedAt: 2,
			startedBy: "u-owner",
			conversationId: null,
		});

		const access = accessFor("u-owner", "test");
		await expect(
			access.runOf({ workspace: "reused-slug", workspaceId: "w-pinned", runId: "run-1" }),
		).resolves.toEqual({ status: "refused", message: "There is no such workspace" });
		expect(deps.getRun).not.toHaveBeenCalled();

		await expect(
			access.runOf({ workspace: "new-slug", workspaceId: "w-pinned", runId: "run-1" }),
		).resolves.toMatchObject({ status: "ok", run: { link: "/new-slug/runs/run-1" } });
	});
});
