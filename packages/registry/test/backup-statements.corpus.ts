/**
 * What a backup might send to be read. What zod kept of each, or every problem it found, was
 * recorded on the parent of the commit that moved this reader to Valibot (AGT-391) in
 * backup-statements.cases.json, in this order. The first problem's words land in a backup's
 * catalog.
 */
const SELECT = "SELECT * FROM agents";

export const BACKUP_STATEMENTS: readonly unknown[] = [
	[SELECT],
	[
		"  select 1",
		"\nSELECT\t1",
		"PRAGMA table_list",
		"pragma TABLE_INFO(agents)",
		"PRAGMA table_xinfo(agents)",
	],
	[
		"PRAGMA table_names",
		"PRAGMA journal_mode",
		"SELECTED",
		"WITH x AS (SELECT 1) SELECT * FROM x",
		"DELETE FROM agents",
	],
	["SELECT 1; SELECT 2"],
	["DELETE FROM agents;"],
	["SELECT 1;"],
	[`SELECT '${"x".repeat(99_980)}'`],
	[`SELECT '${"x".repeat(100_000)}'`],
	[`DROP TABLE x; ${"x".repeat(100_000)}`],
	[SELECT, 5, null],
	[SELECT, ""],
	[],
	Array(1000).fill("SELECT 1"),
	Array(1001).fill("SELECT 1"),
	Array(1001).fill("DROP;"),
	SELECT,
	{ 0: SELECT },
	null,
	undefined,
	5,
];
