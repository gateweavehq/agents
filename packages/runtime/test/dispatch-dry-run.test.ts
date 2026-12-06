import { DispatchClaimStore } from "@gateweave/agents-registry";
import { describe, expect, it } from "vitest";
import {
	bindDispatchId,
	type DispatchObservation,
	type DispatchScope,
	evaluateDispatch,
	reconcileAcknowledgment,
	type TrustedProviderHistory,
} from "../src/devin-dispatch-policy";

/**
 * AGT-275 integration dry-run: both lanes driven end-to-end through the pure
 * policy and the durable claim store against a fake delivery sink. No network,
 * no provider, no sender — the sink is an array. The three independent-review
 * gaps (exact-episode distinct standby, one provenance-verified scope-bound
 * proof, workspace/task-authoritative latest revision+owner) are reproduced as
 * failing shapes first and asserted closed.
 *
 * Documented v3-shaped observation: the shape the eventual poller will hand the
 * dispatcher per lane — task assignment, episode state, billing, holds, approval
 * and evidence clocks — mapped here onto the pure policy's DispatchObservation.
 */

function fakeStorage() {
	const map = new Map<string, unknown>();
	return {
		map,
		kv: {
			get: <T>(key: string) => map.get(key) as T | undefined,
			put: (key: string, value: unknown) => void map.set(key, value),
			delete: (key: string) => void map.delete(key),
		},
		transactionSync<T>(closure: () => T): T {
			return closure();
		},
	};
}

const NOW = 1_800_000_000_000;
const FRESHNESS = 5_000;
const MAX_AGE = 60_000;

interface Lane {
	lane: string;
	bindingId: string;
	sessionId: string;
}

const LANE_A: Lane = { lane: "lane-a", bindingId: "bind_a", sessionId: "session-a" };
const LANE_B: Lane = { lane: "lane-b", bindingId: "bind_b", sessionId: "session-b" };

/** The v3 observation wire shape the poller will produce (documented contract). */
interface ObservationV3 {
	version: 3;
	taskKey: string;
	taskRevision: number;
	episodeId: string;
	episodeState: DispatchObservation["episodeState"];
	trackTaskState: string;
	trackApprovalPositive: boolean;
	approvalExpiresAt: number;
	billing: "free" | "paid" | "unknown";
	freeEligibilityConfirmed: boolean;
	holds: readonly string[];
	tokenPresent: boolean;
	trackEvidenceAt: number;
	providerEvidenceAt: number;
	standby?: DispatchObservation["standby"];
}

function v3(overrides: Partial<ObservationV3> = {}): ObservationV3 {
	return {
		version: 3,
		taskKey: "CARD-210",
		taskRevision: 7,
		episodeId: "episode-abc",
		episodeState: "waiting-ready",
		trackTaskState: "todo",
		trackApprovalPositive: true,
		approvalExpiresAt: NOW + 60_000,
		billing: "free",
		freeEligibilityConfirmed: true,
		holds: [],
		tokenPresent: true,
		trackEvidenceAt: NOW - 500,
		providerEvidenceAt: NOW - 500,
		...overrides,
	};
}

interface Delivery {
	dispatchId: string;
	taskKey: string;
	lane: string;
	bindingId: string;
	episodeId: string;
	at: number;
}

/** Fake delivery sink: records what a real sender would have POSTed. Never sends. */
function makeSink() {
	const deliveries: Delivery[] = [];
	return {
		deliveries,
		send(d: Delivery) {
			deliveries.push(d);
		},
	};
}

interface Harness {
	store: DispatchClaimStore;
	sink: ReturnType<typeof makeSink>;
}

function harness(): Harness {
	const storage = fakeStorage();
	return { store: new DispatchClaimStore(storage, MAX_AGE), sink: makeSink() };
}

function scopeFor(lane: Lane, obs: ObservationV3): DispatchScope {
	return {
		lane: lane.lane,
		sessionId: lane.sessionId,
		taskKey: obs.taskKey,
		taskRevision: obs.taskRevision,
		episodeId: obs.episodeId,
	};
}

