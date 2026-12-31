import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { WorkspaceImportCheck } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";
import { exportTables } from "../src";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

describe("a workspace an export may be imported into", () => {
	it("is one that holds nothing, a removed row included", async () => {
		const stub = registry();
		expect(await stub.emptyForImport()).toBe(true);
		await stub.createAgent({
			name: "Reviewer",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
		});
		expect(await stub.emptyForImport()).toBe(false);
	});

	it("has no Track connection under way; an expired one is passed over and kept", async () => {
		const stub = registry();
		const connect = (state: string, expiresAt: number) =>
			runInDurableObject(stub, (_, { storage }) => {
				storage.sql.exec(
					"INSERT INTO track_connections (state, started_by, expires_at, choices, trigger_id, sealed_verifier) VALUES (?, 'ada', ?, '{}', 't', 'x')",
					state,
					expiresAt,
				);
			});
		await connect("expired", Date.now() - 1);
		expect(await stub.emptyForImport()).toBe(true);
		await connect("live", Date.now() + 60_000);
		expect(await stub.emptyForImport()).toBe(false);
		const kept = await runInDurableObject(stub, (_, { storage }) =>
			storage.sql.exec("SELECT state FROM track_connections ORDER BY state").toArray(),
		);
		expect(kept).toEqual([{ state: "expired" }, { state: "live" }]);
	});
});

/** What a column holds as JSON, by table where two tables share its name. */
const JSON_VALUES: Record<string, string> = {
	metadata: "{}",
	checks: "[]",
	"asset_versions.files": '[{"path":"a","blob":"x","size":1}]',
	allowed_targets: "[]",
	tools: "[]",
	runtimes: "[]",
	events: "[]",
	schedule: "{}",
	team_path: "[]",
	"runs.pull_request": "{}",
	check_start: "{}",
	starting_revision: "{}",
	conditions: "[]",
	header_names: "[]",
};
const WORDS: Record<string, string> = {
	"repositories.provider": "github",
	"team_members.kind": "agent",
	"memories.author_kind": "person",
};

/** One row in every table an export writes, every reference to `x`. */
function seed(storage: DurableObjectStorage, nullable: "empty" | "filled") {
	const { sql } = storage;
	storage.transactionSync(() => {
		sql.exec("PRAGMA defer_foreign_keys = ON");
		for (const name of exportTables()) {
			const columns = sql
				.exec<{ name: string; type: string; notnull: number; pk: number }>(
					`SELECT name, type, "notnull", pk FROM pragma_table_info('${name}')`,
				)
				.toArray();
			const values = columns.map((column) => {
				const full = `${name}.${column.name}`;
				const number = column.type.toLowerCase() === "integer";
				// A conversation of the person asking, and nothing removed.
				if (column.name === "root_id" || column.name === "removed_at") return null;
				if (column.name === "started_by") return "ada";
				// Only the runs of the person's own conversations are written.
				if (full === "runs.conversation_id") return "x";
				if (column.notnull === 0 && column.pk === 0 && nullable === "empty") return null;
				const json = JSON_VALUES[full] ?? JSON_VALUES[column.name];
				if (json && !number) return json;
				if (number) return 1;
				return WORDS[full] ?? "x";
			});
			sql.exec(
				`INSERT OR REPLACE INTO "${name}" (${columns.map((c) => `"${c.name}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
				...values,
			);
		}
	});
}

describe("the import check against what the registry exports", () => {
	it.each(["empty", "filled"] as const)(
		"reads a record of every table, nullable columns %s",
		async (nullable) => {
			const stub = registry();
			await runInDurableObject(stub, (_, state) => seed(state.storage, nullable));
			const check = new WorkspaceImportCheck();
			check.line(
				JSON.stringify({
					type: "header",
					format: "gateweave-agents-workspace-export",
					version: 1,
					minImporterVersion: 1,
					requiredFeatures: [],
					scope: "configuration",
					exportedAt: "2026-12-31T00:00:00.000Z",
					workspace: { id: "w", slug: "lab", name: "Lab", jurisdiction: null },
				}),
			);
			const start = await stub.exportStart("configuration", Date.now());
			const types = new Set<string>();
			for (const table of exportTables()) {
				const page = await stub.exportPage({
					scope: "configuration",
					table,
					after: 0,
					start,
					userId: "ada",
				});
				expect(page.lines, table).not.toHaveLength(0);
				for (const line of page.lines) {
					check.line(line);
					types.add(JSON.parse(line).type);
				}
			}
			expect(types.size).toBe(exportTables().length);
		},
	);
});
