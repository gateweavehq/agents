import { describe, expect, it } from "vitest";
import {
	type AuthoritySnapshot,
	type ClaimBinding,
	type ClaimStorage,
	DispatchClaimStore,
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

function binding(overrides: Partial<ClaimBinding> = {}): ClaimBinding {
	return {
		workspaceId: "ws-1",
		lane: "cloud-dispatcher",
		bindingId: "bind_opaque_1",
		episodeId: "episode-abc",
		taskKey: "CARD-210",
		dispatchId: "dsp_test",
		...overrides,
	};
}

function snapshot(overrides: Partial<Omit<AuthoritySnapshot, "writtenAt">> = {}) {
	return {
		taskKey: "CARD-210",
		taskRevision: REVISION,
		approvalPositive: true,
		armed: true,
		paused: false,
		approvalExpiresAt: NOW + 60_000,
		...overrides,
	};
}

/** Fresh-evidence write: evidence observed at NOW-1000, written at NOW. */
function arm(
	store: DispatchClaimStore,
	overrides: Partial<Omit<AuthoritySnapshot, "writtenAt">> = {},
) {
	const written = store.writeAuthoritySnapshot(snapshot(overrides), NOW - 1_000, NOW, 5_000);
	expect(written).toEqual({ written: true });
}

describe("DispatchClaimStore (inactive, KV-only, no migration)", () => {
	it("reserves exactly one attempt when two different eligible tasks race one episode", () => {
		const storage = fakeStorage();
		const store = new DispatchClaimStore(storage);
		arm(store);
		const first = store.claim(binding(), REVISION, NOW);
		// The racer presents its own snapshot — but consumption is per episode either way.
		store.writeAuthoritySnapshot(
			snapshot({ taskKey: "CARD-999", taskRevision: 3 }),
			NOW - 1_000,
			NOW,
			5_000,
		);
		const second = store.claim(binding({ taskKey: "CARD-999", dispatchId: "dsp_other" }), 3, NOW);

		expect(first.outcome).toBe("claimed");
		expect(second.outcome).toBe("episode-already-consumed");
		if (second.outcome === "episode-already-consumed") {
			expect(second.existing.binding.taskKey).toBe("CARD-210");
		}
		const attempts = [...storage.map.keys()].filter((k) => k.startsWith("dispatch:attempt:"));
		expect(attempts).toHaveLength(1);
	});

	it("the same task reclaiming the same episode also loses — consumption is per episode, not per task", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store);
		expect(store.claim(binding(), REVISION, NOW).outcome).toBe("claimed");
		expect(store.claim(binding(), REVISION, NOW).outcome).toBe("episode-already-consumed");
	});

	it("a different episode on the same workspace/lane/binding is a fresh binding", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store);
		expect(store.claim(binding(), REVISION, NOW).outcome).toBe("claimed");
		expect(store.claim(binding({ episodeId: "episode-def" }), REVISION, NOW).outcome).toBe(
			"claimed",
		);
	});

	it("persisted keys and receipts carry only the opaque binding ID, never a provider session ID", () => {
		const storage = fakeStorage();
		const store = new DispatchClaimStore(storage);
		arm(store);
		store.claim(binding(), REVISION, NOW);
		for (const key of storage.map.keys()) {
			expect(key).not.toContain("session");
			expect(key.startsWith("dispatch:consume:") || key.startsWith("dispatch:attempt:")).toBe(
				key.includes("bind_opaque_1"),
			);
		}
		// The binding type has no session field at all — compile-time fence.
		const b = binding();
		expect(Object.keys(b)).not.toContain("sessionId");
	});

	it("claim reads the authoritative snapshot inside the transaction: stale revision rejected", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store);
		expect(store.claim(binding(), REVISION - 1, NOW)).toEqual({
			outcome: "rejected",
			reason: "authority-revision-stale",
		});
	});

	it("claim compares the exact task: a snapshot for another task rejects", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store, { taskKey: "CARD-999" });
		expect(store.claim(binding(), REVISION, NOW)).toEqual({
			outcome: "rejected",
			reason: "authority-task-mismatch",
		});
	});

	it("pause written into the snapshot after arming rejects the claim synchronously", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store);
		arm(store, { paused: true });
		expect(store.claim(binding(), REVISION, NOW)).toEqual({
			outcome: "rejected",
			reason: "paused",
		});
	});

	it("approval revocation in the snapshot rejects; absent snapshot rejects", () => {
		const store = new DispatchClaimStore(fakeStorage());
		expect(store.claim(binding(), REVISION, NOW)).toEqual({
			outcome: "rejected",
			reason: "authority-snapshot-absent",
		});
		arm(store, { approvalPositive: false });
		expect(store.claim(binding(), REVISION, NOW)).toEqual({
			outcome: "rejected",
			reason: "approval-not-positive",
		});
	});

	it("expired approval in the snapshot rejects", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store, { approvalExpiresAt: NOW - 1 });
		expect(store.claim(binding(), REVISION, NOW)).toEqual({
			outcome: "rejected",
			reason: "approval-expired",
		});
	});

	it("stale or future external evidence never enters the snapshot", () => {
		const store = new DispatchClaimStore(fakeStorage());
		expect(store.writeAuthoritySnapshot(snapshot(), NOW - 10_000, NOW, 5_000)).toEqual({
			written: false,
			reason: "evidence-stale",
		});
		expect(store.writeAuthoritySnapshot(snapshot(), NOW + 1, NOW, 5_000)).toEqual({
			written: false,
			reason: "evidence-from-the-future",
		});
		expect(store.writeAuthoritySnapshot(snapshot(), Number.NaN, NOW, 5_000).written).toBe(false);
		// Nothing was written, so the claim finds no authority.
		expect(store.claim(binding(), REVISION, NOW)).toEqual({
			outcome: "rejected",
			reason: "authority-snapshot-absent",
		});
	});

	it("a mismatched dispatch ID cannot settle, mark ambiguous or reconcile — exact attempt identity fences every transition", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store);
		store.claim(binding(), REVISION, NOW);
		const alien = binding({ dispatchId: "dsp_alien" });
		expect(store.settle(alien, "delivered", NOW + 1)).toMatchObject({
			transition: "rejected",
			reason: "attempt-identity-mismatch",
		});
		expect(store.markAmbiguous(alien, NOW + 1)).toMatchObject({
			transition: "rejected",
			reason: "attempt-identity-mismatch",
		});
		expect(store.read(binding())?.state).toBe("attempted");
	});

	it("a delayed conflicting ack cannot erase a definitive terminal receipt", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store);
		store.claim(binding(), REVISION, NOW);
		expect(store.settle(binding(), "delivered", NOW + 1).transition).toBe("applied");
		// The conflicting 'refused' arrives late — the delivered receipt stands.
		const late = store.settle(binding(), "refused", NOW + 5_000);
		expect(late).toMatchObject({
			transition: "rejected",
			reason: "terminal-receipt-immutable:delivered",
		});
		if (late.transition === "rejected") expect(late.existing?.state).toBe("delivered");
		expect(store.read(binding())?.state).toBe("delivered");
	});

	it("a late ambiguous marker cannot erase a terminal receipt", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store);
		store.claim(binding(), REVISION, NOW);
		store.settle(binding(), "refused", NOW + 1);
		expect(store.markAmbiguous(binding(), NOW + 9_000)).toMatchObject({
			transition: "rejected",
			reason: "terminal-receipt-immutable:refused",
		});
		expect(store.read(binding())?.state).toBe("refused");
	});

	it("settle never moves out of ambiguous — only verified reconciliation may", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store);
		store.claim(binding(), REVISION, NOW);
		expect(store.markAmbiguous(binding(), NOW + 1).transition).toBe("applied");
		expect(store.settle(binding(), "delivered", NOW + 2)).toMatchObject({
			transition: "rejected",
			reason: "ambiguous-needs-verified-reconciliation",
		});
		expect(store.read(binding())?.state).toBe("ambiguous");
	});

	it("ambiguous → delivered via verified reconciliation with a receipt at/after the attempt", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store);
		store.claim(binding(), REVISION, NOW);
		store.markAmbiguous(binding(), NOW + 1);
		const result = store.settleReconciled(
			binding(),
			{ resolution: "delivered", entry: { dispatchId: "dsp_test", deliveredAt: NOW + 500 } },
			NOW + 2,
		);
		expect(result.transition).toBe("applied");
		expect(store.read(binding())?.state).toBe("delivered");
	});

	it("reconciliation rejects a receipt that predates the attempt or names another dispatch ID", () => {
		const store = new DispatchClaimStore(fakeStorage());
		arm(store);
		store.claim(binding(), REVISION, NOW);
		store.markAmbiguous(binding(), NOW + 1);
		expect(
			store.settleReconciled(
				binding(),
				{ resolution: "delivered", entry: { dispatchId: "dsp_test", deliveredAt: NOW - 1 } },
				NOW + 2,
			),
		).toMatchObject({ transition: "rejected", reason: "receipt-predates-attempt" });
		expect(
			store.settleReconciled(
				binding(),
				{ resolution: "delivered", entry: { dispatchId: "dsp_alien", deliveredAt: NOW + 1 } },
				NOW + 2,
			),
		).toMatchObject({ transition: "rejected", reason: "attempt-identity-mismatch" });
		expect(store.read(binding())?.state).toBe("ambiguous");
	});

	it("an ambiguous attempt is never released for automatic resend, even across a simulated restart", () => {
		const storage = fakeStorage();
		const first = new DispatchClaimStore(storage);
		arm(first);
		first.claim(binding(), REVISION, NOW);
		first.markAmbiguous(binding(), NOW + 1);

		// Simulated restart: a new store instance over the same durable KV.
		const restarted = new DispatchClaimStore(storage);
		expect(restarted.read(binding())?.state).toBe("ambiguous");
		expect(restarted.releaseForAutomaticResend(binding()).released).toBe(false);
		expect(restarted.claim(binding(), REVISION, NOW).outcome).toBe("episode-already-consumed");
	});
});
