import { createHash } from "node:crypto";

/**
 * AGT-275: synthetic-only eligibility and lost-acknowledgment reconciliation core
 * for the durable cloud dispatcher.
 *
 * This module is pure policy: it never sends anything, never touches the network,
 * the Registry schema, secrets or provider clients. The dispatcher (not built here)
 * evaluates `evaluateDispatch` at send time, binds exactly one durable attempt per
 * task/episode through `bindDispatchId`, and on an ambiguous acknowledgment runs
 * `reconcileAcknowledgment` against trusted provider evidence instead of retrying.
 *
 * Design rules encoded here, from the AGT-275 acceptance criteria and the
 * integrator preflight review:
 * - scope readiness to the exact lane, session, Track task, revision and waiting episode
 * - assignment alone is not approval: positive current Track approval and an
 *   actionable task state are hard gates
 * - verified Free mode is a hard gate; unknown billing is a stop, not an assumption
 * - evidence times and freshness must be finite valid clock values
 * - one opaque dispatch identifier per task/episode, stable across reticks
 * - an unknown acknowledgment reconciles only against trusted provider evidence
 *   from the expected sender/session at or after the recorded attempt — an agent
 *   quoting its own dispatch identifier is never evidence — and never produces
 *   an automatic duplicate
 *
 * CLAIM CONTRACT: pure evaluation never performs the durable claim. Two distinct
 * tasks racing for the same waiting episode can both evaluate eligible in one tick;
 * the eventual storage layer must consume a waiting episode at most once, keyed by
 * `episodeConsumptionKey`, and a second claim attempt on the same key is a loss,
 * not a retry.
 */

export type BillingMode = "free" | "paid" | "unknown";

export interface DispatchScope {
	/** Exact lane the task is reserved for, e.g. "cloud-dispatcher". */
	lane: string;
	/** Exact session the work belongs to. */
	sessionId: string;
	/** Track issue key, e.g. "CARD-210". */
	taskKey: string;
	/** Track revision the assignment was read at. */
	taskRevision: number;
	/** The waiting episode identifier the session is parked on. */
	episodeId: string;
}

/**
 * Standby provenance observed for a waiting-blocked episode: the primary task's own
 * worker authored a fully read BLOCKED on this exact episode, and a different,
 * positively preapproved task may be dispatched in its place. Provider or policy
 * blocks and incomplete scans never qualify, and the standby may never be the
 * primary task itself.
 */
export interface StandbyObservation {
	primaryTaskKey: string;
	primaryEpisodeId: string;
	blockedBy: "worker-authored" | "provider" | "policy" | "unknown";
	scanComplete: boolean;
	preapprovedPositive: boolean;
}

export interface DispatchObservation {
	/** Lane of the waiting episode as observed from the provider. */
	lane: string;
	sessionId: string;
	/** Track task currently assigned to the session, as observed. */
	taskKey: string;
	/** Current task revision as observed in Track. */
	taskRevision: number;
	/** Episode the provider shows the session waiting on. */
	episodeId: string;
	/** Episode state: only a ready waiting episode may receive a dispatch. */
	episodeState: "waiting-ready" | "waiting-blocked" | "running" | "closed" | "unknown";
	/** Verified billing mode from provider evidence. */
	billing: BillingMode;
	/** Remaining Free eligibility evidence: true only with positive proof. */
	freeEligibilityConfirmed: boolean;
	/** Active holds observed (release/incident), as opaque labels. */
	holds: readonly string[];
	/** Timestamps (ms) of the provider and Track evidence. Must be finite. */
	providerEvidenceAt: number;
	trackEvidenceAt: number;
	/** True when the caller holds a valid auth token for the provider read/write path. */
	tokenPresent: boolean;
	/**
	 * Positive, current Track approval: true only when explicit approval for this
	 * exact task+revision is recorded in Track. Assignment alone is not approval.
	 */
	trackApprovalPositive: boolean;
	/**
	 * Current Track workflow state of the task, observed at trackEvidenceAt.
	 * Only actionable states ("todo", "in_progress") may receive a dispatch.
	 */
	trackTaskState: string;
	/** Present only when this dispatch would be a standby for a blocked primary. */
	standby?: StandbyObservation;
}

export interface EligibilityInput {
	scope: DispatchScope;
	observed: DispatchObservation;
	now: number;
	/** Maximum age of evidence in ms; must be finite and positive. */
	freshnessMs: number;
}

