/**
 * AGT-275: the inactive durable claim store for the cloud dispatcher, inside the
 * Registry storage boundary but wired into nothing. No migration: the store lives
 * in the Durable Object's KV space under its own key prefix, exactly the pattern
 * the Registry already uses for non-schema state, so no `db/schema.ts` change and
 * no SQL migration is needed. Nothing here sends, holds credentials or deploys.
 *
 * The contract this store enforces (integrator slice on AGT-275):
 * - one eligible attempt per exact workspace/lane/session episode binding, even
 *   when distinct tasks race: the episode consumption key is written inside the
 *   same transaction as the attempt, and a second claim on it loses — it is never
 *   overwritten and never retried here
 * - pause, missing positive approval and approval expiry are revalidated inside
 *   the claim transaction itself: evidence checked outside cannot go stale in
 *   between, because there is no "in between" in one transaction
 * - an ambiguous attempt (lost acknowledgment) is terminal for automation: it is
 *   never released for an automatic resend, and because the state is durable that
 *   holds across restarts. The only way forward is outside this store: a fresh
 *   eligibility cycle after manual/owner review, exactly as the pure policy says.
 */

/** The minimal storage slice the claim store needs — the KV half of DurableObjectStorage. */
export interface ClaimStorage {
	kv: {
		get<T = unknown>(key: string): T | undefined;
		put(key: string, value: unknown): void;
		delete(key: string): void;
	};
	transactionSync<T>(closure: () => T): T;
}

export interface ClaimBinding {
	workspaceId: string;
	lane: string;
	sessionId: string;
	episodeId: string;
	taskKey: string;
	dispatchId: string;
}

/** Evidence revalidated inside the claim transaction — never trusted from earlier. */
export interface ClaimRevalidation {
	/** Positive current Track approval, re-read for this exact task/revision. */
	approvalPositive: boolean;
	/** Dispatcher or lane pause active right now. */
	paused: boolean;
	/** When the approval evidence expires (ms epoch). */
	approvalExpiresAt: number;
	now: number;
}

export type ClaimState = "attempted" | "delivered" | "refused" | "ambiguous";

export interface DispatchClaim {
	binding: ClaimBinding;
	state: ClaimState;
	attemptedAt: number;
	updatedAt: number;
}

export type ClaimOutcome =
	| { outcome: "claimed"; claim: DispatchClaim }
	| { outcome: "episode-already-consumed"; existing: DispatchClaim }
	| { outcome: "rejected"; reason: string };

function consumptionKey(binding: ClaimBinding): string {
	return `dispatch:consume:${binding.workspaceId}:${binding.lane}:${binding.sessionId}:${binding.episodeId}`;
}

function attemptKey(binding: ClaimBinding): string {
	return `dispatch:attempt:${binding.workspaceId}:${binding.lane}:${binding.sessionId}:${binding.episodeId}:${binding.taskKey}`;
}

export class DispatchClaimStore {
	constructor(private readonly storage: ClaimStorage) {}

	/**
	 * Reserve the single attempt for an episode binding. Atomic: revalidation,
	 * the consumption check and the write happen in one transaction, so two
	 * racing tasks cannot both win and stale approval cannot slip between check
	 * and write.
	 */
	claim(binding: ClaimBinding, revalidation: ClaimRevalidation): ClaimOutcome {
		return this.storage.transactionSync(() => {
			if (!revalidation.approvalPositive)
				return { outcome: "rejected", reason: "approval-not-positive" };
			if (revalidation.paused) return { outcome: "rejected", reason: "paused" };
			if (!Number.isFinite(revalidation.approvalExpiresAt) || !Number.isFinite(revalidation.now)) {
				return { outcome: "rejected", reason: "evidence-clock-invalid" };
			}
			if (revalidation.now >= revalidation.approvalExpiresAt)
				return { outcome: "rejected", reason: "approval-expired" };

			const consume = consumptionKey(binding);
			const existingKey = this.storage.kv.get<string>(consume);
			if (existingKey !== undefined) {
				const existing = this.storage.kv.get<DispatchClaim>(existingKey);
				return { outcome: "episode-already-consumed", existing: existing as DispatchClaim };
			}

			const claim: DispatchClaim = {
				binding,
				state: "attempted",
				attemptedAt: revalidation.now,
				updatedAt: revalidation.now,
			};
			const key = attemptKey(binding);
			this.storage.kv.put(key, claim);
			this.storage.kv.put(consume, key);
			return { outcome: "claimed", claim };
		});
	}

	/** Transition an attempt after a definite acknowledgment. */
	settle(
		binding: ClaimBinding,
		state: "delivered" | "refused",
		now: number,
	): DispatchClaim | undefined {
		return this.storage.transactionSync(() => {
			const key = attemptKey(binding);
			const claim = this.storage.kv.get<DispatchClaim>(key);
			if (!claim) return undefined;
			const next = { ...claim, state, updatedAt: now };
			this.storage.kv.put(key, next);
			return next;
		});
	}

	/** Mark an attempt ambiguous after a lost acknowledgment. Terminal for automation. */
	markAmbiguous(binding: ClaimBinding, now: number): DispatchClaim | undefined {
		return this.storage.transactionSync(() => {
			const key = attemptKey(binding);
			const claim = this.storage.kv.get<DispatchClaim>(key);
			if (!claim) return undefined;
			const next = { ...claim, state: "ambiguous" as const, updatedAt: now };
			this.storage.kv.put(key, next);
			return next;
		});
	}

	read(binding: ClaimBinding): DispatchClaim | undefined {
		return this.storage.kv.get<DispatchClaim>(attemptKey(binding));
	}

	/**
	 * Automatic resend release: always refused. An ambiguous attempt never leaves
	 * this store for automation — not in this process, not after a restart, because
	 * the state is durable. Manual/owner recovery is deliberately NOT exposed as a
	 * method here: it belongs to a future reviewed surface, not to the dispatcher.
	 */
	releaseForAutomaticResend(binding: ClaimBinding): { released: false; reason: string } {
		return { released: false, reason: `automatic-resend-never-released:${binding.taskKey}` };
	}
}
