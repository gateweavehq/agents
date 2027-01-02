/**
 * Runs: each turn of a conversation with an agent run by Gateweave, summed up. The runtime opens
 * one when a turn is about to call the model and closes it when the turn ends, with what it used;
 * the step-by-step trace stays in the conversation's Durable Object. Runs outlive their
 * conversations, so a workspace's usage stays counted after a conversation is deleted.
 */
import {
	type AgentSnapshot,
	canSaveEvaluationDraft,
	type EvaluationDraft,
	type EvaluationRuntimePolicy,
	KEYED_PROVIDERS,
	RELEASE_SCRIPT_MODEL,
	RELEASE_SCRIPT_PROVIDER,
	RUN_TIMEOUT_MS,
	RUNS_PER_PAGE,
	type Run,
	type RunCheckStart,
	type RunCursor,
	type RunFinish,
	type RunPullRequestInput,
	type RunStartingRevision,
	type RunTotal,
	type RunUsage,
	SANDBOX_IDLE_MINUTES,
	sandboxCost,
	sandboxRunSeconds,
	type TeamEdgeKind,
	type TotaledRun,
	triggerOf,
} from "@gateweave/agents-model";
import {
	and,
	asc,
	count,
	countDistinct,
	desc,
	eq,
	gt,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	min,
	ne,
	or,
	sql,
	sum,
} from "drizzle-orm";
import { agents, evaluationDrafts, flows, runs, triggers, wikiGenerations } from "./db/schema";
import type { RunEvaluationSetup } from "./evaluation-setup";
import type { Db } from "./state";
import type { TrackRunAssociation } from "./track-reports";

/** A run still going after this long was cut short and will not report back. */
export const RUN_TIMEOUT = RUN_TIMEOUT_MS;

/** Where a nested run sits: the run that called it over an edge, and the run at the top. */
export interface RunParent {
	parentRunId: string;
	parentSpanId: string;
	rootRunId: string;
	edge: TeamEdgeKind;
	depth: number;
}

export function beginRun(
	db: Db,
	{
		agent,
		conversationId,
		startedBy,
		teamPath = null,
		parent = null,
		sandbox = false,
		replayOf = null,
		runId = crypto.randomUUID(),
		trackReport = null,
		scriptedRelease = false,
		reservation = null,
		evaluationSetup = { reason: "unsupported-turn" },
		caseOf = null,
		checkStart = null,
	}: {
		agent: AgentSnapshot;
		conversationId: string;
		startedBy: string;
		teamPath?: string[] | null;
		parent?: RunParent | null;
		sandbox?: boolean;
		/** The run this one replays, for the first run of a replay's conversation. */
		replayOf?: string | null;
		runId?: string;
		trackReport?: TrackRunAssociation | null;
		scriptedRelease?: boolean;
		evaluationSetup?: RunEvaluationSetup;
		caseOf?: string | null;
		checkStart?: RunCheckStart | null;
		/** What the run reserves until it ends: cost in millionths of a dollar, sandbox seconds. */
		reservation?: { costMicros: number | null; seconds: number | null } | null;
	},
	now: number,
): string {
	db.insert(runs)
		.values({
			id: runId,
			agentId: agent.agentId,
			conversationId,
			startedBy,
			provider: scriptedRelease ? RELEASE_SCRIPT_PROVIDER : agent.provider,
			model: scriptedRelease ? RELEASE_SCRIPT_MODEL : agent.model,
			status: "running",
			startedAt: now,
			teamPath,
			// A trigger's runs keep it by id, nested ones too, to show its name.
			triggerId: triggerOf(startedBy),
			sandbox,
			replayOf,
			trackReport,
			evaluationSetup,
			caseOf,
			checkStart,
			reservedCost: reservation?.costMicros ?? null,
			reservedSeconds: reservation?.seconds ?? null,
			...parent,
		})
		.run();
	return runId;
}

/** How the conversation's newest run stands; null when it has none. */
export function latestRunStatus(db: Db, conversationId: string): string | null {
	return (
		db
			.select({ status: runs.status })
			.from(runs)
			.where(eq(runs.conversationId, conversationId))
			.orderBy(desc(runs.startedAt), desc(runs.id))
			.limit(1)
			.get()?.status ?? null
	);
}

/**
 * Records a turn that was refused before it could begin, so the run list says why. It used no
 * model and no sandbox: its cost is zero and its end is its start.
 */