/**
 * One dispatcher tick for one lane: evaluate the pure policy, and only when
 * eligible record the evidence + arm the lane, claim durably, and deliver into
 * the fake sink. Returns what happened for assertions.
 */
function tick(h: Harness, lane: Lane, obs: ObservationV3, generation = 1) {
	const scope = scopeFor(lane, obs);
	const eligibility = evaluateDispatch({
		scope,
		observed: {
			lane: lane.lane,
			sessionId: lane.sessionId,
			taskKey: obs.taskKey,
			taskRevision: obs.taskRevision,
			episodeId: obs.episodeId,
			episodeState: obs.episodeState,
			billing: obs.billing,
			freeEligibilityConfirmed: obs.freeEligibilityConfirmed,
			holds: obs.holds,
			providerEvidenceAt: obs.providerEvidenceAt,
			trackEvidenceAt: obs.trackEvidenceAt,
			tokenPresent: obs.tokenPresent,
			trackApprovalPositive: obs.trackApprovalPositive,
			trackTaskState: obs.trackTaskState,
			standby: obs.standby,
		},
		now: NOW,
		freshnessMs: FRESHNESS,
	});
	if (eligibility.decision !== "eligible") return { sent: false as const, eligibility };

	const binding = {
		workspaceId: "ws-1",
		lane: lane.lane,
		bindingId: lane.bindingId,
		episodeId: obs.episodeId,
		taskKey: obs.taskKey,
		dispatchId: bindDispatchId(obs.taskKey, obs.episodeId),
	};
	h.store.writeAuthoritySnapshot(
		{
			workspaceId: binding.workspaceId,
			lane: lane.lane,
			bindingId: lane.bindingId,
			taskKey: obs.taskKey,
		},
		{
			taskRevision: obs.taskRevision,
			approvalPositive: obs.trackApprovalPositive,
			approvalExpiresAt: obs.approvalExpiresAt,
			ownerLane: lane.lane,
			ownerBindingId: lane.bindingId,
			evidenceAt: obs.trackEvidenceAt,
			...(obs.standby ? { standby: obs.standby } : {}),
		},
		NOW,
		FRESHNESS,
	);
	h.store.writeOperatorReceipt("ws-1", lane.lane, { generation, armed: true, paused: false }, NOW);
	const outcome = h.store.claim(binding, obs.taskRevision, NOW);
	if (outcome.outcome !== "claimed") return { sent: false as const, eligibility, outcome };

	h.sink.send({
		dispatchId: binding.dispatchId,
		taskKey: obs.taskKey,
		lane: lane.lane,
		bindingId: lane.bindingId,
		episodeId: obs.episodeId,
		at: NOW,
	});
	return { sent: true as const, eligibility, outcome, binding };
}

