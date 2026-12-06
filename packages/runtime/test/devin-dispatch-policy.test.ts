import { describe, expect, it } from "vitest";
import {
	bindDispatchId,
	type DispatchObservation,
	type DispatchScope,
	episodeConsumptionKey,
	evaluateDispatch,
	mayResendAfterReconciliation,
	type ReconcileInput,
	reconcileAcknowledgment,
	type TrustedProviderHistory,
} from "../src/devin-dispatch-policy";

const NOW = 1_800_000_000_000;
const FRESH = 60_000;
const SENDER = "cloud-dispatcher-1";

const scope: DispatchScope = {
	lane: "cloud-dispatcher",
	sessionId: "session-free-1",
	taskKey: "CARD-210",
	taskRevision: 7,
	episodeId: "episode-abc",
};

function readyObservation(overrides: Partial<DispatchObservation> = {}): DispatchObservation {
	return {
		lane: scope.lane,
		sessionId: scope.sessionId,
		taskKey: scope.taskKey,
		taskRevision: scope.taskRevision,
		episodeId: scope.episodeId,
		episodeState: "waiting-ready",
		billing: "free",
		freeEligibilityConfirmed: true,
		holds: [],
		providerEvidenceAt: NOW - 1_000,
		trackEvidenceAt: NOW - 1_000,
		tokenPresent: true,
		trackApprovalPositive: true,
		trackTaskState: "todo",
		...overrides,
	};
}

function eligible(overrides: Partial<DispatchObservation> = {}, now = NOW, freshnessMs = FRESH) {
	return evaluateDispatch({ scope, observed: readyObservation(overrides), now, freshnessMs });
}

function blocked(result: ReturnType<typeof evaluateDispatch>): string[] {
	if (result.decision !== "blocked") throw new Error("expected blocked");
	return result.reasons;
}

describe("bindDispatchId", () => {
	it("is stable across reticks for the same task/episode", () => {
		expect(bindDispatchId("CARD-210", "episode-abc")).toBe(
			bindDispatchId("CARD-210", "episode-abc"),
		);
	});
	it("differs across tasks and across episodes", () => {
		const base = bindDispatchId("CARD-210", "episode-abc");
		expect(bindDispatchId("CARD-211", "episode-abc")).not.toBe(base);
		expect(bindDispatchId("CARD-210", "episode-def")).not.toBe(base);
	});
	it("is opaque: carries neither the task key nor the episode id", () => {
		const id = bindDispatchId("CARD-210", "episode-abc");
		expect(id).toMatch(/^dsp_[0-9a-f]{32}$/);
		expect(id).not.toContain("CARD");
		expect(id).not.toContain("episode");
	});
});