export function refuseRun(
	db: Db,
	input: Omit<Parameters<typeof beginRun>[1], "sandbox">,
	message: string,
	now: number,
): string {
	const runId = beginRun(db, { ...input, sandbox: false }, now);
	finishRun(db, runId, {
		status: "refused",
		error: message,
		steps: 0,
		inputTokens: 0,
		outputTokens: 0,
		cachedInputTokens: 0,
		cost: 0,
		endedAt: now,
	});
	return runId;
}

/**
 * What a provider's runs that started between `from` and `to` cost, in millionths of a dollar, at
 * list prices: those still going count what they reported so far, which is nothing until they end.
 */
export function providerCost(db: Db, provider: string, from: number, to: number): number {
	const row = db
		.select({ cost: sum(runs.cost) })
		.from(runs)
		.where(
			and(
				eq(runs.provider, provider as Run["provider"]),
				gte(runs.startedAt, from),
				lt(runs.startedAt, to),
			),
		)
		.get();
	return Number(row?.cost ?? 0);
}

/**
 * What all runs and wikis with a workspace's own provider keys cost in millionths of a dollar, at
 * list prices, in the same period `providerCost` reads. A wiki counts where it was started.
 */
export function keyedProviderCost(db: Db, from: number, to: number): number {
	const row = db
		.select({ cost: sum(runs.cost) })
		.from(runs)
		.where(
			and(
				inArray(runs.provider, KEYED_PROVIDERS),
				gte(runs.startedAt, from),
				lt(runs.startedAt, to),
			),
		)
		.get();
	const wikis = db
		.select({ cost: sum(wikiGenerations.cost) })
		.from(wikiGenerations)
		.where(
			and(
				inArray(wikiGenerations.provider, KEYED_PROVIDERS),
				gte(wikiGenerations.startedAt, from),
				lt(wikiGenerations.startedAt, to),
			),
		)
		.get();
	return Number(row?.cost ?? 0) + Number(wikis?.cost ?? 0);
}

/** Whether a conversation has had a run: the first run of a replay's conversation is the replay. */
export function hasRuns(db: Db, conversationId: string, admittedOnly = false): boolean {
	return (
		db
			.select({ id: runs.id })
			.from(runs)
			.where(
				and(
					eq(runs.conversationId, conversationId),
					admittedOnly ? ne(runs.status, "refused") : undefined,
				),
			)
			.get() !== undefined
	);
}

/**
 * What the runs still going in a period reserved, in millionths of a dollar: a cap counts a
 * running turn at its ceiling, so two turns admitted at once cannot both fit the last budget.
 */
export function providerReserved(
	db: Db,
	providers: readonly string[],
	from: number,
	to: number,
): number {
	const row = db
		.select({ reserved: sum(runs.reservedCost) })
		.from(runs)
		.where(
			and(
				inArray(runs.provider, providers as Run["provider"][]),
				eq(runs.status, "running"),
				isNull(runs.endedAt),
				gte(runs.startedAt, from),
				lt(runs.startedAt, to),
			),
		)
		.get();
	return Number(row?.reserved ?? 0);
}

/** What keyed-provider runs still going in a period reserved, matching `keyedProviderCost`. */
export function keyedProviderReserved(db: Db, from: number, to: number): number {
	return providerReserved(db, KEYED_PROVIDERS, from, to);
}

/** The runs that replay a run, oldest first. */
export function listReplays(db: Db, runId: string, idleMinutes?: number): TotaledRun[] {
	const replays = selectRuns(db)
		.where(eq(runs.replayOf, runId))
		.orderBy(asc(runs.startedAt), asc(runs.id))
		.all()
		.map((run) => toRun(run, idleMinutes));
	return withTotals(db, replays, idleMinutes);
}

/**
 * The conversations besides `conversationId` whose sandbox may be running: a turn with it is
 * going, or ended less than `SANDBOX_IDLE_MINUTES` ago. A run going for longer than
 * `RUN_TIMEOUT` was cut short and does not count.
 */
