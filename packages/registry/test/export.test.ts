import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { exportTables, type RegistryDO } from "../src";
import { EXPORT_PAGE_CHARS } from "../src/export";
import { EXPORT_TABLES, LEFT_OUT_TABLES } from "../src/export-columns";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

function tableColumns(sql: SqlStorage): Map<string, string[]> {
	const names = sql
		.exec<{ name: string }>(
			`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
			AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'memory\\_search%' ESCAPE '\\'`,
		)
		.toArray();
	return new Map(
		names.map(({ name }) => [
			name,
			sql
				.exec<{ name: string }>(`SELECT name FROM pragma_table_info('${name}')`)
				.toArray()
				.map((column) => column.name),
		]),
	);
}

/**
 * One row in every table, every reference to `x`, and every column an export must not write
 * holding a marker that says where it is from.
 */
function seedEveryTable(storage: DurableObjectStorage) {
	const { sql } = storage;
	storage.transactionSync(() => {
		sql.exec("PRAGMA defer_foreign_keys = ON");
		for (const [name, columns] of tableColumns(sql)) {
			const spec = EXPORT_TABLES[name];
			const values = columns.map((column) => {
				if (column === "root_id" || column === "removed_at") return null;
				if (column === "seq" || column.endsWith("version")) return 1;
				if (column === "id" && (name === "mcp_tool_policy" || name === "telemetry")) return 1;
				if (column === "id" || column.endsWith("_id")) return "x";
				if (column === "member_id" || column === "trigger_id") return "x";
				if (column === "started_by") return "ada";
				const written = spec?.columns.includes(column);
				if (!written) return `"SECRET:${name}.${column}"`;
				if (column === "files") return '[{"path":"a","blob":"x","size":1}]';
				if (column === "endpoint" || column === "base_url") {
					return "https://user:SECRET@example.test/v1?key=SECRET:query";
				}
				if (column === "kind" && name === "team_members") return "agent";
				return "1";
			});
			sql.exec(
				`INSERT OR REPLACE INTO "${name}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
				...values,
			);
		}
	});
}

async function everything(stub: DurableObjectStub<RegistryDO>, userId: string) {
	const start = await stub.exportStart("configuration", Date.now());
	const lines: string[] = [];
	const pages: number[] = [];
	for (const table of exportTables()) {
		let after: number | null = 0;
		while (after !== null) {
			const page = await stub.exportPage({ scope: "configuration", table, after, start, userId });
			lines.push(...page.lines);
			pages.push(page.lines.reduce((sum, line) => sum + line.length, 0));
			after = page.next;
		}
	}
	const records = lines.map(
		(line) => JSON.parse(line) as { type: string; data: Record<string, unknown> },
	);
	return { text: lines.join("\n"), records, pages };
}

describe("the workspace export's columns", () => {
	it("names every column of every table as written or left out", async () => {
		await runInDurableObject(registry(), (_, state) => {
			const tables = tableColumns(state.storage.sql);
			for (const [name, columns] of tables) {
				const spec = EXPORT_TABLES[name];
				if (!spec) {
					expect(LEFT_OUT_TABLES, `table ${name} is not decided`).toHaveProperty(name);
					continue;
				}
				expect([...spec.columns, ...spec.omitted].sort(), `columns of ${name}`).toEqual(
					[...columns].sort(),
				);
			}
			for (const name of [...Object.keys(EXPORT_TABLES), ...Object.keys(LEFT_OUT_TABLES)]) {
				expect([...tables.keys()]).toContain(name);
			}
		});
	});

	it("writes nothing from a column or table that holds a managed secret", async () => {
		const stub = registry();
		await runInDurableObject(stub, (_, state) => seedEveryTable(state.storage));
		const { text, records } = await everything(stub, "ada");
		expect(text).not.toContain("SECRET");
		// The rows were there to leak: the tables beside the secrets were written.
		const types = new Set(records.map((record) => record.type));
		for (const type of ["trigger", "gitlab_connection", "track_source", "telemetry", "asset"]) {
			expect(types).toContain(type);
		}
		expect(records.find((r) => r.type === "trigger")?.data.active).toBe(false);
		expect(records.find((r) => r.type === "telemetry")?.data.endpoint).toBe(
			"https://example.test/v1",
		);
		for (const sealed of ["sealed", "secretStart", "sealedToken", "tokenHint", "sealedKey"]) {
			expect(text).not.toContain(`"${sealed}`);
		}
	});

	it("makes no full export", async () => {
		await runInDurableObject(registry(), (instance) => {
			expect(() => instance.exportStart("full", Date.now())).toThrow("configuration");
		});
	});
});

