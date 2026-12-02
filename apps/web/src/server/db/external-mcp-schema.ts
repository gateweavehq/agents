import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * One attempted read through the external MCP façade. The input is hashed rather than kept, and
 * no result is kept: the row correlates actor, approval, client, workspace, tool and outcome.
 */
export const externalMcpAudit = sqliteTable(
	"external_mcp_audit",
	{
		id: text("id").primaryKey(),
		userId: text("user_id").notNull(),
		clientId: text("client_id").notNull(),
		consentId: text("consent_id").notNull(),
		workspaceSlug: text("workspace_slug"),
		workspaceId: text("workspace_id"),
		tool: text("tool").notNull(),
		inputHash: text("input_hash").notNull(),
		outcome: text("outcome").notNull(),
		createdAt: integer("created_at").notNull(),
		finishedAt: integer("finished_at"),
	},
	(table) => [
		check(
			"externalMcpAudit_outcome",
			sql`${table.outcome} IN ('started', 'success', 'error', 'refused')`,
		),
		index("externalMcpAudit_client_created_idx").on(table.clientId, table.createdAt),
		index("externalMcpAudit_user_created_idx").on(table.userId, table.createdAt),
		index("externalMcpAudit_workspace_created_idx").on(table.workspaceSlug, table.createdAt),
	],
);