export function sandboxesInUse(
	db: Db,
	conversationId: string,
	now: number,
	idleMinutes = SANDBOX_IDLE_MINUTES,
): number {
	const idle = now - idleMinutes * 60_000;
	const row = db
		.select({ conversations: countDistinct(runs.conversationId) })
		.from(runs)
		.where(
			and(
				eq(runs.sandbox, true),
				sql`${runs.conversationId} IS NOT ${conversationId}`,
				or(
					and(isNull(runs.endedAt), gt(runs.startedAt, now - RUN_TIMEOUT)),
					gte(runs.endedAt, idle),
				),
			),
		)
		.get();
	return row?.conversations ?? 0;
}

/**
 * Seconds of sandbox time the workspace's conversations use between `from` and `to`. A
 * conversation's sandbox runs from a turn until `SANDBOX_IDLE_MINUTES` after its last, so its runs,
 * each stretched by that much, are merged before they are added up. The minutes after a turn count
 * as soon as it ends, since the sandbox runs them anyway; a run still going counts until `now`, or
 * until `RUN_TIMEOUT` cut it short. The runs of a deleted conversation lost their link to it, so
 * each counts as a sandbox of its own: more than ran, never less.
 * With a proposed turn, live runs extend to their reserved ceiling and the proposed span joins
 * its conversation's existing intervals, so warm reuse contributes only its new time.
 * `extendToCeiling` stretches every live run to its own ceiling without proposing a turn: the
 * admission estimate for a turn whose seconds are not set, where merging the stretched intervals
 * counts each future second once — never both as measured idle tail and as unspent reservation.
 */
export function sandboxSeconds(
	db: Db,
	from: number,
	to: number,
	now: number,
	idleMinutes = SANDBOX_IDLE_MINUTES,
	projection?: { conversationId: string; seconds: number },
	coveredRuns?: Map<string, number>,
	extendToCeiling = false,
): number {
	const idle = idleMinutes * 60_000;
	const rows = db
		.select({
			id: runs.id,
			conversationId: runs.conversationId,
			startedAt: runs.startedAt,
			endedAt: runs.endedAt,
			reservedSeconds: runs.reservedSeconds,
		})
		.from(runs)
		.where(
			and(
				eq(runs.sandbox, true),
				lt(runs.startedAt, to),
				// No turn goes on for longer than `RUN_TIMEOUT`.
				gte(runs.startedAt, from - idle - RUN_TIMEOUT),
			),
		)
		.orderBy(asc(runs.startedAt))
		.all();
	let seconds = 0;
	const count = (span: { start: number; end: number }) => {
		seconds += Math.max(0, Math.min(span.end, to) - Math.max(span.start, from)) / 1000;
	};
	const sandboxes = new Map<string, { start: number; end: number }>();
	for (const run of rows) {
		let ended = run.endedAt ?? Math.min(Math.max(now, run.startedAt), run.startedAt + RUN_TIMEOUT);
		if (
			(projection || extendToCeiling) &&
			run.endedAt === null &&
			now < run.startedAt + RUN_TIMEOUT
		) {
			if (run.reservedSeconds !== null) {
				ended = Math.max(
					ended,
					Math.min(run.startedAt + run.reservedSeconds * 1000, run.startedAt + RUN_TIMEOUT),
				);
			}
		}
		const span = { start: run.startedAt, end: ended + idle };
		const sandbox = run.conversationId ?? run.id;
		const last = sandboxes.get(sandbox);
		if (coveredRuns && run.endedAt === null && run.reservedSeconds !== null) {
			// Give the run only measured time not already counted for an earlier turn of the
			// same sandbox. Its idle tail is measured separately from its turn reservation.
			const start = Math.max(span.start, from, last?.end ?? from);
			const covered = Math.max(0, Math.min(ended, to) - start) / 1000;
			if (covered > 0) coveredRuns.set(run.id, covered);
		}
		if (last && span.start <= last.end) {
			last.end = Math.max(last.end, span.end);
		} else {
			if (last) count(last);
			sandboxes.set(sandbox, span);
		}
	}
	if (projection) {
		const last = sandboxes.get(projection.conversationId);
		const end = now + Math.min(projection.seconds * 1000, RUN_TIMEOUT) + idle;
		if (last && now <= last.end) last.end = Math.max(last.end, end);
		else {
			if (last) count(last);
			sandboxes.set(projection.conversationId, { start: now, end });
		}
	}
	for (const span of sandboxes.values()) count(span);
	return seconds;
}

