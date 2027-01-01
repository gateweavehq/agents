import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * How the last run of each unattended job went, which `/health/jobs` answers from. Names and times
 * only.
 */
export const jobRun = sqliteTable("job_run", {
	name: text("name").primaryKey(),
	ranAt: integer("ran_at").notNull(),
	ok: integer("ok", { mode: "boolean" }).notNull(),
});

/**
 * A step of one workspace's alarm that failed twice in a row and has not worked since. The ids are
 * for taking the note away again: `/health/jobs` answers with none of them.
 */
export const alarmNote = sqliteTable(
	"alarm_note",
	{
		workspaceId: text("workspace_id").notNull(),
		step: text("step").notNull(),
		failedAt: integer("failed_at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.step] })],
);
