/**
 * Trusted check-edit evidence that still has to reach the workspace registry. It waits in the
 * conversation's own SQLite before the first write, so a crash or an eviction cannot turn a failed
 * write into a forgotten one. Sending is idempotent: the registry key and the draft conversion are
 * both scoped to the same exact head. A failure is tried a few times with backoff and then given up,
 * like the telemetry outbox, rather than retried forever.
 */
import type { SandboxRepository } from "@gateweave/agents-model";
import { failureForLogs } from "./models";
import type { Sql } from "./trace";

export interface CheckEvidenceWork {
	repository: SandboxRepository;
	number: number;
	head: string;
	missingWhy: boolean;
}

/** A queued unit and the generation of its row. A requeue of the same exact head is newer. */
export interface QueuedCheckEvidenceWork extends CheckEvidenceWork {
	generation: number;
}

/** How many tries one evidence write gets before it is given up; each waits four times as long. */
export const CHECK_EVIDENCE_ATTEMPTS = 5;
export const FIRST_CHECK_EVIDENCE_RETRY_SECONDS = 30;

interface Row {
	key: string;
	generation: number;
	repository: string;
	number: number;
	head: string;
	missing_why: number;
	attempts: number;
	next_at: number;
}

export function createCheckEvidenceOutbox(sql: Sql): void {
	sql`CREATE TABLE IF NOT EXISTS check_evidence_outbox (
		key TEXT PRIMARY KEY,
		generation INTEGER NOT NULL,
		repository TEXT NOT NULL,
		number INTEGER NOT NULL,
		head TEXT NOT NULL,
		missing_why INTEGER NOT NULL,
		attempts INTEGER NOT NULL DEFAULT 0,
		next_at INTEGER NOT NULL
	)`;
}

const keyOf = (work: CheckEvidenceWork): string =>
	`${work.repository.externalId}:${work.number}:${work.head}`;

/**
 * Puts evidence in line to be written. An exact replay replaces the same pending unit with a
 * newer generation, so a send already under way cannot complete or reschedule it.
 */
export function queueCheckEvidence(
	sql: Sql,
	work: CheckEvidenceWork,
	now = Date.now(),
): QueuedCheckEvidenceWork {
	const key = keyOf(work);
	const [existing] = sql<{ generation: number }>`
		SELECT generation FROM check_evidence_outbox WHERE key = ${key}`;
	const generation = (existing?.generation ?? 0) + 1;
	sql`INSERT OR REPLACE INTO check_evidence_outbox
		(key, generation, repository, number, head, missing_why, attempts, next_at)
		VALUES (
			${key}, ${generation}, ${JSON.stringify(work.repository)}, ${work.number}, ${work.head},
			${work.missingWhy ? 1 : 0}, 0, ${now}
		)`;
	return { ...work, generation };
}

/** The generation is done, whether the first write or a retry finished it. */
export function completeCheckEvidence(sql: Sql, work: QueuedCheckEvidenceWork): void {
	sql`DELETE FROM check_evidence_outbox WHERE key = ${keyOf(work)} AND generation = ${work.generation}`;
}

/** Whether this generation is still the row's newest evidence. */
export function isCheckEvidenceCurrent(sql: Sql, work: QueuedCheckEvidenceWork): boolean {
	const [row] = sql<{ generation: number }>`
		SELECT generation FROM check_evidence_outbox WHERE key = ${keyOf(work)}`;
	return row?.generation === work.generation;
}

/**
 * Runs one unit's external writes after the one before it for the same pull request head. The
 * lock lives in the conversation object; a restart simply leaves the row pending, because a
 * delivery that did not finish never completes it.
 */
export class CheckEvidenceDelivery {
	#sending = new Map<string, Promise<void>>();

	async send(work: CheckEvidenceWork, deliver: () => Promise<void>): Promise<void> {
		const key = keyOf(work);
		const before = this.#sending.get(key) ?? Promise.resolve();
		const sending = before.catch(() => {}).then(deliver);
		this.#sending.set(key, sending);
		try {
			await sending;
		} finally {
			if (this.#sending.get(key) === sending) this.#sending.delete(key);
		}
	}
}

const workOf = (row: Row): QueuedCheckEvidenceWork => ({
	repository: JSON.parse(row.repository) as SandboxRepository,
	number: row.number,
	head: row.head,
	missingWhy: row.missing_why === 1,
	generation: row.generation,
});

/**
 * Writes the evidence that is due, one unit at a time. Returns when the next try is due, in
 * milliseconds from the epoch, or null when nothing waits.
 */
export async function sendDueCheckEvidence(
	sql: Sql,
	enforce: (work: QueuedCheckEvidenceWork) => Promise<void>,
	now = () => Date.now(),
): Promise<number | null> {
	const due = sql<Row>`
		SELECT key, generation, repository, number, head, missing_why, attempts, next_at
		FROM check_evidence_outbox WHERE next_at <= ${now()} ORDER BY next_at`;
	for (const row of due) {
		const work = workOf(row);
		try {
			await enforce(work);
			sql`DELETE FROM check_evidence_outbox WHERE key = ${row.key} AND generation = ${row.generation}`;
		} catch (error) {
			console.error("A pull request's check evidence was not recorded", failureForLogs(error));
			if (row.attempts + 1 >= CHECK_EVIDENCE_ATTEMPTS) {
				sql`DELETE FROM check_evidence_outbox WHERE key = ${row.key} AND generation = ${row.generation}`;
				continue;
			}
			const wait = FIRST_CHECK_EVIDENCE_RETRY_SECONDS * 4 ** row.attempts * 1000;
			sql`UPDATE check_evidence_outbox SET attempts = ${row.attempts + 1}, next_at = ${now() + wait}
				WHERE key = ${row.key} AND generation = ${row.generation}`;
		}
	}
	const [next] = sql<{ at: number | null }>`SELECT min(next_at) AS at FROM check_evidence_outbox`;
	return next?.at ?? null;
}
