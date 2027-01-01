import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * How the last run of each unattended job went, which `/health/jobs` answers from. Names and times
 * only.
 */
export const jobRun = sqliteTable("job_run", {
	name: text("name").primaryKey(),
	ranAt: integer("ran_at").notNull(),
	ok: integer("ok", { mode: "boolean" }).notNull(),
});
