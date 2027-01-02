/**
 * The registry's part of importing a workspace export (docs/workspace-export.md). An import goes
 * only into a workspace that holds nothing: none of what an export writes, removed rows included,
 * and no secret or history that would be mixed with what comes in.
 */
import { EXPORT_TABLES } from "./export-columns";

/** Tables an export writes nothing from, whose rows still make a workspace one in use. */
const IN_USE = [
	"provider_keys",
	"env_secrets",
	"tool_calls",
	"evaluation_drafts",
	"trigger_deliveries",
	"pull_request_reviews",
	"outside_tasks",
	"wiki_pages",
	"flows",
];

/**
 * A Track connection under way counts too, until it expires. An expired one stays stored until
 * the next begins; it is passed over and not deleted, since this only reads.
 */
export function emptyForImport(sql: SqlStorage, now: number): boolean {
	const connecting = sql
		.exec("SELECT 1 FROM track_connections WHERE expires_at > ? LIMIT 1", now)
		.toArray();
	if (connecting.length > 0) return false;
	return [...Object.keys(EXPORT_TABLES), ...IN_USE].every(
		(table) => sql.exec(`SELECT 1 FROM "${table}" LIMIT 1`).toArray().length === 0,
	);
}
