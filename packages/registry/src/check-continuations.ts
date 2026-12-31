/**
 * Failed check suites on agents' pull requests (AGT-221), the inert part: an admin's opt-in, a
 * receipt for each signed suite on a head an agent left, and the fresh read that judges it. No
 * turn is started from any of it: a receipt that passes every test ends as `not_enabled`.
 *
 * These functions read and write the database only; `registry-check-continuations.ts` talks to
 * GitHub, outside any write.
 */
import type { CheckRunNow, PullRequestNow } from "@gateweave/agents-github";
import { and, asc, desc, eq, lte, min, sql } from "drizzle-orm";
import { checkContinuationOptIns, checkReceipts, runs } from "./db/schema";
import type { Db } from "./state";

export type CheckReceiptReason =
	/** Every test passed; starting a turn is not built yet. */
	| "not_enabled"
	| "coalesced"
	| "opt_in_changed"
	| "connection_changed"
	| "ownership"
	| "waiting_for_owner"
	| "pull_request"
	| "head_moved"
	| "check_suite"
	| "no_failing_designated_check"
	| "permission"
	| "github_unconfigured"
	| "github_unreachable";

/** The conclusions that count as a failed check; every other one is left alone. */
export const FAILED_CONCLUSIONS: ReadonlySet<string> = new Set([
	"failure",
	"timed_out",
	"action_required",
]);

export type CheckOptIn = typeof checkContinuationOptIns.$inferSelect;
export type CheckReceipt = typeof checkReceipts.$inferSelect;

export interface OwnedPullRequest {
	number: number;
	branch: string;
	/** True only when the newest record of this head was reviewed and found no edit. */
	oracleClean: boolean;
}

/**
 * The agents' pull requests that had this head, from what their runs recorded: the run's record
 * names the repository only when GitHub's own answer did, so forks never appear. One that two
 * conversations or branches claim is left out, as nobody's.
 */
export function ownedPullRequests(db: Db, externalId: string, head: string): OwnedPullRequest[] {
	const rows = db
		.select({ conversationId: runs.conversationId, pullRequest: runs.pullRequest })
		.from(runs)
		.where(
			and(
				sql`json_extract(${runs.pullRequest}, '$.repositoryExternalId') = ${externalId}`,
				sql`json_extract(${runs.pullRequest}, '$.head') = ${head}`,
			),
		)
		.orderBy(desc(runs.startedAt), desc(runs.id))
		.all();
	const numbers = new Set(rows.flatMap((row) => row.pullRequest?.number ?? []));
	return [...numbers].flatMap((number) => {
		const of = rows.filter((row) => row.pullRequest?.number === number);
		const complete = of.filter((row) => row.conversationId && row.pullRequest?.branch);
		const conversations = new Set(complete.map((row) => row.conversationId));
		const branches = new Set(complete.map((row) => row.pullRequest?.branch));
		const [branch] = branches;
		if (conversations.size !== 1 || branches.size !== 1 || !branch) return [];
		// One review that found edits, or could not tell, holds for the head whatever came later.
		const oracles = of.map((row) => row.pullRequest?.oracle);
		const oracleClean =
			oracles[0] === "clean" && !oracles.some((o) => o === "edits" || o === "unverified");
		return [{ number, branch, oracleClean }];
	});
}

export function checkOptIn(db: Db, repositoryId: string): CheckOptIn | undefined {
	return db
		.select()
		.from(checkContinuationOptIns)
		.where(eq(checkContinuationOptIns.repositoryId, repositoryId))
		.get();
}

/** One receipt per suite and head of a pull request: false when it was there already. */
export function insertCheckReceipt(
	db: Db,
	input: Pick<
		CheckReceipt,
		| "repositoryId"
		| "externalId"
		| "pullNumber"
		| "headSha"
		| "checkSuiteId"
		| "deliveryId"
		| "optInRevision"
	>,
	now: number,
): boolean {
	return (
		db
			.insert(checkReceipts)
			.values({
				...input,
				id: crypto.randomUUID(),
				status: "queued",
				nextAttemptAt: now,
				receivedAt: now,
			})
			.onConflictDoNothing()
			.returning({ id: checkReceipts.id })
			.get() !== undefined
	);
}

/** Takes the due receipts, putting each off so that a lost isolate tries it again later. */
export function claimDueCheckReceipts(
	db: Db,
	now: number,
	limit: number,
	leaseMs: number,
): CheckReceipt[] {
	const due = db
		.select()
		.from(checkReceipts)
		.where(and(eq(checkReceipts.status, "queued"), lte(checkReceipts.nextAttemptAt, now)))
		.orderBy(asc(checkReceipts.nextAttemptAt), asc(checkReceipts.receivedAt))
		.limit(limit)
		.all();
	return due.map((receipt) => {
		const claimed = { attempts: receipt.attempts + 1, nextAttemptAt: now + leaseMs };
		db.update(checkReceipts).set(claimed).where(eq(checkReceipts.id, receipt.id)).run();
		return { ...receipt, ...claimed };
	});
}

export function nextCheckReceiptAt(db: Db): number | null {
	return (
		db
			.select({ at: min(checkReceipts.nextAttemptAt) })
			.from(checkReceipts)
			.where(eq(checkReceipts.status, "queued"))
			.get()?.at ?? null
	);
}

export function settleCheckReceipt(db: Db, id: string, reason: CheckReceiptReason, now: number) {
	db.update(checkReceipts)
		.set({ status: "skipped", reason, settledAt: now })
		.where(and(eq(checkReceipts.id, id), eq(checkReceipts.status, "queued")))
		.run();
}

export function retryCheckReceipt(db: Db, id: string, at: number) {
	db.update(checkReceipts)
		.set({ nextAttemptAt: at })
		.where(and(eq(checkReceipts.id, id), eq(checkReceipts.status, "queued")))
		.run();
}

export function listCheckReceipts(db: Db): CheckReceipt[] {
	return db.select().from(checkReceipts).orderBy(asc(checkReceipts.receivedAt)).all();
}

/** Whether another suite of this head was already found good for a turn. */
export function headAlreadyAdmitted(db: Db, receipt: CheckReceipt): boolean {
	return (
		db
			.select({ id: checkReceipts.id })
			.from(checkReceipts)
			.where(
				and(
					eq(checkReceipts.externalId, receipt.externalId),
					eq(checkReceipts.pullNumber, receipt.pullNumber),
					eq(checkReceipts.headSha, receipt.headSha),
					eq(checkReceipts.reason, "not_enabled"),
				),
			)
			.get() !== undefined
	);
}

/** What GitHub's fresh answers say against the receipt, or null when nothing does. */
export function judgeFreshRead(
	receipt: CheckReceipt,
	optIn: CheckOptIn,
	owned: OwnedPullRequest,
	pull: PullRequestNow | null,
	checks: CheckRunNow[] | "too_many" | null,
): CheckReceiptReason | null {
	if (
		!pull?.open ||
		pull.headRepositoryId !== receipt.externalId ||
		pull.baseRepositoryId !== receipt.externalId ||
		pull.branch !== owned.branch
	)
		return "pull_request";
	if (pull.head !== receipt.headSha) return "head_moved";
	if (checks === null || checks === "too_many") return "check_suite";
	const failing = checks.some(
		(run) =>
			run.head === receipt.headSha &&
			run.status === "completed" &&
			run.conclusion !== null &&
			FAILED_CONCLUSIONS.has(run.conclusion) &&
			optIn.checks.some((check) => check.appId === run.appId && check.name === run.name),
	);
	return failing ? null : "no_failing_designated_check";
}