/** Whether a run had its conversation's sandbox. */
export function runHadSandbox(db: Db, id: string): boolean {
	return (
		db.select({ sandbox: runs.sandbox }).from(runs).where(eq(runs.id, id)).get()?.sandbox ?? false
	);
}

/** A run that may call others over a team's edges, as a nested turn needs it; null if none. */
export function callingRun(db: Db, id: string) {
	return (
		db
			.select({
				id: runs.id,
				agentId: runs.agentId,
				conversationId: runs.conversationId,
				startedBy: runs.startedBy,
				status: runs.status,
				rootRunId: runs.rootRunId,
				edge: runs.edge,
				depth: runs.depth,
				teamPath: runs.teamPath,
			})
			.from(runs)
			.where(eq(runs.id, id))
			.get() ?? null
	);
}

/** How many runs one run has called, and how many the run at the top has led to in all. */
export function nestedRuns(
	db: Db,
	parentRunId: string,
	rootRunId: string,
): { byTurn: number; byMessage: number } {
	const byTurn = db
		.select({ n: count() })
		.from(runs)
		.where(eq(runs.parentRunId, parentRunId))
		.get();
	const byMessage = db.select({ n: count() }).from(runs).where(eq(runs.rootRunId, rootRunId)).get();
	return { byTurn: byTurn?.n ?? 0, byMessage: byMessage?.n ?? 0 };
}

/**
 * Closes a run that is still going, or one `expireRuns` closed without hearing from it. A run
 * hears once: a later report changes nothing.
 */
export function finishRun(db: Db, id: string, finish: Required<RunFinish>): boolean {
	const closed = db
		.update(runs)
		.set({
			...finish,
			cost: finish.cost === null ? sql`coalesce(${runs.cost}, ${runs.reservedCost})` : finish.cost,
			costReported: finish.cost !== null,
		})
		.where(
			and(
				eq(runs.id, id),
				or(eq(runs.status, "running"), and(eq(runs.status, "interrupted"), isNull(runs.endedAt))),
			),
		)
		.returning({ id: runs.id })
		.get();
	return closed !== undefined;
}

/**
 * Puts the pull request a run opened or pushed to on it, while it goes, or on one `expireRuns`
 * closed without hearing from it, whose report is late. False when there is no such run.
 */
export function recordRunPullRequest(
	db: Db,
	id: string,
	pullRequest: RunPullRequestInput,
): boolean {
	const recorded = db
		.update(runs)
		.set({ pullRequest })
		.where(
			and(
				eq(runs.id, id),
				or(eq(runs.status, "running"), and(eq(runs.status, "interrupted"), isNull(runs.endedAt))),
			),
		)
		.returning({ id: runs.id })
		.get();
	return recorded !== undefined;
}

/**
 * The runs people's messages and triggers started, the latest first, a page at a time, each with
 * the total of the runs nested under it: everyone's, or one member's with `startedBy`. `before` is
 * the last run of the page before.
 */
export function listRuns(
	db: Db,
	{ startedBy, before }: { startedBy?: string; before?: RunCursor },
	idleMinutes?: number,
): TotaledRun[] {
	const page = selectRuns(db)
		.where(
			and(
				isNull(runs.parentRunId),
				startedBy === undefined ? undefined : eq(runs.startedBy, startedBy),
				before === undefined
					? undefined
					: or(
							lt(runs.startedAt, before.startedAt),
							and(eq(runs.startedAt, before.startedAt), lt(runs.id, before.id)),
						),
			),
		)
		.orderBy(desc(runs.startedAt), desc(runs.id))
		.limit(RUNS_PER_PAGE)
		.all()
		.map((run) => toRun(run, idleMinutes));
	return withTotals(db, page, idleMinutes);
}

export function getRun(db: Db, id: string, idleMinutes?: number): TotaledRun | null {
	const row = selectRuns(db).where(eq(runs.id, id)).get();
	return row ? (withTotals(db, [toRun(row, idleMinutes)], idleMinutes)[0] ?? null) : null;
}

/** A run of a saved case: what its setup was, to tell whether the case already ran for one. */
export interface CaseRun {
	runId: string;
	status: Run["status"];
	/** The digest of the run's setup manifest; null when none could be captured. */
	setupDigest: string | null;
	startedAt: number;
	/** Why it failed or stopped, such as a commit that GitHub no longer has. */
	error: string | null;
}

