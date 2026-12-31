/**
 * Failed check suites on agents' pull requests (AGT-221): an admin's opt-in, a receipt for each
 * signed suite on a head an agent left, the fresh read that judges it and the cap on the turns it
 * may start. While the deployment has not switched turns on, a receipt that passes every test
 * ends as `not_enabled`.
 *
 * These functions read and write the database only; `registry-check-continuations.ts` talks to
 * GitHub, outside any write.
 */
import type { CheckRunNow, PullRequestNow } from "@gateweave/agents-github";
import { and, asc, desc, eq, lt, lte, min, ne, sql } from "drizzle-orm";
import { checkContinuationOptIns, checkReceipts, checkTurns, runs } from "./db/schema";
import type { Db } from "./state";

export type CheckReceiptReason =
	/** Every test passed, and the deployment starts no turns. */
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
	| "github_unreachable"
	| "cap_reached"
	/** The owning conversation cannot take a turn like this. */
	| "conversation"
	/** It stayed busy, or without room for a turn, for too long. */
	| "conversation_busy"
	/** The turn was refused, as for a paused agent or a missing key. */
	| "turn_refused"
	| "turn_failed";

/** A settled receipt is removed after this long. */
export const CHECK_RECEIPTS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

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
	conversationId: string;
	/** The agent of the newest run that left this head. */
	agentId: string;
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
		.select({
			conversationId: runs.conversationId,
			agentId: runs.agentId,
			pullRequest: runs.pullRequest,
		})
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
		const [conversationId] = conversations;
		const agentId = complete[0]?.agentId;
		if (conversations.size !== 1 || branches.size !== 1) return [];
		if (!branch || !conversationId || !agentId) return [];
		// One review that found edits, or could not tell, holds for the head whatever came later.
		const oracles = of.map((row) => row.pullRequest?.oracle);
		const oracleClean =
			oracles[0] === "clean" && !oracles.some((o) => o === "edits" || o === "unverified");
		return [{ number, branch, conversationId, agentId, oracleClean }];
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

/**
 * Whether another suite of this head already had what a passing receipt gets: a turn, or with
 * turns off, the end that stands for one.
 */
export function headAlreadyAdmitted(db: Db, receipt: CheckReceipt, turnsOn: boolean): boolean {
	return (
		db
			.select({ id: checkReceipts.id })
			.from(checkReceipts)
			.where(
				and(
					eq(checkReceipts.externalId, receipt.externalId),
					eq(checkReceipts.pullNumber, receipt.pullNumber),
					eq(checkReceipts.headSha, receipt.headSha),
					turnsOn ? eq(checkReceipts.status, "started") : eq(checkReceipts.reason, "not_enabled"),
				),
			)
			.get() !== undefined
	);
}

export function checkReceipt(db: Db, id: string): CheckReceipt | undefined {
	return db.select().from(checkReceipts).where(eq(checkReceipts.id, id)).get();
}

/** Marks the queued receipt as cleared by a fresh read, for one attempt at its turn. */
export function clearCheckReceipt(
	db: Db,
	id: string,
	attemptId: string,
	checkNames: string[],
	now: number,
) {
	db.update(checkReceipts)
		.set({ attemptId, clearedAt: now, checkNames })
		.where(and(eq(checkReceipts.id, id), eq(checkReceipts.status, "queued")))
		.run();
}

/** Puts a receipt off without counting it against the tries GitHub's failures have. */
export function deferCheckReceipt(db: Db, id: string, at: number) {
	db.update(checkReceipts)
		.set({ nextAttemptAt: at, attempts: 0, attemptId: null, clearedAt: null })
		.where(and(eq(checkReceipts.id, id), eq(checkReceipts.status, "queued")))
		.run();
}

export function checkTurnsOf(db: Db, externalId: string, pullNumber: number): number {
	return (
		db
			.select({ turns: checkTurns.turns })
			.from(checkTurns)
			.where(and(eq(checkTurns.externalId, externalId), eq(checkTurns.pullNumber, pullNumber)))
			.get()?.turns ?? 0
	);
}

/**
 * Notes the turn a receipt started and counts it against the pull request's cap. Only inside the
 * write that begins the run, after `checkTurnsOf` allowed it there.
 */
export function startCheckReceipt(db: Db, receipt: CheckReceipt, runId: string, now: number) {
	db.update(checkReceipts)
		.set({ status: "started", runId, settledAt: now })
		.where(eq(checkReceipts.id, receipt.id))
		.run();
	db.insert(checkTurns)
		.values({ externalId: receipt.externalId, pullNumber: receipt.pullNumber, turns: 1 })
		.onConflictDoUpdate({
			target: [checkTurns.externalId, checkTurns.pullNumber],
			set: { turns: sql`${checkTurns.turns} + 1` },
		})
		.run();
}

export function sweepCheckReceipts(db: Db, now: number) {
	db.delete(checkReceipts)
		.where(
			and(
				ne(checkReceipts.status, "queued"),
				lt(checkReceipts.settledAt, now - CHECK_RECEIPTS_KEPT_MS),
			),
		)
		.run();
}

export function nextCheckSweepAt(db: Db): number | null {
	const oldest = db
		.select({ at: min(checkReceipts.settledAt) })
		.from(checkReceipts)
		.where(ne(checkReceipts.status, "queued"))
		.get()?.at;
	// One past the age, since the sweep takes only what is older.
	return oldest == null ? null : oldest + CHECK_RECEIPTS_KEPT_MS + 1;
}

/** The designated checks of the suite that GitHub now says failed at the receipt's head. */
export function failingChecks(
	receipt: CheckReceipt,
	optIn: CheckOptIn,
	checks: CheckRunNow[],
): CheckRunNow[] {
	return checks.filter(
		(run) =>
			run.head === receipt.headSha &&
			run.status === "completed" &&
			run.conclusion !== null &&
			FAILED_CONCLUSIONS.has(run.conclusion) &&
			optIn.checks.some((check) => check.appId === run.appId && check.name === run.name),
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
	return failingChecks(receipt, optIn, checks).length > 0 ? null : "no_failing_designated_check";
}