export type Eligibility = { decision: "eligible" } | { decision: "blocked"; reasons: string[] };

/** One durable dispatch identifier per task/episode: opaque, stable, derived not random. */
export function bindDispatchId(taskKey: string, episodeId: string): string {
	const digest = createHash("sha256")
		.update("agt275-dispatch\0")
		.update(taskKey)
		.update("\0")
		.update(episodeId)
		.digest("hex");
	return `dsp_${digest.slice(0, 32)}`;
}

export function evaluateDispatch(input: EligibilityInput): Eligibility {
	const reasons: string[] = [];
	const { scope, observed } = input;

	if (!observed.tokenPresent) reasons.push("provider-token-absent");
	if (!observed.trackApprovalPositive) reasons.push("track-approval-not-positive");
	if (observed.trackTaskState !== "todo" && observed.trackTaskState !== "in_progress") {
		reasons.push(`track-state-not-actionable:${observed.trackTaskState}`);
	}
	if (observed.lane !== scope.lane) reasons.push("lane-mismatch");
	if (observed.sessionId !== scope.sessionId) reasons.push("session-mismatch");
	if (observed.taskKey !== scope.taskKey) reasons.push("task-not-assigned");
	if (observed.taskRevision !== scope.taskRevision) reasons.push("task-revision-stale");
	if (observed.episodeId !== scope.episodeId) reasons.push("episode-mismatch");
	if (observed.episodeState !== "waiting-ready") {
		const st = observed.standby;
		const standbyAdmits =
			observed.episodeState === "waiting-blocked" &&
			st !== undefined &&
			st.blockedBy === "worker-authored" &&
			st.scanComplete &&
			st.preapprovedPositive &&
			st.primaryEpisodeId === scope.episodeId &&
			st.primaryTaskKey !== scope.taskKey;
		if (!standbyAdmits) reasons.push(`episode-not-ready:${observed.episodeState}`);
	}
	if (observed.billing === "paid") reasons.push("billing-paid");
	if (observed.billing === "unknown") reasons.push("billing-unknown");
	if (observed.billing === "free" && !observed.freeEligibilityConfirmed) {
		reasons.push("free-eligibility-unconfirmed");
	}
	if (observed.holds.length > 0) reasons.push(`holds-active:${observed.holds.join(",")}`);

	const clockValues = [
		input.now,
		input.freshnessMs,
		observed.providerEvidenceAt,
		observed.trackEvidenceAt,
	];
	const clockValid =
		clockValues.every((v) => Number.isFinite(v)) &&
		input.freshnessMs > 0 &&
		input.freshnessMs < Number.MAX_SAFE_INTEGER / 2;
	if (!clockValid) {
		reasons.push("evidence-clock-invalid");
	} else {
		const providerAge = input.now - observed.providerEvidenceAt;
		const trackAge = input.now - observed.trackEvidenceAt;
		if (providerAge > input.freshnessMs) reasons.push("provider-evidence-stale");
		if (trackAge > input.freshnessMs) reasons.push("track-evidence-stale");
		if (providerAge < 0 || trackAge < 0) reasons.push("evidence-from-the-future");
	}

	return reasons.length === 0 ? { decision: "eligible" } : { decision: "blocked", reasons };
}

/**
 * The unique-consumption contract for the eventual durable claim layer. One waiting
 * episode may be consumed at most once, no matter how many distinct tasks or
 * dispatchers race for it. See the module header for the full contract.
 */
export function episodeConsumptionKey(episodeId: string): string {
	return `episode-consume:${episodeId}`;
}

/**
 * Lost-acknowledgment reconciliation.
 *
 * The dispatcher owns one durable attempt per task/episode before the outbound POST.
 * If the acknowledgment is ambiguous (timeout, 5xx-with-unknown-effect, connection drop),
 * it must reconcile against trusted provider history keyed by the dispatch identifier,
 * and it must never send a duplicate automatically.
 */
export type AckOutcome =
	| { kind: "acknowledged"; dispatchId: string }
	| { kind: "refused"; dispatchId: string; reason: string }
	| { kind: "unknown"; dispatchId: string };

export interface ProviderHistoryEntry {
	dispatchId: string;
	deliveredAt: number;
	/** Provider sender identity of the delivery, as read from provider history. */
	sender: string;
	/** Provider session the delivery landed in, as read from provider history. */
	sessionId: string;
}

