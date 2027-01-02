import { describe, expect, it } from "vitest";
import {
	type AuthorityScope,
	type ClaimBinding,
	type ClaimStorage,
	DispatchClaimStore,
	type TaskAuthority,
} from "../src/dispatch-claim";

/**
 * In-memory stand-in for the Durable Object KV+transaction surface. JavaScript is
 * single-threaded and the store's closures never yield, so a plain Map inside a
 * synchronous closure has the same atomicity the real transactionSync provides.
 */
function fakeStorage(): ClaimStorage & { map: Map<string, unknown> } {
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
const REVISION = 7;
const MAX_AGE = 60_000;

function store(storage: ClaimStorage & { map: Map<string, unknown> } = fakeStorage()) {
	return { store: new DispatchClaimStore(storage, MAX_AGE), storage };
}

function binding(overrides: Partial<ClaimBinding> = {}): ClaimBinding {
	return {
		workspaceId: "ws-1",
		lane: "cloud-dispatcher",
		bindingId: "bind_opaque_1",
		episodeId: "episode-abc",
		taskKey: "CARD-210",
		taskRevision: REVISION,
		dispatchId: "dsp_test",
		dispatcherSender: "dispatcher-1",
		sessionHandle: "session-handle-1",
		...overrides,
	};
}

function scopeOf(b: ClaimBinding): AuthorityScope {
	return { workspaceId: b.workspaceId, lane: b.lane, bindingId: b.bindingId, taskKey: b.taskKey };
}

function evidence(overrides: Partial<Omit<TaskAuthority, "writtenAt">> = {}) {
	return {
		taskRevision: REVISION,
		approvalPositive: true,
		approvalExpiresAt: NOW + 60_000,
		taskState: "todo",
		ownerLane: "cloud-dispatcher",
		ownerBindingId: "bind_opaque_1",
		holds: [],
		evidenceAt: NOW - 1_000,
		...overrides,
	};
}

function lanesOf(b: ClaimBinding): { lane: string; bindingId: string }[] {
	return [{ lane: b.lane, bindingId: b.bindingId }];
}

/** Fresh evidence write plus the operator arming the lane at generation 1. */
function arm(s: DispatchClaimStore, b: ClaimBinding = binding(), generation = 1) {
	const w1 = s.writeAuthoritySnapshot(scopeOf(b), evidence(), NOW, 5_000);
	expect(w1).toEqual({ written: true });
	const w2 = s.writeOperatorReceipt(
		b.workspaceId,
		b.lane,
		{ generation, armed: true, paused: false },
		NOW,
	);
	expect(w2).toEqual({ written: true });
}

describe("DispatchClaimStore (inactive, KV-only, no migration)", () => {
	it("reserves exactly one attempt when two different eligible tasks race one episode", () => {
		const { store: s, storage } = store();
		arm(s);
		const first = s.claim(binding(), REVISION, NOW, lanesOf(binding()));
		const racer = binding({ taskKey: "CARD-999", taskRevision: 3, dispatchId: "dsp_other" });
		s.writeAuthoritySnapshot(scopeOf(racer), evidence({ taskRevision: 3 }), NOW, 5_000);
		const second = s.claim(racer, 3, NOW, lanesOf(racer));

		expect(first.outcome).toBe("claimed");
		expect(second.outcome).toBe("episode-already-consumed");
		if (second.outcome === "episode-already-consumed") {
			expect(second.existing.binding.taskKey).toBe("CARD-210");
		}
		const attempts = [...storage.map.keys()].filter((k) => k.startsWith("dispatch:attempt:"));
		expect(attempts).toHaveLength(1);
	});

	it("the same task reclaiming the same episode also loses — consumption is per episode, not per task", () => {
		const { store: s } = store();
		arm(s);
		expect(s.claim(binding(), REVISION, NOW, lanesOf(binding())).outcome).toBe("claimed");
		expect(s.claim(binding(), REVISION, NOW, lanesOf(binding())).outcome).toBe(
			"episode-already-consumed",
		);
	});

	it("a different episode is a fresh binding once its own assignment is unconsumed", () => {
		const { store: s } = store();
		arm(s);
		expect(s.claim(binding(), REVISION, NOW, lanesOf(binding())).outcome).toBe("claimed");
		// Same task and revision on a new episode: the assignment is globally consumed.
		expect(
			s.claim(
				binding({ episodeId: "episode-def" }),
				REVISION,
				NOW,
				lanesOf(binding({ episodeId: "episode-def" })),
			),
		).toEqual({
			outcome: "rejected",
			reason: "assignment-already-consumed",
		});
		// A new revision is a new assignment, so its episode binding claims fresh.
		s.writeAuthoritySnapshot(
			scopeOf(binding()),
			evidence({ taskRevision: REVISION + 1, evidenceAt: NOW }),
			NOW,
			5_000,
		);
		expect(
			s.claim(
				binding({ episodeId: "episode-def", taskRevision: REVISION + 1 }),
				REVISION + 1,
				NOW,
				lanesOf(binding({ episodeId: "episode-def" })),
			).outcome,
		).toBe("claimed");
	});

	it("persisted keys and receipts carry only the opaque binding ID, never a provider session ID", () => {
		const { store: s, storage } = store();
		arm(s);
		s.claim(binding(), REVISION, NOW, lanesOf(binding()));
		for (const key of storage.map.keys()) {
			expect(key).not.toContain("session");
		}
		// The receipt is the binding as it was claimed, and nothing beside it.
		expect(s.read(binding())).toEqual({
			binding: binding(),
			state: "attempted",
			attemptedAt: NOW,
			updatedAt: NOW,
		});
	});

	it("claim compares the exact revision inside the transaction: stale revision rejected", () => {
		const { store: s } = store();
		arm(s);
		expect(s.claim(binding(), REVISION - 1, NOW, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "authority-revision-stale",
		});
	});

	it("claim compares the exact task: evidence for another task does not arm this one", () => {
		const { store: s } = store();
		arm(s);
		expect(
			s.claim(
				binding({ taskKey: "CARD-999" }),
				REVISION,
				NOW,
				lanesOf(binding({ taskKey: "CARD-999" })),
			),
		).toEqual({
			outcome: "rejected",
			reason: "authority-snapshot-absent",
		});
	});

	it("absent operator receipt, disarmed lane and paused lane all reject", () => {
		const { store: s } = store();
		s.writeAuthoritySnapshot(scopeOf(binding()), evidence(), NOW, 5_000);
		expect(s.claim(binding(), REVISION, NOW, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "operator-receipt-absent",
		});
		s.writeOperatorReceipt(
			"ws-1",
			"cloud-dispatcher",
			{ generation: 1, armed: false, paused: false },
			NOW,
		);
		expect(s.claim(binding(), REVISION, NOW, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "not-armed",
		});
		s.writeOperatorReceipt(
			"ws-1",
			"cloud-dispatcher",
			{ generation: 2, armed: true, paused: true },
			NOW,
		);
		expect(s.claim(binding(), REVISION, NOW, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "paused",
		});
	});

	it("approval revocation and expiry in the evidence reject; absent evidence rejects", () => {
		const { store: s } = store();
		s.writeOperatorReceipt(
			"ws-1",
			"cloud-dispatcher",
			{ generation: 1, armed: true, paused: false },
			NOW,
		);
		expect(s.claim(binding(), REVISION, NOW, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "authority-snapshot-absent",
		});
		s.writeAuthoritySnapshot(scopeOf(binding()), evidence({ approvalPositive: false }), NOW, 5_000);
		expect(s.claim(binding(), REVISION, NOW, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "approval-not-positive",
		});
	});

	it("persisted evidence freshness is rechecked at claim: aged-out evidence rejects", () => {
		const { store: s } = store();
		// Long-lived approval so the freshness bound, not the expiry, decides.
		s.writeAuthoritySnapshot(
			scopeOf(binding()),
			evidence({ approvalExpiresAt: NOW + 600_000, evidenceAt: NOW }),
			NOW,
			5_000,
		);
		s.writeOperatorReceipt(
			"ws-1",
			"cloud-dispatcher",
			{ generation: 1, armed: true, paused: false },
			NOW,
		);
		// Evidence observed at NOW-1000; claim at NOW+MAX_AGE+1 is beyond the age bound.
		expect(s.claim(binding(), REVISION, NOW + MAX_AGE + 1, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "evidence-aged-out",
		});
		// Within the bound it still claims.
		expect(s.claim(binding(), REVISION, NOW + MAX_AGE - 1, lanesOf(binding())).outcome).toBe(
			"claimed",
		);
	});

	it("two independent lanes hold independent authorities — one lane's evidence never overwrites the other's", () => {
		const { store: s } = store();
		const laneA = binding({ lane: "lane-a", taskKey: "CARD-210" });
		const laneB = binding({
			lane: "lane-b",
			taskKey: "CARD-999",
			taskRevision: 3,
			dispatchId: "dsp_b",
		});
		s.writeAuthoritySnapshot(scopeOf(laneA), evidence({ ownerLane: "lane-a" }), NOW, 5_000);
		s.writeAuthoritySnapshot(
			scopeOf(laneB),
			evidence({ taskRevision: 3, approvalPositive: false, ownerLane: "lane-b" }),
			NOW,
			5_000,
		);
		s.writeOperatorReceipt("ws-1", "lane-a", { generation: 1, armed: true, paused: false }, NOW);
		s.writeOperatorReceipt("ws-1", "lane-b", { generation: 1, armed: true, paused: false }, NOW);

		// Lane B's revocation does not touch lane A's positive evidence.
		expect(s.claim(laneA, REVISION, NOW, lanesOf(laneA)).outcome).toBe("claimed");
		// Lane B's own evidence is negative.
		expect(s.claim(laneB, 3, NOW, lanesOf(laneB))).toEqual({
			outcome: "rejected",
			reason: "approval-not-positive",
		});
		// Pausing lane A leaves lane B's operator receipt untouched.
		s.writeOperatorReceipt("ws-1", "lane-a", { generation: 2, armed: true, paused: true }, NOW);
		expect(
			s.claim(
				binding({ lane: "lane-a", episodeId: "ep-2" }),
				REVISION,
				NOW,
				lanesOf(binding({ lane: "lane-a", episodeId: "ep-2" })),
			),
		).toEqual({
			outcome: "rejected",
			reason: "paused",
		});
	});

	it("a delayed older evidence write cannot undo a newer revocation", () => {
		const { store: s } = store();
		arm(s);
		// Newer evidence: approval revoked, observed at NOW.
		s.writeAuthoritySnapshot(
			scopeOf(binding()),
			evidence({ approvalPositive: false, evidenceAt: NOW }),
			NOW,
			5_000,
		);
		// A delayed older poll (positive, observed earlier) is refused; since its
		// authority conflicts with the newer revocation, the refusal fails closed.
		expect(
			s.writeAuthoritySnapshot(
				scopeOf(binding()),
				evidence({ evidenceAt: NOW - 2_000 }),
				NOW + 1,
				5_000,
			),
		).toEqual({ written: false, reason: "evidence-conflict" });
		expect(s.claim(binding(), REVISION, NOW + 1, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "approval-not-positive",
		});
	});

	it("same-time evidence must advance the revision to be accepted", () => {
		const { store: s } = store();
		arm(s);
		expect(
			s.writeAuthoritySnapshot(
				scopeOf(binding()),
				evidence({ taskRevision: REVISION }),
				NOW + 1,
				5_000,
			),
		).toEqual({ written: false, reason: "evidence-not-newer" });
		expect(
			s.writeAuthoritySnapshot(
				scopeOf(binding()),
				evidence({ taskRevision: REVISION + 1 }),
				NOW + 1,
				5_000,
			),
		).toEqual({ written: true });
	});

	it("a delayed write after pause can never re-arm: operator generations are strictly increasing", () => {
		const { store: s } = store();
		arm(s);
		// Operator pauses at generation 2.
		s.writeOperatorReceipt(
			"ws-1",
			"cloud-dispatcher",
			{ generation: 2, armed: true, paused: true },
			NOW,
		);
		expect(s.claim(binding(), REVISION, NOW, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "paused",
		});
		// A delayed, older generation-1 'armed, not paused' receipt arrives late — refused.
		expect(
			s.writeOperatorReceipt(
				"ws-1",
				"cloud-dispatcher",
				{ generation: 1, armed: true, paused: false },
				NOW + 1,
			),
		).toEqual({ written: false, reason: "generation-not-newer" });
		expect(
			s.writeOperatorReceipt(
				"ws-1",
				"cloud-dispatcher",
				{ generation: 2, armed: true, paused: false },
				NOW + 1,
			),
		).toEqual({ written: false, reason: "generation-not-newer" });
		expect(s.claim(binding(), REVISION, NOW + 1, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "paused",
		});
		// Evidence polls cannot touch the operator receipt at all: no method accepts both.
		s.writeAuthoritySnapshot(scopeOf(binding()), evidence({ evidenceAt: NOW + 1 }), NOW + 2, 5_000);
		expect(s.claim(binding(), REVISION, NOW + 2, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "paused",
		});
	});

	it("stale or future external evidence never enters the store", () => {
		const { store: s } = store();
		expect(
			s.writeAuthoritySnapshot(
				scopeOf(binding()),
				evidence({ evidenceAt: NOW - 10_000 }),
				NOW,
				5_000,
			),
		).toEqual({ written: false, reason: "evidence-stale" });
		expect(
			s.writeAuthoritySnapshot(scopeOf(binding()), evidence({ evidenceAt: NOW + 1 }), NOW, 5_000),
		).toEqual({
			written: false,
			reason: "evidence-from-the-future",
		});
		expect(
			s.writeAuthoritySnapshot(scopeOf(binding()), evidence({ evidenceAt: Number.NaN }), NOW, 5_000)
				.written,
		).toBe(false);
	});

	it("a mismatched dispatch ID cannot settle, mark ambiguous or reconcile — exact attempt identity fences every transition", () => {
		const { store: s } = store();
		arm(s);
		s.claim(binding(), REVISION, NOW, lanesOf(binding()));
		const alien = binding({ dispatchId: "dsp_alien" });
		expect(s.settle(alien, "delivered", NOW + 1)).toMatchObject({
			transition: "rejected",
			reason: "attempt-identity-mismatch",
		});
		expect(s.markAmbiguous(alien, NOW + 1)).toMatchObject({
			transition: "rejected",
			reason: "attempt-identity-mismatch",
		});
		expect(s.read(binding())?.state).toBe("attempted");
	});

	it("a delayed conflicting ack cannot erase a definitive terminal receipt", () => {
		const { store: s } = store();
		arm(s);
		s.claim(binding(), REVISION, NOW, lanesOf(binding()));
		expect(s.settle(binding(), "delivered", NOW + 1).transition).toBe("applied");
		const late = s.settle(binding(), "refused", NOW + 5_000);
		expect(late).toMatchObject({
			transition: "rejected",
			reason: "terminal-receipt-immutable:delivered",
		});
		if (late.transition === "rejected") expect(late.existing?.state).toBe("delivered");
		expect(s.read(binding())?.state).toBe("delivered");
	});

	it("a late ambiguous marker cannot erase a terminal receipt", () => {
		const { store: s } = store();
		arm(s);
		s.claim(binding(), REVISION, NOW, lanesOf(binding()));
		s.settle(binding(), "refused", NOW + 1);
		expect(s.markAmbiguous(binding(), NOW + 9_000)).toMatchObject({
			transition: "rejected",
			reason: "terminal-receipt-immutable:refused",
		});
		expect(s.read(binding())?.state).toBe("refused");
	});

	it("settle never moves out of ambiguous — only verified reconciliation may", () => {
		const { store: s } = store();
		arm(s);
		s.claim(binding(), REVISION, NOW, lanesOf(binding()));
		expect(s.markAmbiguous(binding(), NOW + 1).transition).toBe("applied");
		expect(s.settle(binding(), "delivered", NOW + 2)).toMatchObject({
			transition: "rejected",
			reason: "ambiguous-needs-verified-reconciliation",
		});
		expect(s.read(binding())?.state).toBe("ambiguous");
	});

	it("ambiguous → delivered only via reconcileAndSettle deriving everything from the stored attempt", () => {
		const { store: s } = store();
		arm(s);
		s.claim(binding(), REVISION, NOW, lanesOf(binding()));
		s.markAmbiguous(binding(), NOW + 1);
		const lookup = {
			workspaceId: "ws-1",
			lane: "cloud-dispatcher",
			bindingId: "bind_opaque_1",
			episodeId: "episode-abc",
			taskKey: "CARD-210",
		};
		const receipt = {
			dispatchId: "dsp_test",
			deliveredAt: NOW + 500,
			sender: "dispatcher-1",
			sessionId: "session-handle-1",
		};
		const result = s.reconcileAndSettle(
			lookup,
			{ fromTrustedProviderRead: true, entries: [receipt] },
			NOW + 2,
		);
		expect(result.transition).toBe("applied");
		expect(s.read(binding())?.state).toBe("delivered");
	});

	it("reconcileAndSettle rejects predated, crossed or untrusted receipts — and there is no other delivery path", () => {
		const lookup = {
			workspaceId: "ws-1",
			lane: "cloud-dispatcher",
			bindingId: "bind_opaque_1",
			episodeId: "episode-abc",
			taskKey: "CARD-210",
		};
		const good = {
			dispatchId: "dsp_test",
			deliveredAt: NOW + 500,
			sender: "dispatcher-1",
			sessionId: "session-handle-1",
		};
		for (const entry of [
			{ ...good, deliveredAt: NOW - 1 }, // predates the attempt
			{ ...good, sender: "dispatcher-2" }, // crossed sender
			{ ...good, sessionId: "handle-other" }, // crossed session
			{ ...good, dispatchId: "dsp_alien" }, // another dispatch ID
		]) {
			const { store: s } = store();
			arm(s);
			s.claim(binding(), REVISION, NOW, lanesOf(binding()));
			s.markAmbiguous(binding(), NOW + 1);
			expect(
				s.reconcileAndSettle(lookup, { fromTrustedProviderRead: true, entries: [entry] }, NOW + 2),
			).toMatchObject({ transition: "rejected", reason: "not-found-hold" });
			expect(s.read(binding())?.state).toBe("ambiguous");
		}
		// An attempted-positive control: the genuine receipt does settle.
		const { store: control } = store();
		arm(control);
		control.claim(binding(), REVISION, NOW, lanesOf(binding()));
		control.markAmbiguous(binding(), NOW + 1);
		expect(
			control.reconcileAndSettle(
				lookup,
				{ fromTrustedProviderRead: true, entries: [good] },
				NOW + 2,
			).transition,
		).toBe("applied");
	});

	it("an ambiguous attempt is never released for automatic resend, even across a simulated restart", () => {
		const { store: first, storage } = store();
		arm(first);
		first.claim(binding(), REVISION, NOW, lanesOf(binding()));
		first.markAmbiguous(binding(), NOW + 1);

		// Simulated restart: a new store instance over the same durable KV.
		const restarted = new DispatchClaimStore(storage, MAX_AGE);
		expect(restarted.read(binding())?.state).toBe("ambiguous");
		expect(restarted.releaseForAutomaticResend(binding()).released).toBe(false);
		expect(restarted.claim(binding(), REVISION, NOW, lanesOf(binding())).outcome).toBe(
			"episode-already-consumed",
		);
	});

	it("task state is authority: same-time disagreement conflicts and the freshest completion blocks a claim", () => {
		const { store: s } = store();
		const scope = scopeOf(binding());
		expect(s.writeAuthoritySnapshot(scope, evidence({ taskState: "done" }), NOW, 5_000)).toEqual({
			written: true,
		});
		expect(s.writeAuthoritySnapshot(scope, evidence({ taskState: "todo" }), NOW, 5_000)).toEqual({
			written: false,
			reason: "evidence-conflict",
		});

		const { store: fresh } = store();
		expect(
			fresh.writeAuthoritySnapshot(
				scope,
				evidence({ taskState: "todo", evidenceAt: NOW - 2_000 }),
				NOW,
				5_000,
			),
		).toEqual({ written: true });
		expect(
			fresh.writeAuthoritySnapshot(
				scope,
				evidence({ taskState: "done", evidenceAt: NOW - 1_000 }),
				NOW,
				5_000,
			),
		).toEqual({ written: true });
		expect(
			fresh.writeOperatorReceipt(
				"ws-1",
				"cloud-dispatcher",
				{ generation: 1, armed: true, paused: false },
				NOW,
			),
		).toEqual({ written: true });
		expect(fresh.claim(binding(), REVISION, NOW, lanesOf(binding()))).toEqual({
			outcome: "rejected",
			reason: "task-state-not-actionable",
		});
	});

	it("a newer cross-lane revocation for the same task/revision/owner supersedes this lane's approval", () => {
		const { store: s } = store();
		const laneA = binding();
		const laneB = binding({
			lane: "lane-b",
			bindingId: "bind_other",
			episodeId: "ep-other",
			dispatchId: "dsp_b",
		});
		expect(
			s.writeAuthoritySnapshot(scopeOf(laneA), evidence({ evidenceAt: NOW - 2_000 }), NOW, 5_000),
		).toEqual({ written: true });
		expect(
			s.writeAuthoritySnapshot(
				scopeOf(laneB),
				evidence({
					approvalPositive: false,
					ownerLane: laneA.lane,
					ownerBindingId: laneA.bindingId,
					evidenceAt: NOW - 1_000,
				}),
				NOW,
				5_000,
			),
		).toEqual({ written: true });
		expect(
			s.writeOperatorReceipt(
				laneA.workspaceId,
				laneA.lane,
				{ generation: 1, armed: true, paused: false },
				NOW,
			),
		).toEqual({ written: true });
		expect(
			s.claim(laneA, REVISION, NOW, [
				{ lane: laneA.lane, bindingId: laneA.bindingId },
				{ lane: laneB.lane, bindingId: laneB.bindingId },
			]),
		).toEqual({ outcome: "rejected", reason: "approval-superseded" });
	});

	it("a lower Track revision is refused even when its stale observation has a later read clock", () => {
		const { store: s } = store();
		arm(s);
		// Newer evidence at revision 8.
		s.writeAuthoritySnapshot(
			scopeOf(binding()),
			evidence({ taskRevision: REVISION + 1, evidenceAt: NOW }),
			NOW,
			5_000,
		);
		// A delayed poll carrying the older revision 7 but a NEWER read time must not downgrade.
		const stale = s.writeAuthoritySnapshot(
			scopeOf(binding()),
			evidence({ taskRevision: REVISION, evidenceAt: NOW + 500 }),
			NOW + 600,
			5_000,
		);
		expect(stale).toEqual({ written: false, reason: "revision-regression" });
		// The revision-8 evidence still stands.
		expect(
			s.claim(binding({ taskRevision: REVISION + 1 }), REVISION + 1, NOW + 600, lanesOf(binding()))
				.outcome,
		).toBe("claimed");
	});

	it("the exact Track assignment is consumed globally across lanes: one valid dispatch per task/revision", () => {
		const { store: s } = store();
		arm(s);
		expect(s.claim(binding(), REVISION, NOW, lanesOf(binding())).outcome).toBe("claimed");
		// Another lane, another binding, another episode — same workspace task/revision.
		const otherLane = binding({
			lane: "lane-b",
			bindingId: "bind_other",
			episodeId: "ep-other",
			dispatchId: "dsp_b",
		});
		// The second lane's evidence must be strictly newer: an exact-timestamp tie
		// naming another owner is a conflict and never lands at all.
		s.writeAuthoritySnapshot(
			scopeOf(otherLane),
			evidence({ ownerLane: "lane-b", ownerBindingId: "bind_other", evidenceAt: NOW - 500 }),
			NOW,
			5_000,
		);
		s.writeOperatorReceipt("ws-1", "lane-b", { generation: 1, armed: true, paused: false }, NOW);
		expect(s.claim(otherLane, REVISION, NOW, lanesOf(otherLane))).toEqual({
			outcome: "rejected",
			reason: "assignment-already-consumed",
		});
		// A different revision of the same task is a different assignment.
		s.writeAuthoritySnapshot(
			scopeOf(otherLane),
			evidence({
				taskRevision: REVISION + 1,
				evidenceAt: NOW,
				ownerLane: "lane-b",
				ownerBindingId: "bind_other",
			}),
			NOW,
			5_000,
		);
		expect(
			s.claim({ ...otherLane, taskRevision: REVISION + 1 }, REVISION + 1, NOW, lanesOf(otherLane))
				.outcome,
		).toBe("claimed");
	});

	it("a positively preapproved standby claims only for a fresh fully-read worker-authored BLOCKED", () => {
		const { store: s } = store();
		const standbyBinding = binding({ taskKey: "CARD-300", episodeId: "ep-standby" });
		const workerBlocked = {
			primaryTaskKey: "CARD-210",
			primaryEpisodeId: "ep-standby",
			blockedBy: "worker-authored" as const,
			scanComplete: true,
			preapprovedPositive: true,
		};
		s.writeAuthoritySnapshot(
			scopeOf(standbyBinding),
			evidence({ standby: workerBlocked }),
			NOW,
			5_000,
		);
		s.writeOperatorReceipt(
			"ws-1",
			"cloud-dispatcher",
			{ generation: 1, armed: true, paused: false },
			NOW,
		);
		expect(s.claim(standbyBinding, REVISION, NOW, lanesOf(standbyBinding)).outcome).toBe("claimed");
	});

	it("provider-blocked, policy-blocked, unknown or incomplete-scan standby never qualifies", () => {
		for (const bad of [
			{ blockedBy: "provider" as const, scanComplete: true, preapprovedPositive: true },
			{ blockedBy: "policy" as const, scanComplete: true, preapprovedPositive: true },
			{ blockedBy: "unknown" as const, scanComplete: true, preapprovedPositive: true },
			{ blockedBy: "worker-authored" as const, scanComplete: false, preapprovedPositive: true },
			{ blockedBy: "worker-authored" as const, scanComplete: true, preapprovedPositive: false },
		]) {
			const { store: s } = store();
			const standbyBinding = binding({ taskKey: "CARD-300" });
			s.writeAuthoritySnapshot(
				scopeOf(standbyBinding),
				evidence({
					standby: { primaryTaskKey: "CARD-210", primaryEpisodeId: "episode-abc", ...bad },
				}),
				NOW,
				5_000,
			);
			s.writeOperatorReceipt(
				"ws-1",
				"cloud-dispatcher",
				{ generation: 1, armed: true, paused: false },
				NOW,
			);
			expect(s.claim(standbyBinding, REVISION, NOW, lanesOf(standbyBinding))).toEqual({
				outcome: "rejected",
				reason: "standby-not-eligible",
			});
		}
	});

	it("crossed lookup identities find no attempt — scope is derived from the stored record, never supplied", () => {
		const { store: s } = store();
		arm(s);
		s.claim(binding(), REVISION, NOW, lanesOf(binding()));
		s.markAmbiguous(binding(), NOW + 1);
		const lookup = {
			workspaceId: "ws-1",
			lane: "cloud-dispatcher",
			bindingId: "bind_opaque_1",
			episodeId: "episode-abc",
			taskKey: "CARD-210",
		};
		const receipt = {
			dispatchId: "dsp_test",
			deliveredAt: NOW + 500,
			sender: "dispatcher-1",
			sessionId: "session-handle-1",
		};
		const history = { fromTrustedProviderRead: true as const, entries: [receipt] };
		// Every crossed identity misses the single stored attempt entirely.
		for (const crossed of [
			{ ...lookup, lane: "lane-b" },
			{ ...lookup, bindingId: "bind_other" },
			{ ...lookup, episodeId: "ep-other" },
			{ ...lookup, workspaceId: "ws-2" },
		]) {
			expect(s.reconcileAndSettle(crossed, history, NOW + 2)).toMatchObject({
				transition: "rejected",
				reason: "attempt-absent",
			});
		}
		expect(s.read(binding())?.state).toBe("ambiguous");
		// The exact lookup settles through the derived expectations.
		expect(s.reconcileAndSettle(lookup, history, NOW + 2).transition).toBe("applied");
		expect(s.read(binding())?.state).toBe("delivered");
	});

	describe("conflicting evidence fails closed", () => {
		it("accepts a byte-identical duplicate as evidence-not-newer but refuses any authority conflict", () => {
			const { store: s } = store();
			const lane = binding();
			const scope = scopeOf(lane);
			const snap = evidence({ evidenceAt: NOW - 100 });
			expect(s.writeAuthoritySnapshot(scope, snap, NOW, 5_000)).toEqual({ written: true });
			// identical re-write: harmless duplicate
			expect(s.writeAuthoritySnapshot(scope, snap, NOW, 5_000)).toEqual({
				written: false,
				reason: "evidence-not-newer",
			});
			// An older replay with identical authority fields is not an exact duplicate:
			// it is non-advancing evidence and cannot be used as a successful ingestion.
			expect(
				s.writeAuthoritySnapshot(scope, { ...snap, evidenceAt: NOW - 200 }, NOW, 5_000),
			).toEqual({ written: false, reason: "evidence-conflict" });
			// same task, same revision, same timestamp - but the holds changed empty->incident
			expect(
				s.writeAuthoritySnapshot(scope, { ...snap, holds: ["incident-response"] }, NOW, 5_000),
			).toEqual({ written: false, reason: "evidence-conflict" });
			// and an owner flip at the same timestamp is a conflict too
			expect(
				s.writeAuthoritySnapshot(scope, { ...snap, ownerLane: "other-lane" }, NOW, 5_000),
			).toEqual({ written: false, reason: "evidence-conflict" });
		});

		it("a refused lane-holds-conflict writes nothing: repeating the incident stays a conflict", () => {
			const { store: s, storage } = store();
			const lane = binding();
			const taskA = scopeOf(lane);
			const taskB = { ...taskA, taskKey: "CARD-999" };
			expect(
				s.writeAuthoritySnapshot(taskA, evidence({ holds: [], evidenceAt: NOW - 500 }), NOW, 5_000),
			).toEqual({ written: true });
			// First incident write at the same timestamp: refused as a conflict.
			expect(
				s.writeAuthoritySnapshot(
					taskB,
					evidence({ holds: ["incident-response"], evidenceAt: NOW - 500 }),
					NOW,
					5_000,
				),
			).toEqual({ written: false, reason: "lane-holds-conflict" });
			// Nothing of it may have landed: no task key, no mirror change. Before the
			// atomicity fix the task key was already written when the conflict was found,
			// and a repeat of the same incident passed as a harmless duplicate.
			const keys = [...storage.map.keys()];
			expect(keys.some((key) => key.includes("CARD-999"))).toBe(false);
			expect(
				s.writeAuthoritySnapshot(
					taskB,
					evidence({ holds: ["incident-response"], evidenceAt: NOW - 500 }),
					NOW,
					5_000,
				),
			).toEqual({ written: false, reason: "lane-holds-conflict" });
		});
		it("two lanes writing the same task at the same revision and timestamp with conflicting owners conflict atomically", () => {
			const { store: s, storage } = store();
			const laneA = binding({ lane: "lane-a", bindingId: "bind_a" });
			const laneB = binding({ lane: "lane-b", bindingId: "bind_b", dispatchId: "dsp_b" });
			const scopeA = scopeOf(laneA);
			const scopeB = { ...scopeOf(laneB), taskKey: scopeA.taskKey };
			// Both lanes hold evidence for the same task at the same revision, written
			// at the very same evidence timestamp — but each names itself the owner.
			expect(
				s.writeAuthoritySnapshot(
					scopeA,
					evidence({ ownerLane: "lane-a", ownerBindingId: "bind_a", evidenceAt: NOW - 500 }),
					NOW,
					5_000,
				),
			).toEqual({ written: true });
			expect(
				s.writeAuthoritySnapshot(
					scopeB,
					evidence({ ownerLane: "lane-b", ownerBindingId: "bind_b", evidenceAt: NOW - 500 }),
					NOW,
					5_000,
				),
			).toEqual({ written: false, reason: "assignment-conflict" });
			// Nothing of the conflicting write may have landed: no task authority for
			// lane B's binding on this task, no mirror write under lane B.
			const keys = [...storage.map.keys()];
			expect(keys.some((key) => key.includes("bind_b"))).toBe(false);
			// Repeating the second lane's write stays a conflict — never a silent
			// duplicate acceptance — and reversing the write order conflicts just the
			// same, so ownership never depends on which lane wrote last.
			expect(
				s.writeAuthoritySnapshot(
					scopeB,
					evidence({ ownerLane: "lane-b", ownerBindingId: "bind_b", evidenceAt: NOW - 500 }),
					NOW,
					5_000,
				),
			).toEqual({ written: false, reason: "assignment-conflict" });
			// A strictly newer timestamp naming another owner is a legitimate
			// reassignment, though: it advances the latest record.
			expect(
				s.writeAuthoritySnapshot(
					scopeB,
					evidence({ ownerLane: "lane-b", ownerBindingId: "bind_b", evidenceAt: NOW - 100 }),
					NOW,
					5_000,
				),
			).toEqual({ written: true });
			const latest = storage.map.get(`dispatch:latest:ws-1:${scopeA.taskKey}`) as
				| { ownerLane: string }
				| undefined;
			expect(latest?.ownerLane).toBe("lane-b");
		});
		it("an equal-time incident from another task on the same lane is a lane-wide conflict, not an overwrite", () => {
			const { store: s } = store();
			const lane = binding();
			const taskA = scopeOf(lane);
			const taskB = { ...taskA, taskKey: "CARD-999" };
			// task A on the lane: empty holds at T
			expect(
				s.writeAuthoritySnapshot(taskA, evidence({ holds: [], evidenceAt: NOW - 500 }), NOW, 5_000),
			).toEqual({ written: true });
			// task B on the same lane (the lane moved on): incident hold at the very same timestamp.
			// There is no ordering to decide which one is true - the write is refused.
			expect(
				s.writeAuthoritySnapshot(
					taskB,
					evidence({ holds: ["incident-response"], evidenceAt: NOW - 500 }),
					NOW,
					5_000,
				),
			).toEqual({ written: false, reason: "lane-holds-conflict" });
		});
	});
	it("a delayed older empty poll cannot erase a newer incident hold on the same lane", () => {
		const { store: s } = store();
		const lane = binding();
		// Newer evidence for task B carries an active incident hold.
		const taskB = { ...scopeOf(lane), taskKey: "CARD-999" };
		expect(
			s.writeAuthoritySnapshot(
				taskB,
				evidence({ holds: ["incident-response"], evidenceAt: NOW - 500 }),
				NOW,
				5_000,
			),
		).toEqual({ written: true });
		// A delayed older poll about task A carries no holds; per-task ordering accepts it,
		// but the lane-wide mirror must keep the newer hold.
		expect(
			s.writeAuthoritySnapshot(
				scopeOf(lane),
				evidence({ holds: [], evidenceAt: NOW - 2_000 }),
				NOW,
				5_000,
			),
		).toEqual({ written: true });
		s.writeOperatorReceipt("ws-1", lane.lane, { generation: 1, armed: true, paused: false }, NOW);
		expect(s.claim(lane, REVISION, NOW, lanesOf(lane))).toEqual({
			outcome: "rejected",
			reason: "lane-holds-active:cloud-dispatcher",
		});
		// Only strictly newer empty evidence may clear it.
		expect(
			s.writeAuthoritySnapshot(
				scopeOf(lane),
				evidence({ holds: [], evidenceAt: NOW - 100 }),
				NOW,
				5_000,
			),
		).toEqual({ written: true });
		expect(s.claim(binding({ episodeId: "ep-fresh" }), REVISION, NOW, lanesOf(lane)).outcome).toBe(
			"claimed",
		);
	});
});

describe("writeAuthoritySnapshotBatch", () => {
	const laneB = (overrides: Partial<ClaimBinding> = {}): ClaimBinding =>
		binding({ lane: "lane-two", bindingId: "bind_opaque_2", taskKey: "TRK-2", ...overrides });

	function snapshotOf(s: { map: Map<string, unknown> }) {
		return JSON.stringify([...s.map.keys()].sort().map((k) => [k, s.map.get(k)]));
	}

	it("writes every lane atomically when all validate", () => {
		const { store: s, storage } = store();
		const a = binding();
		const b = laneB();
		const result = s.writeAuthoritySnapshotBatch(
			[
				{ scope: scopeOf(a), snapshot: evidence() },
				{ scope: scopeOf(b), snapshot: evidence() },
			],
			NOW,
			5_000,
		);
		expect(result.written).toBe(true);
		if (result.written) {
			expect(result.lanes.map((lane) => lane.outcome)).toEqual(["written", "written"]);
		}
		// Both lanes' authority, mirror and latest keys are present after one batch.
		const keys = [...storage.map.keys()];
		expect(keys.some((k) => k.includes("lane-two"))).toBe(true);
		expect(keys.some((k) => k.startsWith("dispatch:latest:"))).toBe(true);
	});

	it("refuses the whole batch when the second lane conflicts with newer durable authority — nothing mutates", () => {
		const { store: s, storage } = store();
		const a = binding();
		const b = laneB();
		// Durable authority for lane B already advanced past what the batch carries.
		expect(
			s.writeAuthoritySnapshot(
				scopeOf(b),
				evidence({ evidenceAt: NOW - 500, approvalExpiresAt: NOW + 90_000 }),
				NOW,
				5_000,
			),
		).toEqual({ written: true });
		const before = snapshotOf(storage);
		const result = s.writeAuthoritySnapshotBatch(
			[
				// Lane A is perfectly valid — it must still not advance.
				{ scope: scopeOf(a), snapshot: evidence() },
				// Lane B conflicts: same revision, older evidence clock, different content.
				{
					scope: scopeOf(b),
					snapshot: evidence({ evidenceAt: NOW - 1_000, approvalExpiresAt: NOW + 60_000 }),
				},
			],
			NOW,
			5_000,
		);
		expect(result).toEqual({ written: false, reason: "evidence-conflict" });
		// Complete KV before/after: task authority, latest assignment and lane hold
		// mirrors — the denied batch mutated none of them, lane A included.
		expect(snapshotOf(storage)).toEqual(before);
	});

	it("tolerates a byte-identical duplicate lane while writing the fresh one", () => {
		const { store: s } = store();
		const a = binding();
		const b = laneB();
		// Lane A's exact evidence is already durable.
		expect(s.writeAuthoritySnapshot(scopeOf(a), evidence(), NOW, 5_000)).toEqual({
			written: true,
		});
		const result = s.writeAuthoritySnapshotBatch(
			[
				{ scope: scopeOf(a), snapshot: evidence() },
				{ scope: scopeOf(b), snapshot: evidence() },
			],
			NOW,
			5_000,
		);
		expect(result.written).toBe(true);
		if (result.written) {
			expect(result.lanes.map((lane) => lane.outcome)).toEqual(["evidence-not-newer", "written"]);
		}
	});

	it("refuses stale evidence in any lane before anything is written", () => {
		const { store: s, storage } = store();
		const before = snapshotOf(storage);
		const result = s.writeAuthoritySnapshotBatch(
			[
				{ scope: scopeOf(binding()), snapshot: evidence() },
				{ scope: scopeOf(laneB()), snapshot: evidence({ evidenceAt: NOW - 60_000 }) },
			],
			NOW,
			5_000,
		);
		expect(result).toEqual({ written: false, reason: "evidence-stale" });
		expect(snapshotOf(storage)).toEqual(before);
	});

	it("a storage failure during the flush propagates and — with real transaction semantics — persists nothing", () => {
		// A rollback-faithful stand-in: transactionSync snapshots the map and restores it
		// when the closure throws, exactly as the Durable Object runtime does.
		const base = fakeStorage();
		const rollbackStorage: ClaimStorage & { map: Map<string, unknown> } = {
			map: base.map,
			kv: base.kv,
			transactionSync<T>(closure: () => T): T {
				const snapshot = new Map(base.map);
				try {
					return closure();
				} catch (error) {
					base.map.clear();
					for (const [key, value] of snapshot) base.map.set(key, value);
					throw error;
				}
			},
		};
		// The flush's second put fails: lane A's authority key is already staged first.
		const originalPut = rollbackStorage.kv.put;
		let puts = 0;
		rollbackStorage.kv = {
			...rollbackStorage.kv,
			put: (key: string, value: unknown) => {
				puts += 1;
				if (puts === 2) throw new Error("synthetic storage fault");
				originalPut(key, value);
			},
		};
		const s = new DispatchClaimStore(rollbackStorage, MAX_AGE);
		const before = snapshotOf(rollbackStorage);
		expect(() =>
			s.writeAuthoritySnapshotBatch(
				[
					{ scope: scopeOf(binding()), snapshot: evidence() },
					{ scope: scopeOf(laneB()), snapshot: evidence() },
				],
				NOW,
				5_000,
			),
		).toThrow("synthetic storage fault");
		expect(snapshotOf(rollbackStorage)).toEqual(before);
	});

	it("validates a later batch lane against the batch's own earlier writes, not just durable state", () => {
		const { store: s, storage } = store();
		// Two lanes on the SAME task at the same revision and timestamp disagreeing about
		// the owner: the second is validated against the first's staged latest assignment
		// and the batch refuses before anything persists.
		const a = binding();
		const b = laneB({ taskKey: a.taskKey });
		const before = snapshotOf(storage);
		const result = s.writeAuthoritySnapshotBatch(
			[
				{ scope: scopeOf(a), snapshot: evidence() },
				{
					scope: scopeOf(b),
					snapshot: evidence({ ownerLane: "lane-two", ownerBindingId: "bind_opaque_2" }),
				},
			],
			NOW,
			5_000,
		);
		expect(result).toEqual({ written: false, reason: "assignment-conflict" });
		expect(snapshotOf(storage)).toEqual(before);
	});
});