describe("what a member's export holds", () => {
	async function twoMembers() {
		const stub = registry();
		const agent = await stub.createAgent({
			name: "Reviewer",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
		});
		await stub.saveProviderKey({ provider: "anthropic", key: "sk-ant-api03-abcdefgh" }, "Ada");
		const talk = async (member: string, text: string) => {
			const conversation = (await stub.startConversation(agent.id, member))?.id ?? "";
			const begun = await stub.beginTurn(conversation, text);
			if ("status" in begun) throw new Error(begun.message);
			return { conversation, runId: begun.runId };
		};
		return {
			stub,
			ada: await talk("user-ada", "Ada asks about the release"),
			bob: await talk("user-bob", "Bob's private question"),
		};
	}

	it("has the conversations the person can open, and no other's text, title or id", async () => {
		const { stub, ada, bob } = await twoMembers();
		// A note Bob's run wrote is the workspace's, but does not say which conversation it was.
		await runInDurableObject(stub, (_, state) => {
			state.storage.sql.exec(
				`INSERT INTO memories (id, text, kind, scope, author_kind, author_id, run_id, conversation_id, trusted, created_at, updated_at)
				VALUES ('note', 'The release is on Friday', 'fact', 'workspace', 'agent', 'a', ?, ?, 1, 1, 1)`,
				bob.runId,
				bob.conversation,
			);
		});
		const { text, records } = await everything(stub, "user-ada");
		const listed = (await stub.listConversations("user-ada")).map((c) => c.id);
		expect(records.filter((r) => r.type === "conversation").map((r) => r.data.id)).toEqual(listed);
		expect(listed).toEqual([ada.conversation]);
		expect(records.filter((r) => r.type === "run").map((r) => r.data.id)).toEqual([ada.runId]);
		expect(records.find((r) => r.type === "memory")?.data).toMatchObject({
			text: "The release is on Friday",
			runId: null,
			conversationId: null,
		});
		expect(text).not.toContain(bob.conversation);
		expect(text).not.toContain("Bob's private question");
	});

	it("leaves out what was added after it began", async () => {
		const stub = registry();
		await stub.createProject({ name: "Before", description: null });
		const start = await stub.exportStart("configuration", Date.now());
		await stub.createProject({ name: "After", description: null });
		const page = await stub.exportPage({
			scope: "configuration",
			table: "projects",
			after: 0,
			start,
			userId: "user-ada",
		});
		expect(page.lines.join()).toContain("Before");
		expect(page.lines.join()).not.toContain("After");
	});

	it("reads thousands of long rows a bounded page at a time", async () => {
		const stub = registry();
		await runInDurableObject(stub, (_, state) => {
			state.storage.sql.exec(
				`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
				INSERT INTO memories (id, text, kind, scope, author_kind, author_id, trusted, created_at, updated_at)
				SELECT 'note-' || i, printf('%.*c', 8000, 'x'), 'fact', 'workspace', 'person', 'u', 1, i, i FROM n`,
			);
		});
		const { records, pages, text } = await everything(stub, "user-ada");
		expect(records).toHaveLength(5000);
		expect(new Set(records.map((record) => record.data.id)).size).toBe(5000);
		expect(Math.max(...pages)).toBeLessThan(EXPORT_PAGE_CHARS + 10_000);
		console.log(
			`export: ${records.length} rows, ${text.length} characters, ${pages.filter(Boolean).length} pages, largest ${Math.max(...pages)}`,
		);
	});
});