describe("evaluateDispatch eligibility gates", () => {
	it("admits the fully ready synthetic waiting episode", () => {
		expect(eligible().decision).toBe("eligible");
	});

	it("blocks a cross-lane assignment even when everything else is ready", () => {
		expect(blocked(eligible({ lane: "windows-dispatcher" }))).toContain("lane-mismatch");
	});

	it("blocks when the task is not the assigned one", () => {
		expect(blocked(eligible({ taskKey: "CARD-999" }))).toContain("task-not-assigned");
	});

	it("blocks a stale READY when the Track revision moved on", () => {
		expect(blocked(eligible({ taskRevision: scope.taskRevision + 1 }))).toContain(
			"task-revision-stale",
		);
	});

	it("blocks when the session is parked on a different episode", () => {
		expect(blocked(eligible({ episodeId: "episode-other" }))).toContain("episode-mismatch");
	});

	it("blocks episodes that are not waiting-ready", () => {
		for (const episodeState of ["running", "closed", "waiting-blocked", "unknown"] as const) {
			expect(blocked(eligible({ episodeState }))).toContain(`episode-not-ready:${episodeState}`);
		}
	});

	it("blocks paid billing outright", () => {
		expect(blocked(eligible({ billing: "paid" }))).toContain("billing-paid");
	});

	it("treats unknown billing as a stop, never an assumption", () => {
		expect(blocked(eligible({ billing: "unknown" }))).toContain("billing-unknown");
	});

	it("blocks unconfirmed free eligibility even in verified free mode", () => {
		expect(blocked(eligible({ freeEligibilityConfirmed: false }))).toContain(
			"free-eligibility-unconfirmed",
		);
	});

	it("blocks while any hold is active and names it", () => {
		const reasons = blocked(eligible({ holds: ["incident-card210"] }));
		expect(reasons).toContain("holds-active:incident-card210");
	});

	it("blocks when the provider token is absent", () => {
		expect(blocked(eligible({ tokenPresent: false }))).toContain("provider-token-absent");
	});

	it("blocks stale provider or track evidence", () => {
		expect(blocked(eligible({ providerEvidenceAt: NOW - FRESH - 1 }))).toContain(
			"provider-evidence-stale",
		);
		expect(blocked(eligible({ trackEvidenceAt: NOW - FRESH - 1 }))).toContain(
			"track-evidence-stale",
		);
	});

	it("blocks evidence timestamps from the future (clock skew guard)", () => {
		expect(blocked(eligible({ providerEvidenceAt: NOW + 5_000 }))).toContain(
			"evidence-from-the-future",
		);
	});

	it("requires positive current Track approval — assignment alone is not approval", () => {
		expect(blocked(eligible({ trackApprovalPositive: false }))).toContain(
			"track-approval-not-positive",
		);
	});

	it("requires an actionable Track state", () => {
		expect(eligible({ trackTaskState: "in_progress" }).decision).toBe("eligible");
		for (const trackTaskState of ["backlog", "in_review", "done", "canceled", "triage"]) {
			expect(blocked(eligible({ trackTaskState }))).toContain(
				`track-state-not-actionable:${trackTaskState}`,
			);
		}
	});

	it("rejects nonfinite evidence times, now and freshness", () => {
		expect(blocked(eligible({ providerEvidenceAt: Number.NaN }))).toContain(
			"evidence-clock-invalid",
		);
		expect(blocked(eligible({ trackEvidenceAt: Number.POSITIVE_INFINITY }))).toContain(
			"evidence-clock-invalid",
		);
		expect(blocked(eligible({}, Number.NaN))).toContain("evidence-clock-invalid");
		expect(blocked(eligible({}, NOW, Number.NaN))).toContain("evidence-clock-invalid");
		expect(blocked(eligible({}, NOW, 0))).toContain("evidence-clock-invalid");
		expect(blocked(eligible({}, NOW, -5))).toContain("evidence-clock-invalid");
		expect(blocked(eligible({}, NOW, Number.POSITIVE_INFINITY))).toContain(
			"evidence-clock-invalid",
		);
	});

	it("a clock-invalid evaluation reports the clock, not misleading freshness arithmetic", () => {
		const reasons = blocked(eligible({ providerEvidenceAt: Number.NaN }));
		expect(reasons).toContain("evidence-clock-invalid");
		expect(reasons).not.toContain("provider-evidence-stale");
		expect(reasons).not.toContain("evidence-from-the-future");
	});

	it("collects multiple independent blocking reasons in one evaluation", () => {
		const reasons = blocked(eligible({ lane: "other", billing: "paid", tokenPresent: false }));
		expect(reasons).toContain("lane-mismatch");
		expect(reasons).toContain("billing-paid");
		expect(reasons).toContain("provider-token-absent");
	});

	it("simultaneous ticks on the same scope evaluate identically (no race in pure policy)", () => {
		expect(eligible()).toEqual(eligible());
		expect(bindDispatchId(scope.taskKey, scope.episodeId)).toBe(
			bindDispatchId(scope.taskKey, scope.episodeId),
		);
	});

	it("two distinct tasks racing for one episode can both be eligible — evaluation performs no claim", () => {
		const secondScope = { ...scope, taskKey: "CARD-999" };
		const first = evaluateDispatch({
			scope,
			observed: readyObservation(),
			now: NOW,
			freshnessMs: FRESH,
		});
		const second = evaluateDispatch({
			scope: secondScope,
			observed: readyObservation({ taskKey: "CARD-999" }),
			now: NOW,
			freshnessMs: FRESH,
		});
		expect(first.decision).toBe("eligible");
		expect(second.decision).toBe("eligible");
		// The durable layer must decide with the consumption key; both share it here.
		expect(episodeConsumptionKey(scope.episodeId)).toBe(episodeConsumptionKey(scope.episodeId));
	});
});

describe("episodeConsumptionKey", () => {
	it("is one key per waiting episode regardless of task", () => {
		expect(episodeConsumptionKey("episode-abc")).toBe("episode-consume:episode-abc");
		expect(episodeConsumptionKey("episode-abc")).toBe(episodeConsumptionKey("episode-abc"));
		expect(episodeConsumptionKey("episode-def")).not.toBe(episodeConsumptionKey("episode-abc"));
	});
});

