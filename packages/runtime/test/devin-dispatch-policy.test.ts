import { describe, expect, it } from "vitest";
import {
	bindDispatchId,
	type DispatchObservation,
	type DispatchScope,
	evaluateDispatch,
	mayResendAfterReconciliation,
	reconcileAcknowledgment,
} from "../src/devin-dispatch-policy";

const NOW = 1_800_000_000_000;
const FRESH = 60_000;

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
		...overrides,
	};
}

function eligible(overrides: Partial<DispatchObservation> = {}) {
	return evaluateDispatch({
		scope,
		observed: readyObservation(overrides),
		now: NOW,
		freshnessMs: FRESH,
	});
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

	it("collects multiple independent blocking reasons in one evaluation", () => {
		const reasons = blocked(eligible({ lane: "other", billing: "paid", tokenPresent: false }));
		expect(reasons).toContain("lane-mismatch");
		expect(reasons).toContain("billing-paid");
		expect(reasons).toContain("provider-token-absent");
	});

	it("simultaneous ticks on the same scope evaluate identically (no race in pure policy)", () => {
		const first = eligible();
		const second = eligible();
		expect(first).toEqual(second);
		expect(bindDispatchId(scope.taskKey, scope.episodeId)).toBe(
			bindDispatchId(scope.taskKey, scope.episodeId),
		);
	});
});

describe("reconcileAcknowledgment (lost ack)", () => {
	const dispatchId = bindDispatchId(scope.taskKey, scope.episodeId);

	it("resolves delivered when provider history carries the dispatch id", () => {
		const entry = { dispatchId, deliveredAt: NOW - 500 };
		const result = reconcileAcknowledgment({ kind: "unknown", dispatchId }, [entry]);
		expect(result).toEqual({ resolution: "delivered", entry });
	});

	it("holds when the dispatch id is absent — never an automatic duplicate", () => {
		const result = reconcileAcknowledgment({ kind: "unknown", dispatchId }, []);
		expect(result.resolution).toBe("not-found-hold");
		expect(mayResendAfterReconciliation(result)).toBe(false);
	});

	it("holds when provider history itself cannot be read", () => {
		const result = reconcileAcknowledgment({ kind: "unknown", dispatchId }, null);
		expect(result.resolution).toBe("evidence-unavailable-hold");
		expect(mayResendAfterReconciliation(result)).toBe(false);
	});

	it("never permits a resend in any reconciliation state", () => {
		for (const reconciliation of [
			{ resolution: "delivered", entry: { dispatchId, deliveredAt: NOW } },
			{ resolution: "not-found-hold" },
			{ resolution: "evidence-unavailable-hold" },
			{ resolution: "not-applicable" },
		] as const) {
			expect(mayResendAfterReconciliation(reconciliation)).toBe(false);
		}
	});

	it("does not reconcile acknowledged or refused outcomes", () => {
		expect(reconcileAcknowledgment({ kind: "acknowledged", dispatchId }, []).resolution).toBe(
			"not-applicable",
		);
		expect(
			reconcileAcknowledgment({ kind: "refused", dispatchId, reason: "holds" }, []).resolution,
		).toBe("not-applicable");
	});

	it("matches only the exact dispatch id in history", () => {
		const other = { dispatchId: bindDispatchId("CARD-210", "episode-def"), deliveredAt: NOW - 100 };
		const result = reconcileAcknowledgment({ kind: "unknown", dispatchId }, [other]);
		expect(result.resolution).toBe("not-found-hold");
	});
});
