/**
 * What the registry has to hear about a run: the pull request it made and how it ended. Each waits
 * in the conversation's own SQLite from before its first write, so a failed call or an eviction
 * does not turn a run that worked into one that never reported back. Both writes are safe to
 * repeat: the registry takes neither once the run has ended. A run's pull request goes first,
 * since the run's end is what queues the review of it.
 */
import type { RegistryDO } from "@gateweave/agents-registry";
import { failureForLogs } from "./models";
import type { Sql } from "./trace";

export type RunReport =
	| { kind: "pull-request"; payload: Parameters<RegistryDO["recordRunPullRequest"]>[1] }
	| { kind: "finish"; payload: Parameters<RegistryDO["finishRun"]>[1] };

/** Tries before a report is given up: half a minute apart at first, an hour at most, about a day. */
export const RUN_REPORT_ATTEMPTS = 30;
export const FIRST_RUN_REPORT_RETRY_SECONDS = 30;
const LONGEST_RETRY_SECONDS = 60 * 60;
/** Runs one wake reports before yielding. */
const RUNS_PER_WAKE = 8;

interface Row {
	run_id: string;
	kind: RunReport["kind"];
	id: string;
	payload: string;
	attempts: number;
	next_at: number;
}

export function createRunReportOutbox(sql: Sql): void {
	sql`CREATE TABLE IF NOT EXISTS run_report_outbox (
		run_id TEXT NOT NULL,
		kind TEXT NOT NULL,
		id TEXT NOT NULL,
		payload TEXT NOT NULL,
		attempts INTEGER NOT NULL DEFAULT 0,
		next_at INTEGER NOT NULL,
		PRIMARY KEY (run_id, kind)
	)`;
}

/** Puts a report in line. A later one of the same kind replaces the one still waiting. */
export function queueRunReport(
	sql: Sql,
	runId: string,
	{ kind, payload }: RunReport,
	now = Date.now(),
): void {
	sql`INSERT OR REPLACE INTO run_report_outbox (run_id, kind, id, payload, attempts, next_at)
		VALUES (${runId}, ${kind}, ${crypto.randomUUID()}, ${JSON.stringify(payload)}, 0, ${now})`;
}

/**
 * Sends the reports of `runId` at once, or of the runs that are due. One that fails holds back the
 * rest of its run only. Answers when to wake for what still waits, or null when nothing does.
 */
export async function sendRunReports(
	sql: Sql,
	deliver: (runId: string, report: RunReport) => Promise<unknown>,
	runId?: string,
	now = Date.now(),
): Promise<number | null> {
	const runs =
		runId === undefined
			? sql<{ run_id: string }>`
				SELECT DISTINCT run_id FROM run_report_outbox WHERE next_at <= ${now}
				LIMIT ${RUNS_PER_WAKE}`.map((row) => row.run_id)
			: [runId];
	for (const run of runs) {
		// "pull-request" sorts after "finish".
		const rows = sql<Row & Record<string, string | number>>`
			SELECT * FROM run_report_outbox WHERE run_id = ${run} ORDER BY kind DESC`;
		for (const row of rows) {
			try {
				// Written by `queueRunReport` only.
				await deliver(run, { kind: row.kind, payload: JSON.parse(row.payload) } as RunReport);
				sql`DELETE FROM run_report_outbox WHERE id = ${row.id}`;
			} catch (error) {
				const attempts = row.attempts + 1;
				const gaveUp = attempts >= RUN_REPORT_ATTEMPTS;
				console.error(
					row.kind === "finish"
						? "A run's end was not recorded"
						: "A run's pull request was not recorded",
					{ runId: run, attempts, gaveUp, ...failureForLogs(error) },
				);
				if (gaveUp) {
					sql`DELETE FROM run_report_outbox WHERE id = ${row.id}`;
					continue;
				}
				const delay = Math.min(
					FIRST_RUN_REPORT_RETRY_SECONDS * 2 ** (attempts - 1),
					LONGEST_RETRY_SECONDS,
				);
				// A whole second, as the alarm's queue keeps seconds and must not wake early.
				const next = Math.ceil(now / 1000 + delay) * 1000;
				sql`UPDATE run_report_outbox SET attempts = ${attempts} WHERE id = ${row.id}`;
				// What is behind it waits as long, with its own tries still to come.
				sql`UPDATE run_report_outbox SET next_at = ${next} WHERE run_id = ${run}`;
				break;
			}
		}
	}
	const [left] = sql<{ at: number | null }>`SELECT min(next_at) AS at FROM run_report_outbox`;
	return left?.at ?? null;
}