/** The runs of one saved case, oldest first. */
export function listCaseRuns(db: Db, caseId: string): CaseRun[] {
	return db
		.select({
			runId: runs.id,
			status: runs.status,
			setup: runs.evaluationSetup,
			startedAt: runs.startedAt,
			error: runs.error,
		})
		.from(runs)
		.where(eq(runs.caseOf, caseId))
		.orderBy(runs.startedAt, runs.id)
		.all()
		.map(({ setup, ...run }) => ({
			...run,
			setupDigest: setup && "manifest" in setup ? setup.manifest.digest : null,
		}));
}

export function getEvaluationDraft(db: Db, runId: string): EvaluationDraft | null {
	return (
		db
			.select({ runId: evaluationDrafts.runId, createdAt: evaluationDrafts.createdAt })
			.from(evaluationDrafts)
			.where(eq(evaluationDrafts.runId, runId))
			.get() ?? null
	);
}

export function saveEvaluationDraft(db: Db, runId: string, now: number): EvaluationDraft | null {
	const source = db
		.select({
			parentRunId: runs.parentRunId,
			status: runs.status,
			hasPullRequest: sql<boolean>`${runs.pullRequest} is not null`.mapWith(Boolean),
		})
		.from(runs)
		.where(eq(runs.id, runId))
		.get();
	if (!source || !canSaveEvaluationDraft(source)) return null;
	db.insert(evaluationDrafts).values({ runId, createdAt: now }).onConflictDoNothing().run();
	return getEvaluationDraft(db, runId);
}

export function removeEvaluationDraft(db: Db, runId: string): void {
	db.delete(evaluationDrafts).where(eq(evaluationDrafts.runId, runId)).run();
}

export function getRunStartingRevision(db: Db, runId: string): RunStartingRevision | null {
	return (
		db
			.select({ revision: runs.startingRevision })
			.from(runs)
			.where(and(eq(runs.id, runId), isNotNull(runs.conversationId)))
			.get()?.revision ?? null
	);
}

export function recordRunStartingRevision(
	db: Db,
	runId: string,
	revision: RunStartingRevision,
	runtimePolicy?: EvaluationRuntimePolicy,
): void {
	const run = db
		.select({ conversationId: runs.conversationId, setup: runs.evaluationSetup })
		.from(runs)
		.where(
			and(
				eq(runs.id, runId),
				eq(runs.status, "running"),
				eq(runs.sandbox, true),
				isNull(runs.startingRevision),
				isNull(runs.parentRunId),
				isNull(runs.replayOf),
			),
		)
		.get();
	if (!run?.conversationId) return;
	const otherRun = db
		.select({ id: runs.id })
		.from(runs)
		.where(
			and(
				eq(runs.conversationId, run.conversationId),
				ne(runs.id, runId),
				ne(runs.status, "refused"),
			),
		)
		.get();
	if (otherRun) return;
	// An older runtime still records its checkout. Its own policy must match both pins.
	let evaluationSetup: RunEvaluationSetup | undefined;
	if (run.setup && "manifest" in run.setup) {
		evaluationSetup =
			runtimePolicy?.toolPolicy === run.setup.manifest.toolPolicy &&
			runtimePolicy.runnerPolicy === run.setup.manifest.runnerPolicy
				? { ...run.setup, runtimePolicy }
				: { reason: "policy-mismatch" };
	}
	db.update(runs)
		.set({ startingRevision: revision, evaluationSetup })
		.where(eq(runs.id, runId))
		.run();
}

/** The runs one run called over its team's edges, in the order it called them. */
export function listNestedRuns(db: Db, parentRunId: string, idleMinutes?: number): TotaledRun[] {
	const nested = selectRuns(db)
		.where(eq(runs.parentRunId, parentRunId))
		.orderBy(asc(runs.startedAt), asc(runs.id))
		.all()
		.map((run) => toRun(run, idleMinutes));
	return withTotals(db, nested, idleMinutes);
}

/**
 * The runs of a conversation still going: the turn answering the person's message, and those it
 * led to over the team's edges, which may go on after it, as a report does.
 */
export function activeRuns(db: Db, conversationId: string, idleMinutes?: number): Run[] {
	const turns = db
		.select({ id: runs.id })
		.from(runs)
		.where(and(eq(runs.conversationId, conversationId), isNull(runs.parentRunId)));
	return selectRuns(db)
		.where(
			and(
				eq(runs.status, "running"),
				or(eq(runs.conversationId, conversationId), inArray(runs.rootRunId, turns)),
			),
		)
		.orderBy(asc(runs.startedAt), asc(runs.id))
		.all()
		.map((run) => toRun(run, idleMinutes));
}

