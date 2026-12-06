import { createHash } from "node:crypto";

/**
 * AGT-275: synthetic-only eligibility and lost-acknowledgment reconciliation core
 * for the durable cloud dispatcher.
 *
 * This module is pure policy: it never sends anything, never touches the network,
 * the Registry schema, secrets or provider clients. The dispatcher (not built here)
 * evaluates `evaluateDispatch` at send time, binds exactly one durable attempt per
 * task/episode through `bindDispatchId`, and on an ambiguous acknowledgment runs
 * `reconcileAcknowledgment` against provider evidence instead of retrying.
 *
 * Design rules encoded here, from the AGT-275 acceptance criteria:
 * - scope readiness to the exact lane, session, Track task, revision and waiting episode
 * - verified Free mode is a hard gate; unknown billing is a stop, not an assumption
 * - one opaque dispatch identifier per task/episode, stable across reticks
 * - an unknown acknowledgment never produces an automatic duplicate
 */

export type BillingMode = "free" | "paid" | "unknown";

export interface DispatchScope {
	/** Exact lane the task is reserved for, e.g. "cloud-dispatcher". */
	lane: string;
	/** Exact session the work belongs to. */
	sessionId: string;
	/** Track issue key, e.g. "CARD-210". */
	taskKey: string;
	/** Track revision/episode revision the assignment was read at. */
	taskRevision: number;
	/** The waiting episode identifier the session is parked on. */
	episodeId: string;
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
	/** Timestamps (ms) of the provider and Track evidence. */
	providerEvidenceAt: number;
	trackEvidenceAt: number;
	/** True when the caller holds a valid auth token for the provider read/write path. */
	tokenPresent: boolean;
}

export interface EligibilityInput {
	scope: DispatchScope;
	observed: DispatchObservation;
	now: number;
	/** Maximum age of evidence in ms; stale evidence blocks. */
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
	if (observed.lane !== scope.lane) reasons.push("lane-mismatch");
	if (observed.sessionId !== scope.sessionId) reasons.push("session-mismatch");
	if (observed.taskKey !== scope.taskKey) reasons.push("task-not-assigned");
	if (observed.taskRevision !== scope.taskRevision) reasons.push("task-revision-stale");
	if (observed.episodeId !== scope.episodeId) reasons.push("episode-mismatch");
	if (observed.episodeState !== "waiting-ready")
		reasons.push(`episode-not-ready:${observed.episodeState}`);
	if (observed.billing === "paid") reasons.push("billing-paid");
	if (observed.billing === "unknown") reasons.push("billing-unknown");
	if (observed.billing === "free" && !observed.freeEligibilityConfirmed) {
		reasons.push("free-eligibility-unconfirmed");
	}
	if (observed.holds.length > 0) reasons.push(`holds-active:${observed.holds.join(",")}`);

	const providerAge = input.now - observed.providerEvidenceAt;
	const trackAge = input.now - observed.trackEvidenceAt;
	if (providerAge > input.freshnessMs) reasons.push("provider-evidence-stale");
	if (trackAge > input.freshnessMs) reasons.push("track-evidence-stale");
	if (providerAge < 0 || trackAge < 0) reasons.push("evidence-from-the-future");

	return reasons.length === 0 ? { decision: "eligible" } : { decision: "blocked", reasons };
}

/**
 * Lost-acknowledgment reconciliation.
 *
 * The dispatcher owns one durable attempt per task/episode before the outbound POST.
 * If the acknowledgment is ambiguous (timeout, 5xx-with-unknown-effect, connection drop),
 * it must reconcile against provider history keyed by the dispatch identifier, and it
 * must never send a duplicate automatically.
 */
export type AckOutcome =
	| { kind: "acknowledged"; dispatchId: string }
	| { kind: "refused"; dispatchId: string; reason: string }
	| { kind: "unknown"; dispatchId: string };

export interface ProviderHistoryEntry {
	dispatchId: string;
	deliveredAt: number;
}

export type Reconciliation =
	| { resolution: "delivered"; entry: ProviderHistoryEntry }
	| { resolution: "not-found-hold" }
	| { resolution: "evidence-unavailable-hold" }
	| { resolution: "not-applicable" };

/**
 * Reconcile an unknown acknowledgment. Even when the dispatch id is absent from
 * provider history, the resolution is a hold requiring evidence freshness — never
 * an automatic resend — because absence of evidence is not evidence of absence when
 * the history read itself may lag the write.
 */
export function reconcileAcknowledgment(
	ack: AckOutcome,
	providerHistory: readonly ProviderHistoryEntry[] | null,
): Reconciliation {
	if (ack.kind === "acknowledged" || ack.kind === "refused") {
		return { resolution: "not-applicable" };
	}
	if (providerHistory === null) {
		return { resolution: "evidence-unavailable-hold" };
	}
	const entry = providerHistory.find((candidate) => candidate.dispatchId === ack.dispatchId);
	if (entry) return { resolution: "delivered", entry };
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
