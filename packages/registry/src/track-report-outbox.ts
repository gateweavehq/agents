import { and, asc, eq, isNotNull, isNull, like, lt, lte, min, or, sql } from "drizzle-orm";
import { trackReportOutbox as outbox } from "./db/schema";
import type { Db } from "./state";
import { reportDestination, type TrackReport } from "./track-reports";

const REPORT_LIFETIME = 24 * 60 * 60_000;
const ATTEMPT_LEASE = 30_000;
const RETRY_DELAY = 15_000;
const MAX_RETRY_DELAY = 15 * 60_000;
/** How long a report that was never delivered is still shown. */
const FAILED_KEPT = 30 * 24 * 60 * 60_000;

export type PendingTrackReport = typeof outbox.$inferSelect;

/** Persist the snapshot with the run change and reserve its first send for the caller. */
export function queueTrackReport(db: Db, report: TrackReport, now: number) {
	if (!reportDestination(db, report.target)) return undefined;
	return db
		.insert(outbox)
		.values({
			id: `${report.key}:${report.sentAt}`,
			destinationId: report.target.destinationId,
			report,
			attempts: 1,
			nextAttemptAt: now + ATTEMPT_LEASE,
			expiresAt: now + REPORT_LIFETIME,
		})
		.onConflictDoNothing()
		.returning()
		.get();
}

/** The next send, or when the oldest report that was never delivered has been kept long enough. */
export function nextTrackReportAt(db: Db): number | null {
	const send = db
		.select({ at: min(outbox.nextAttemptAt) })
		.from(outbox)
		.where(isNull(outbox.failedAt))
		.get()?.at;
	const failed = db
		.select({ at: min(outbox.failedAt) })
		.from(outbox)
		.get()?.at;
	// One past the age, since the clean-up takes only what is older.
	const times = [send, failed == null ? null : failed + FAILED_KEPT + 1].filter((at) => at != null);
	return times.length > 0 ? Math.min(...times) : null;
}

/** Reserve the next sends before starting I/O, including sends whose previous lease expired. */
export function takeDueTrackReports(db: Db, now: number, limit: number): PendingTrackReport[] {
	db.update(outbox)
		.set({ failedAt: now })
		.where(and(isNull(outbox.failedAt), lte(outbox.nextAttemptAt, now), lte(outbox.expiresAt, now)))
		.run();
	db.delete(outbox)
		.where(lt(outbox.failedAt, now - FAILED_KEPT))
		.run();
	const due = db
		.select()
		.from(outbox)
		.where(and(isNull(outbox.failedAt), lte(outbox.nextAttemptAt, now)))
		.orderBy(asc(outbox.nextAttemptAt))
		.limit(limit)
		.all();
	return due.map((entry) => {
		const attempt = {
			attempts: entry.attempts + 1,
			nextAttemptAt: Math.min(now + ATTEMPT_LEASE, entry.expiresAt),
		};
		db.update(outbox).set(attempt).where(eq(outbox.id, entry.id)).run();
		return { ...entry, ...attempt };
	});
}

/**
 * A late answer must not settle a newer send of the same snapshot. One that was delivered goes, with
 * what had failed for the same run unless that is newer; one that never will be stays, as failed.
 */
export function settleTrackReport(
	db: Db,
	entry: PendingTrackReport,
	answer: number | "undelivered" | null,
	now: number,
): void {
	const current = and(eq(outbox.id, entry.id), eq(outbox.attempts, entry.attempts));
	if (answer === null) {
		db.delete(outbox)
			.where(
				or(
					current,
					and(
						isNotNull(outbox.failedAt),
						ofRun(entry.report.key),
						lte(sql`json_extract(${outbox.report}, '$.sentAt')`, entry.report.sentAt),
					),
				),
			)
			.run();
		return;
	}
	if (answer === "undelivered" || entry.expiresAt <= now) {
		db.update(outbox).set({ failedAt: now }).where(current).run();
		return;
	}
	const backoff = Math.min(RETRY_DELAY * 2 ** (entry.attempts - 1), MAX_RETRY_DELAY);
	const nextAttemptAt = Math.min(entry.expiresAt, now + Math.max(backoff, answer));
	db.update(outbox).set({ nextAttemptAt }).where(current).run();
}

/** A report's id is its run's key, or its refusal's, then when it was made. */
const ofRun = (key: string) => like(outbox.id, `${key}:%`);

/** Which of these runs or refusals have a report that Track never got. */
export function undeliveredTrackReports(db: Db, keys: string[]): Set<string> {
	const wanted = new Set(keys);
	if (wanted.size === 0) return new Set();
	const failed = db
		.select({ id: outbox.id })
		.from(outbox)
		.where(
			and(
				isNotNull(outbox.failedAt),
				// A few keys are asked for by name; more than a statement holds are filtered here.
				wanted.size <= 50 ? or(...[...wanted].map(ofRun)) : undefined,
			),
		)
		.all();
	return new Set(
		failed.map(({ id }) => id.slice(0, id.lastIndexOf(":"))).filter((key) => wanted.has(key)),
	);
}

/** Track sends Retry-After in seconds on 429 or while a workspace move holds its source. */
export function retryTrackReport(response: Response): number | null {
	const status = response.status;
	if (status !== 408 && status !== 429 && status < 500) return null;
	const retryAfter = response.headers.get("retry-after");
	return retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : 0;
}