/**
 * Each run with what it and the runs nested under it used. The runs one message led to are few
 * (`TEAM_TURN_LIMITS.perMessage`), so they are read whole and added up here.
 */
function withTotals(db: Db, list: Run[], idleMinutes = SANDBOX_IDLE_MINUTES): TotaledRun[] {
	if (list.length === 0) return [];
	const tops = [...new Set(list.map((run) => run.rootRunId ?? run.id))];
	const now = Date.now();
	const family = db
		.select({
			id: runs.id,
			parentRunId: runs.parentRunId,
			status: runs.status,
			inputTokens: runs.inputTokens,
			outputTokens: runs.outputTokens,
			cost: runs.cost,
			costReported: runs.costReported,
			sandbox: runs.sandbox,
			startedAt: runs.startedAt,
			endedAt: runs.endedAt,
			nextTurn: nextSandboxTurn(),
		})
		.from(runs)
		// A run can have more replays than the 100 variables allowed in one statement.
		.where(sql`${runs.rootRunId} IN (SELECT value FROM json_each(${JSON.stringify(tops)}))`)
		.all()
		.map(({ nextTurn, ...run }) => ({
			...run,
			sandboxSeconds: sandboxRunSeconds(run, nextTurn, now, idleMinutes),
		}));
	const called = new Map<string, typeof family>();
	for (const run of family) {
		if (run.parentRunId === null) continue;
		called.set(run.parentRunId, [...(called.get(run.parentRunId) ?? []), run]);
	}
	return list.map((run) => {
		const total: RunTotal = {
			runs: 0,
			succeeded: 0,
			pricedSuccesses: 0,
			succeededCost: 0,
			running: 0,
			inputTokens: 0,
			outputTokens: 0,
			cost: 0,
			unpriced: 0,
			sandboxSeconds: 0,
			sandboxCost: 0,
		};
		const add = (
			one: Pick<
				Run,
				| "id"
				| "status"
				| "inputTokens"
				| "outputTokens"
				| "cost"
				| "costReported"
				| "sandboxSeconds"
			>,
		) => {
			total.runs++;
			if (one.status === "succeeded") {
				total.succeeded++;
				if (one.cost !== null && one.costReported) {
					total.pricedSuccesses++;
					total.succeededCost += one.cost;
				}
			}
			total.inputTokens += one.inputTokens;
			total.outputTokens += one.outputTokens;
			total.sandboxSeconds += one.sandboxSeconds ?? 0;
			// A run still going has no cost yet, which says nothing of its prices.
			if (one.status === "running") total.running++;
			else if (one.cost === null) total.unpriced++;
			if (one.cost !== null) total.cost += one.cost;
			for (const next of called.get(one.id) ?? []) add(next);
		};
		add(run);
		total.sandboxCost = sandboxCost(total.sandboxSeconds);
		return { ...run, total };
	});
}

/** What the workspace's runs used since `since`. */
export function runUsage(db: Db, since: number): RunUsage {
	const row = db
		.select({
			runs: count(),
			succeeded: sql<number>`count(*) filter (where ${runs.status} = 'succeeded')`.mapWith(Number),
			pricedSuccesses:
				sql<number>`count(*) filter (where ${runs.status} = 'succeeded' and ${runs.cost} is not null and ${runs.costReported})`.mapWith(
					Number,
				),
			succeededCost:
				sql<number>`coalesce(sum(${runs.cost}) filter (where ${runs.status} = 'succeeded' and ${runs.costReported}), 0)`.mapWith(
					Number,
				),
			inputTokens: sum(runs.inputTokens).mapWith(Number),
			outputTokens: sum(runs.outputTokens).mapWith(Number),
			cost: sum(runs.cost).mapWith(Number),
			// A run still going has no cost yet, which says nothing of its prices.
			unpriced:
				sql<number>`count(*) filter (where ${runs.cost} is null and ${runs.status} <> 'running')`.mapWith(
					Number,
				),
		})
		.from(runs)
		.where(gte(runs.startedAt, since))
		.get();
	return {
		runs: row?.runs ?? 0,
		succeeded: row?.succeeded ?? 0,
		pricedSuccesses: row?.pricedSuccesses ?? 0,
		succeededCost: row?.succeededCost ?? 0,
		inputTokens: row?.inputTokens ?? 0,
		outputTokens: row?.outputTokens ?? 0,
		cost: row?.cost ?? 0,
		unpriced: row?.unpriced ?? 0,
	};
}