/**
 * Provider history is only meaningful when it comes from a trusted provider read.
 * An agent quoting its own dispatch identifier — or any self-reported record —
 * is never reconciliation evidence: the whole point of the lost-ack check is an
 * independent provider-side receipt. Construct this type only from the provider
 * read path, never from agent-supplied data.
 */
export interface TrustedProviderHistory {
	readonly fromTrustedProviderRead: true;
	readonly entries: readonly ProviderHistoryEntry[];
}

export type Reconciliation =
	| { resolution: "delivered"; entry: SettlementProofEntry }
	| { resolution: "not-found-hold" }
	| { resolution: "evidence-unavailable-hold" }
	| { resolution: "not-applicable" };

/**
 * The one shared settlement-proof shape, constructed ONLY by reconcileAcknowledgment
 * from a verified trusted-provider entry plus the attempt's expected scope. Scope is
 * bound at verify time, so an adapter cannot restamp target scope onto a different
 * receipt: the entry the proof carries is the entry the trusted read verified, and
 * the durable store re-checks every field against the exact bound attempt.
 */
export interface SettlementProofEntry {
	dispatchId: string;
	deliveredAt: number;
	workspaceId: string;
	lane: string;
	bindingId: string;
	episodeId: string;
	sender: string;
	sessionId: string;
	provenanceTrustedProviderRead: true;
}

export interface ReconcileInput {
	ack: AckOutcome;
	/** Trusted provider history, or null when the read itself failed. */
	history: TrustedProviderHistory | null;
	/** The dispatcher identity that must appear as sender on a valid receipt. */
	expectedSender: string;
	/** The session the attempt targeted. */
	expectedSessionId: string;
	/** The exact scope of the bound attempt the proof will name. */
	expectedScope: {
		workspaceId: string;
		lane: string;
		bindingId: string;
		episodeId: string;
	};
	/** When the original attempt was recorded (ms). Receipts pre-dating it cannot be it. */
	attemptedAt: number;
}

/**
 * Reconcile an unknown acknowledgment against trusted provider evidence.
 * A receipt qualifies only when it is the exact dispatch id, sent by the expected
 * trusted sender, into the expected session, at or after the recorded attempt.
 * Everything else — including a matching string from the wrong sender or an
 * agent quoting its own id — is a hold, never a delivery and never a duplicate.
 */
export function reconcileAcknowledgment(input: ReconcileInput): Reconciliation {
	if (input.ack.kind === "acknowledged" || input.ack.kind === "refused") {
		return { resolution: "not-applicable" };
	}
	if (input.history === null || input.history.fromTrustedProviderRead !== true) {
		return { resolution: "evidence-unavailable-hold" };
	}
	if (!Number.isFinite(input.attemptedAt)) {
		return { resolution: "evidence-unavailable-hold" };
	}
	const entry = input.history.entries.find(
		(candidate) =>
			candidate.dispatchId === input.ack.dispatchId &&
			candidate.sender === input.expectedSender &&
			candidate.sessionId === input.expectedSessionId &&
			Number.isFinite(candidate.deliveredAt) &&
			candidate.deliveredAt >= input.attemptedAt,
	);
	if (entry) {
		// Bind the exact attempt scope at verify time: the proof is minted here and
		// only here, so downstream nothing can restamp another target onto this receipt.
		return {
			resolution: "delivered",
			entry: {
				dispatchId: entry.dispatchId,
				deliveredAt: entry.deliveredAt,
				workspaceId: input.expectedScope.workspaceId,
				lane: input.expectedScope.lane,
				bindingId: input.expectedScope.bindingId,
				episodeId: input.expectedScope.episodeId,
				sender: entry.sender,
				sessionId: entry.sessionId,
				provenanceTrustedProviderRead: true,
			},
		};
	}
	return { resolution: "not-found-hold" };
}

/**
 * Whether a held attempt may be resent directly after reconciliation: never.
 * A "not-found-hold" is not proof of absence (the history read may lag the write),
 * so the only legitimate path back to sending is a completely fresh eligibility
 * cycle with new provider evidence — never a retry of the held attempt.
 */
export function mayResendAfterReconciliation(_reconciliation: Reconciliation): boolean {
	return false;
}