describe("reconcileAcknowledgment (lost ack)", () => {
	const dispatchId = bindDispatchId(scope.taskKey, scope.episodeId);
	const attemptedAt = NOW - 2_000;

	function trusted(entries: TrustedProviderHistory["entries"]): TrustedProviderHistory {
		return { fromTrustedProviderRead: true, entries };
	}

	function reconcile(
		history: TrustedProviderHistory | null,
		overrides: Partial<ReconcileInput> = {},
	) {
		return reconcileAcknowledgment({
			ack: { kind: "unknown", dispatchId },
			history,
			expectedSender: SENDER,
			expectedSessionId: scope.sessionId,
			expectedScope: {
				workspaceId: "ws-1",
				lane: scope.lane,
				bindingId: "bind_opaque_1",
				episodeId: scope.episodeId,
			},
			attemptedAt,
			...overrides,
		});
	}

	const validEntry = {
		dispatchId,
		deliveredAt: attemptedAt + 500,
		sender: SENDER,
		sessionId: scope.sessionId,
	};

	const proofShape = (entry: typeof validEntry) => ({
		...entry,
		workspaceId: "ws-1",
		lane: scope.lane,
		bindingId: "bind_opaque_1",
		episodeId: scope.episodeId,
		provenanceTrustedProviderRead: true as const,
	});

	it("resolves delivered for a trusted receipt at/after the attempt from the expected sender/session", () => {
		expect(reconcile(trusted([validEntry]))).toEqual({
			resolution: "delivered",
			entry: proofShape(validEntry),
		});
	});

	it("the proof is minted with the exact attempt scope bound at verify time, not adapter-stamped", () => {
		const result = reconcile(trusted([validEntry]));
		if (result.resolution !== "delivered") throw new Error("expected delivered");
		expect(result.entry.provenanceTrustedProviderRead).toBe(true);
		expect(result.entry.bindingId).toBe("bind_opaque_1");
		expect(result.entry.episodeId).toBe(scope.episodeId);
	});

	it("accepts a receipt exactly at the attempt time (boundary)", () => {
		const atBoundary = { ...validEntry, deliveredAt: attemptedAt };
		expect(reconcile(trusted([atBoundary])).resolution).toBe("delivered");
	});

	it("holds when the receipt predates the attempt — it cannot be this attempt's", () => {
		const early = { ...validEntry, deliveredAt: attemptedAt - 1 };
		expect(reconcile(trusted([early])).resolution).toBe("not-found-hold");
	});

	it("holds when the sender is wrong — an agent quoting its own dispatch id is not evidence", () => {
		const selfQuoted = { ...validEntry, sender: "session-free-1" };
		expect(reconcile(trusted([selfQuoted])).resolution).toBe("not-found-hold");
	});

	it("holds when the session is wrong", () => {
		const wrongSession = { ...validEntry, sessionId: "session-free-2" };
		expect(reconcile(trusted([wrongSession])).resolution).toBe("not-found-hold");
	});

	it("holds when the dispatch id is absent — never an automatic duplicate", () => {
		const result = reconcile(trusted([]));
		expect(result.resolution).toBe("not-found-hold");
		expect(mayResendAfterReconciliation(result)).toBe(false);
	});

	it("holds when provider history itself cannot be read", () => {
		const result = reconcile(null);
		expect(result.resolution).toBe("evidence-unavailable-hold");
		expect(mayResendAfterReconciliation(result)).toBe(false);
	});

	it("holds on a nonfinite attempt time rather than guessing", () => {
		expect(reconcile(trusted([validEntry]), { attemptedAt: Number.NaN }).resolution).toBe(
			"evidence-unavailable-hold",
		);
	});

	it("ignores entries with nonfinite delivery times", () => {
		const broken = { ...validEntry, deliveredAt: Number.NaN };
		expect(reconcile(trusted([broken])).resolution).toBe("not-found-hold");
	});

	it("never permits a resend in any reconciliation state", () => {
		for (const reconciliation of [
			{ resolution: "delivered", entry: proofShape(validEntry) },
			{ resolution: "not-found-hold" },
			{ resolution: "evidence-unavailable-hold" },
			{ resolution: "not-applicable" },
		] as const) {
			expect(mayResendAfterReconciliation(reconciliation)).toBe(false);
		}
	});

	it("does not reconcile acknowledged or refused outcomes", () => {
		expect(reconcile(trusted([]), { ack: { kind: "acknowledged", dispatchId } }).resolution).toBe(
			"not-applicable",
		);
		expect(
			reconcile(trusted([]), { ack: { kind: "refused", dispatchId, reason: "holds" } }).resolution,
		).toBe("not-applicable");
	});

	it("matches only the exact dispatch id in history", () => {
		const other = {
			dispatchId: bindDispatchId("CARD-210", "episode-def"),
			deliveredAt: attemptedAt + 100,
			sender: SENDER,
			sessionId: scope.sessionId,
		};
		expect(reconcile(trusted([other])).resolution).toBe("not-found-hold");
	});
});