/** The runs of a conversation that is being deleted lose their link to it, and nothing else. */
export function detachRuns(db: Db, conversationId: string): void {
	db.update(runs)
		.set({ conversationId: null, startingRevision: null, evaluationSetup: null })
		.where(and(isNotNull(runs.conversationId), eq(runs.conversationId, conversationId)))
		.run();
}

/**
 * How many runs are under way, which a move of the workspace waits for: those that reached any
 * turn's time limit were cut short and don't count.
 */
export function runningRuns(db: Db, now: number): number {
	return db
		.select({ id: runs.id })
		.from(runs)
		.where(and(eq(runs.status, "running"), gt(runs.startedAt, now - RUN_TIMEOUT)))
		.all().length;
}

/** When the oldest run still going reaches its timeout, for the registry's maintenance alarm. */
export function nextRunExpiryAt(db: Db): number | null {
	const row = db
		.select({ startedAt: min(runs.startedAt) })
		.from(runs)
		.where(sql`${runs.status} = 'running'`)
		.get();
	return row?.startedAt == null ? null : Number(row.startedAt) + RUN_TIMEOUT;
}

/**
 * Marks runs that reached the longest a turn can go on as interrupted. The runtime closes
 * the runs a restart cut short when its conversation wakes again, but a conversation nobody opens
 * again never wakes. If one does, its report still fills in what the run used (`finishRun`).
 */
export function expireRuns(
	db: Db,
	now: number,
): { id: string; startedAt: number; trackReport: TrackRunAssociation | null }[] {
	return db
		.update(runs)
		.set({
			status: "interrupted",
			// What the run reserved becomes its estimate: nobody will report what it cost, so
			// the budget it held stays spent instead of vanishing.
			cost: sql`coalesce(${runs.cost}, ${runs.reservedCost})`,
		})
		.where(and(sql`${runs.status} = 'running'`, lte(runs.startedAt, now - RUN_TIMEOUT)))
		.returning({ id: runs.id, startedAt: runs.startedAt, trackReport: runs.trackReport })
		.all();
}

/**
 * When the run's conversation next took a turn with its sandbox, which ends the sandbox time the
 * run accounts for; null when it has not. The later run is read under another name.
 */
function nextSandboxTurn() {
	return sql<number | null>`(SELECT min(later.started_at) FROM runs AS later
		WHERE later.conversation_id = ${runs.conversationId} AND later.sandbox = 1
			AND later.started_at > ${runs.startedAt})`;
}

function selectRuns(db: Db) {
	return (
		db
			.select({
				run: runs,
				agentName: agents.name,
				triggerName: triggers.name,
				flowName: flows.name,
				nextTurn: nextSandboxTurn(),
			})
			.from(runs)
			.innerJoin(agents, eq(agents.id, runs.agentId))
			.leftJoin(triggers, eq(triggers.id, runs.triggerId))
			// A flow's agent steps are started by the flow, whose id stands in the trigger's place.
			.leftJoin(flows, eq(flows.id, runs.triggerId))
			.$dynamic()
	);
}

function toRun(
	{
		run,
		agentName,
		triggerName,
		flowName,
		nextTurn,
	}: {
		run: typeof runs.$inferSelect;
		agentName: string;
		triggerName: string | null;
		flowName: string | null;
		nextTurn: number | null;
	},
	idleMinutes = SANDBOX_IDLE_MINUTES,
): Run {
	const {
		trackReport: _,
		startingRevision: _startingRevision,
		evaluationSetup: _evaluationSetup,
		...visible
	} = run;
	if (visible.pullRequest) {
		const { repositoryExternalId: _, ...card } = visible.pullRequest;
		visible.pullRequest = card;
	}
	return {
		...visible,
		agentName,
		triggerName,
		...(flowName !== null && { flowName }),
		sandboxSeconds: sandboxRunSeconds(run, nextTurn, Date.now(), idleMinutes),
	};
}