describe("dispatch dry-run integration harness (no network, fake sink)", () => {
	it("both lanes advance one distinct task each — exactly one delivery per lane", () => {
		const h = harness();
		const a = tick(h, LANE_A, v3({ taskKey: "CARD-210", episodeId: "ep-a" }));
		const b = tick(h, LANE_B, v3({ taskKey: "CARD-999", taskRevision: 3, episodeId: "ep-b" }));
		expect(a.sent).toBe(true);
		expect(b.sent).toBe(true);
		expect(h.sink.deliveries).toHaveLength(2);
		expect(h.sink.deliveries.map((d) => [d.lane, d.taskKey].join(":")).sort()).toEqual([
			"lane-a:CARD-210",
			"lane-b:CARD-999",
		]);
	});

	it("stale approvals send zero — policy blocks before any claim", () => {
		const h = harness();
		const r = tick(h, LANE_A, v3({ trackApprovalPositive: false }));
		expect(r.sent).toBe(false);
		expect(r.eligibility).toMatchObject({ decision: "blocked" });
		expect(h.sink.deliveries).toHaveLength(0);
	});

	it("policy and provider holds send zero", () => {
		const h = harness();
		expect(tick(h, LANE_A, v3({ holds: ["release-gate"] })).sent).toBe(false);
		expect(tick(h, LANE_B, v3({ holds: ["provider-blocked"], episodeId: "ep-b" })).sent).toBe(
			false,
		);
		expect(h.sink.deliveries).toHaveLength(0);
	});

	it("high overlap: both lanes racing one assignment deliver at most once", () => {
		const h = harness();
		const first = tick(h, LANE_A, v3());
		expect(first.sent).toBe(true);
		// Lane B shows the same task+revision assignment in its own episode.
		const overlap = tick(h, LANE_B, v3({ episodeId: "ep-b" }));
		expect(overlap.sent).toBe(false);
		if (!overlap.sent && "outcome" in overlap) {
			expect(overlap.outcome).toMatchObject({
				outcome: "rejected",
				reason: "assignment-already-consumed",
			});
		}
		expect(h.sink.deliveries).toHaveLength(1);
	});

	it("lost acknowledgment: delivered at most once even when the lane retries", () => {
		const h = harness();
		const first = tick(h, LANE_A, v3());
		expect(first.sent).toBe(true);
		if (!first.sent || !("binding" in first)) throw new Error("setup");
		// The ack is lost: the attempt goes ambiguous, and a retry is never automatic.
		expect(h.store.markAmbiguous(first.binding, NOW + 1).transition).toBe("applied");
		expect(h.store.releaseForAutomaticResend(first.binding).released).toBe(false);
		// A retry tick hits the consumed episode/assignment — zero additional sends.
		expect(tick(h, LANE_A, v3(), 2).sent).toBe(false);
		expect(h.sink.deliveries).toHaveLength(1);
	});

	it("gap 1 closed: exact-episode distinct standby passes BOTH policy and claim end-to-end", () => {
		const h = harness();
		const standbyProof = {
			primaryTaskKey: "CARD-210",
			primaryEpisodeId: "ep-blocked",
			blockedBy: "worker-authored" as const,
			scanComplete: true,
			preapprovedPositive: true,
		};
		const r = tick(
			h,
			LANE_A,
			v3({
				taskKey: "CARD-300",
				episodeId: "ep-blocked",
				episodeState: "waiting-blocked",
				standby: standbyProof,
			}),
		);
		expect(r.sent).toBe(true);
		expect(h.sink.deliveries).toHaveLength(1);
		expect(h.sink.deliveries[0]?.taskKey).toBe("CARD-300");

		// Wrong episode binding: policy rejects before the store is even consulted.
		const wrongEpisode = tick(
			h,
			LANE_B,
			v3({
				taskKey: "CARD-301",
				episodeId: "ep-other",
				episodeState: "waiting-blocked",
				standby: standbyProof,
			}),
		);
		expect(wrongEpisode.sent).toBe(false);
		// Standby identical to the primary never passes.
		const selfStandby = tick(
			h,
			LANE_B,
			v3({
				taskKey: "CARD-210",
				taskRevision: 9,
				episodeId: "ep-blocked2",
				episodeState: "waiting-blocked",
				standby: { ...standbyProof, primaryEpisodeId: "ep-blocked2" },
			}),
		);
		expect(selfStandby.sent).toBe(false);
		expect(h.sink.deliveries).toHaveLength(1);
	});

	it("gap 2 closed: one provenance-verified scope-bound receipt passes reconciliation AND settlement; B-for-A without restamping is rejected", () => {
		const h = harness();
		const first = tick(h, LANE_A, v3());
		if (!first.sent || !("binding" in first)) throw new Error("setup");
		h.store.markAmbiguous(first.binding, NOW + 1);

		const history: TrustedProviderHistory = {
			fromTrustedProviderRead: true,
			entries: [
				{
					dispatchId: first.binding.dispatchId,
					deliveredAt: NOW + 500,
					sender: "dispatcher-1",
					sessionId: LANE_A.sessionId,
				},
			],
		};
		const reconciliation = reconcileAcknowledgment({
			ack: { kind: "unknown", dispatchId: first.binding.dispatchId },
			history,
			expectedSender: "dispatcher-1",
			expectedSessionId: LANE_A.sessionId,
			expectedScope: {
				workspaceId: "ws-1",
				lane: LANE_A.lane,
				bindingId: LANE_A.bindingId,
				episodeId: first.binding.episodeId,
			},
			attemptedAt: NOW,
		});
		expect(reconciliation.resolution).toBe("delivered");
		if (reconciliation.resolution !== "delivered") throw new Error("setup");
		// The runtime-minted proof settles the store claim directly — same shape both sides.
		expect(
			h.store.settleReconciled(
				first.binding,
				{ resolution: "delivered", entry: reconciliation.entry },
				NOW + 2,
			).transition,
		).toBe("applied");

		// B's attempt reconciled with a proof naming A's scope must not settle B — no restamping.
		const h2 = harness();
		const bFirst = tick(
			h2,
			LANE_B,
			v3({ taskKey: "CARD-999", taskRevision: 3, episodeId: "ep-b" }),
		);
		if (!bFirst.sent || !("binding" in bFirst)) throw new Error("setup");
		h2.store.markAmbiguous(bFirst.binding, NOW + 1);
		const foreignProof = {
			resolution: "delivered" as const,
			entry: { ...reconciliation.entry },
		};
		expect(h2.store.settleReconciled(bFirst.binding, foreignProof, NOW + 2)).toMatchObject({
			transition: "rejected",
			reason: "attempt-identity-mismatch",
		});
		expect(h2.store.read(bFirst.binding)?.state).toBe("ambiguous");
	});

	it("gap 3 closed: owner B recording rev8 invalidates owner A's still-fresh rev7 before claim", () => {
		const h = harness();
		// A observes rev7, still perfectly fresh.
		h.store.writeAuthoritySnapshot(
			{ workspaceId: "ws-1", lane: LANE_A.lane, bindingId: LANE_A.bindingId, taskKey: "CARD-210" },
			{
				taskRevision: 7,
				approvalPositive: true,
				approvalExpiresAt: NOW + 60_000,
				ownerLane: LANE_A.lane,
				ownerBindingId: LANE_A.bindingId,
				evidenceAt: NOW - 500,
			},
			NOW,
			FRESHNESS,
		);
		// B — the new owner per Track — records rev8 for the same workspace task.
		h.store.writeAuthoritySnapshot(
			{ workspaceId: "ws-1", lane: LANE_B.lane, bindingId: LANE_B.bindingId, taskKey: "CARD-210" },
			{
				taskRevision: 8,
				approvalPositive: true,
				approvalExpiresAt: NOW + 60_000,
				ownerLane: LANE_B.lane,
				ownerBindingId: LANE_B.bindingId,
				evidenceAt: NOW - 500,
			},
			NOW,
			FRESHNESS,
		);
		h.store.writeOperatorReceipt(
			"ws-1",
			LANE_A.lane,
			{ generation: 1, armed: true, paused: false },
			NOW,
		);
		h.store.writeOperatorReceipt(
			"ws-1",
			LANE_B.lane,
			{ generation: 1, armed: true, paused: false },
			NOW,
		);

		// A's rev7 is still fresh — but superseded, so zero sends.
		const aBinding = {
			workspaceId: "ws-1",
			lane: LANE_A.lane,
			bindingId: LANE_A.bindingId,
			episodeId: "ep-a",
			taskKey: "CARD-210",
			dispatchId: bindDispatchId("CARD-210", "ep-a"),
		};
		expect(h.store.claim(aBinding, 7, NOW)).toEqual({
			outcome: "rejected",
			reason: "assignment-superseded",
		});
		// B at rev8 with ownership claims exactly once.
		const bBinding = {
			...aBinding,
			lane: LANE_B.lane,
			bindingId: LANE_B.bindingId,
			episodeId: "ep-b",
		};
		expect(h.store.claim(bBinding, 8, NOW).outcome).toBe("claimed");
	});
});
