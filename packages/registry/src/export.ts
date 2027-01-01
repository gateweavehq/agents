/**
 * The registry's part of a workspace export: one table at a time, a bounded page at a time, as
 * finished lines of the file. The app writes the header, the people, the audit log, the
 * conversations' own content and the manifest around them.
 */
import type { WorkspaceExportScope } from "@gateweave/agents-model";
import { EXPORT_TABLES, type ExportTable, OWN_CONVERSATIONS } from "./export-columns";

/** A page stops at this many characters, or at this many rows. */
export const EXPORT_PAGE_CHARS = 1_000_000;
const PAGE_ROWS = 500;

/** Columns stored as JSON text, written as what they hold. */
const JSON_COLUMNS = new Set([
	"metadata",
	"checks",
	"files",
	"allowed_targets",
	"tools",
	"runtimes",
	"events",
	"schedule",
	"team_path",
	"pull_request",
	"check_start",
	"starting_revision",
	"conditions",
	"header_names",
]);
const BOOLEAN_COLUMNS = new Set([
	"private",
	"sandbox",
	"memory",
	"any_target",
	"outside_tasks",
	"active",
	"per_issue",
	"cost_reported",
	"trusted",
	"ok",
	"auto_accept",
]);

/** Where each table ended when the export began, so rows added later never dangle. */
export type ExportMarks = Record<string, number>;

export interface ExportStart {
	at: number;
	marks: ExportMarks;
}

export interface ExportPage {
	lines: string[];
	/** The section's records, for the manifest. */
	section: string;
	/** What to pass as `after` for the next page; null when the table is done. */
	next: number | null;
}

export function exportTables(): string[] {
	return Object.keys(EXPORT_TABLES);
}

/** Every table's last row, read at one moment. */
export function startExport(
	sql: SqlStorage,
	scope: WorkspaceExportScope,
	now: number,
): ExportStart {
	assertScope(scope);
	const marks: ExportMarks = {};
	for (const name of exportTables()) {
		const row = sql.exec<{ last: number | null }>(`SELECT max(rowid) AS last FROM "${name}"`).one();
		marks[name] = row.last ?? 0;
	}
	return { at: now, marks };
}

export interface ExportPageRequest {
	scope: WorkspaceExportScope;
	table: string;
	after: number;
	start: ExportStart;
	/** The person asking, whose conversations and runs alone are written. */
	userId: string;
}

export function exportPage(sql: SqlStorage, request: ExportPageRequest): ExportPage {
	const { table: name, after, start, userId } = request;
	assertScope(request.scope);
	const spec = Object.hasOwn(EXPORT_TABLES, name) ? EXPORT_TABLES[name] : undefined;
	if (!spec) throw new Error(`An export writes nothing from "${name}"`);
	const columns = spec.columns.map((column) => `"${column}"`).join(", ");
	// The filter comes first, so its ?1 and ?2 keep their numbers.
	const filter = spec.where ? `(${spec.where})` : "1";
	const cursor = sql.exec<Record<string, SqlStorageValue>>(
		// ?1 and ?2 are named even where a filter has neither, so the numbers stay.
		`SELECT rowid AS export_row, ${columns} FROM "${name}"
		WHERE ${filter} AND rowid > ?3 AND rowid <= ?4 AND ?1 IS NOT NULL AND ?2 IS NOT NULL
		ORDER BY rowid LIMIT ${PAGE_ROWS}`,
		start.at,
		userId,
		after,
		start.marks[name] ?? 0,
	);
	const own = name === "memories" ? ownIds(sql, start.at, userId) : null;
	const lines: string[] = [];
	let chars = 0;
	let last = after;
	let read = 0;
	for (const row of cursor) {
		read++;
		last = row.export_row as number;
		const data = record(spec, row);
		if (own) {
			if (!own.conversations.has(data.conversationId as string)) data.conversationId = null;
			if (!own.runs.has(data.runId as string)) data.runId = null;
		}
		const line = JSON.stringify({ type: spec.type, section: spec.section, data });
		lines.push(line);
		chars += line.length;
		if (chars >= EXPORT_PAGE_CHARS) break;
	}
	const more = chars >= EXPORT_PAGE_CHARS || read === PAGE_ROWS;
	return { lines, section: spec.section, next: more ? last : null };
}

function assertScope(scope: WorkspaceExportScope) {
	if (scope !== "configuration") throw new Error("Only a configuration export is made");
}

function ownIds(sql: SqlStorage, at: number, userId: string) {
	const ids = (query: string) =>
		new Set(
			sql
				.exec<{ id: string }>(`${query} AND ?1 IS NOT NULL`, at, userId)
				.toArray()
				.map((row) => row.id),
		);
	return {
		conversations: ids(OWN_CONVERSATIONS),
		runs: ids(`SELECT id FROM runs WHERE conversation_id IN (${OWN_CONVERSATIONS})`),
	};
}

function record(spec: ExportTable, row: Record<string, SqlStorageValue>) {
	const data: Record<string, unknown> = {};
	for (const column of spec.columns) {
		data[camel(column)] = column === "active" ? false : value(column, row[column] ?? null);
	}
	return data;
}

function value(column: string, stored: SqlStorageValue): unknown {
	if (stored === null) return null;
	if (JSON_COLUMNS.has(column)) return JSON.parse(stored as string);
	if (BOOLEAN_COLUMNS.has(column)) return stored === 1;
	// An address may carry a credential in its user part or query, which is not taken along.
	if (column === "endpoint" || column === "base_url") return bareAddress(stored as string);
	return stored;
}

function bareAddress(address: string): string | null {
	try {
		const url = new URL(address);
		return `${url.origin}${url.pathname}`;
	} catch {
		return null;
	}
}

function camel(column: string) {
	return column.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}
