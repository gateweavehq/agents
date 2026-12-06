import { describe, expect, it } from "vitest";
import {
	type ClaimBinding,
	type ClaimRevalidation,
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

function binding(overrides: Partial<ClaimBinding> = {}): ClaimBinding {
	return {
		workspaceId: "ws-1",
		lane: "cloud-dispatcher",
		sessionId: "session-free-1",
		episodeId: "episode-abc",
		taskKey: "CARD-210",
		dispatchId: "dsp_test",
		...overrides,
	};
}

function revalidation(overrides: Partial<ClaimRevalidation> = {}): ClaimRevalidation {
	return {
		approvalPositive: true,
		paused: false,
		approvalExpiresAt: NOW + 60_000,
		now: NOW,
		...overrides,
	};
}

describe("DispatchClaimStore (inactive, KV-only, no migration)", () => {
	it("reserves exactly one attempt when two different eligible tasks race one episode", () => {
		const storage = fakeStorage();
		const store = new DispatchClaimStore(storage);
		const first = store.claim(binding(), revalidation());
		const second = store.claim(
			binding({ taskKey: "CARD-999", dispatchId: "dsp_other" }),
			revalidation(),
		);

		expect(first.outcome).toBe("claimed");
		expect(second.outcome).toBe("episode-already-consumed");
		if (second.outcome === "episode-already-consumed") {
			expect(second.existing.binding.taskKey).toBe("CARD-210");
		}
		// Exactly one attempt record exists: the loser's write never happened.
		const attempts = [...storage.map.keys()].filter((k) => k.startsWith("dispatch:attempt:"));
		expect(attempts).toHaveLength(1);
	});

	it("the same task reclaiming the same episode also loses — consumption is per episode, not per task", () => {
		const store = new DispatchClaimStore(fakeStorage());
		expect(store.claim(binding(), revalidation()).outcome).toBe("claimed");
		expect(store.claim(binding(), revalidation()).outcome).toBe("episode-already-consumed");
	});

	it("a different episode on the same workspace/lane/session is a fresh binding", () => {
		const store = new DispatchClaimStore(fakeStorage());
		expect(store.claim(binding(), revalidation()).outcome).toBe("claimed");
		expect(store.claim(binding({ episodeId: "episode-def" }), revalidation()).outcome).toBe(
			"claimed",
		);
	});

	it("rejects at claim time when approval is not positive, and writes nothing", () => {
		const storage = fakeStorage();
		const store = new DispatchClaimStore(storage);
		const result = store.claim(binding(), revalidation({ approvalPositive: false }));
		expect(result).toEqual({ outcome: "rejected", reason: "approval-not-positive" });
		expect(storage.map.size).toBe(0);
	});

	it("rejects at claim time while paused, and writes nothing", () => {
		const storage = fakeStorage();
		const store = new DispatchClaimStore(storage);
		const result = store.claim(binding(), revalidation({ paused: true }));
		expect(result).toEqual({ outcome: "rejected", reason: "paused" });
		expect(storage.map.size).toBe(0);
	});

	it("rejects stale approval at claim time — expiry revalidated inside the transaction", () => {
		const storage = fakeStorage();
		const store = new DispatchClaimStore(storage);
		const result = store.claim(binding(), revalidation({ approvalExpiresAt: NOW - 1 }));
		expect(result).toEqual({ outcome: "rejected", reason: "approval-expired" });
		expect(storage.map.size).toBe(0);
	});

	it("rejects nonfinite clock values instead of comparing them", () => {
		const store = new DispatchClaimStore(fakeStorage());
		expect(store.claim(binding(), revalidation({ approvalExpiresAt: Number.NaN }))).toEqual({
			outcome: "rejected",
			reason: "evidence-clock-invalid",
		});
		expect(store.claim(binding(), revalidation({ now: Number.NaN }))).toEqual({
			outcome: "rejected",
			reason: "evidence-clock-invalid",
		});
	});

	it("settles delivered and refused on definite acknowledgments", () => {
		const store = new DispatchClaimStore(fakeStorage());
		store.claim(binding(), revalidation());
		const delivered = store.settle(binding(), "delivered", NOW + 100);
		expect(delivered?.state).toBe("delivered");
		expect(store.settle(binding({ taskKey: "CARD-999" }), "refused", NOW + 100)).toBeUndefined();
	});

	it("an ambiguous attempt is never released for automatic resend", () => {
		const store = new DispatchClaimStore(fakeStorage());
		store.claim(binding(), revalidation());
		store.markAmbiguous(binding(), NOW + 50);

		const release = store.releaseForAutomaticResend(binding());
		expect(release.released).toBe(false);
		expect(store.read(binding())?.state).toBe("ambiguous");
	});

	it("the ambiguous hold survives a simulated restart — durable state, new store instance", () => {
		const storage = fakeStorage();
		const firstProcess = new DispatchClaimStore(storage);
		firstProcess.claim(binding(), revalidation());
		firstProcess.markAmbiguous(binding(), NOW + 50);

		// "Restart": a new store instance over the same durable backing.
		const secondProcess = new DispatchClaimStore(storage);
		expect(secondProcess.read(binding())?.state).toBe("ambiguous");
		expect(secondProcess.releaseForAutomaticResend(binding()).released).toBe(false);
		// And the episode is still consumed: a fresh claim cannot take it either.
		expect(secondProcess.claim(binding({ taskKey: "CARD-999" }), revalidation()).outcome).toBe(
			"episode-already-consumed",
		);
	});

	it("ambiguous marking of a missing attempt is a no-op, not a fabrication", () => {
		const store = new DispatchClaimStore(fakeStorage());
		expect(store.markAmbiguous(binding(), NOW)).toBeUndefined();
	});
});
