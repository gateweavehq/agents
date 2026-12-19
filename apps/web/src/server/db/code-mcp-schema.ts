import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * One read of a repository's code over MCP (AGT-324). It says who read which repository, with
 * which tool, at which commits and how much: never a file's path, a line of content, a token or
 * GitHub's error text, so it is evidence of reading and nothing that was read.
 */
export const codeMcpAudit = sqliteTable(
	"code_mcp_audit",
	{
		id: text("id").primaryKey(),
		/** The person the OAuth grant acts as. */
		userId: text("user_id").notNull(),
		clientId: text("client_id").notNull(),
		/** The exact approval the token came from, where it names one. */
		consentId: text("consent_id"),
		workspaceId: text("workspace_id"),
		/** The registry's id for the repository, once the call named one the caller may read. */
		repositoryId: text("repository_id"),
		tool: text("tool").notNull(),
		pullRequest: integer("pull_request"),
		headSha: text("head_sha"),
		baseSha: text("base_sha"),
		/** How many bytes of code or diff the answer held. */
		bytes: integer("bytes").notNull().default(0),
		outcome: text("outcome").notNull(),
		/** For a refusal, which: `limit`, `access`, `input` or `unavailable` (limits not countable). GitHub's own words are never kept. */
		refusal: text("refusal"),
		/** For an error, GitHub's HTTP status where there was one. */
		status: integer("status"),
		createdAt: integer("created_at").notNull(),
		finishedAt: integer("finished_at"),
	},
	(table) => [
		check("codeMcpAudit_outcome", sql`${table.outcome} IN ('success', 'error', 'refused')`),
		index("codeMcpAudit_workspace_created_idx").on(table.workspaceId, table.createdAt),
		index("codeMcpAudit_user_created_idx").on(table.userId, table.createdAt),
		index("codeMcpAudit_created_idx").on(table.createdAt),
	],
);
