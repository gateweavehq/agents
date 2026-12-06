/**
 * AGT-275: the inactive durable claim store for the cloud dispatcher, inside the
 * Registry storage boundary but wired into nothing. No migration: the store lives
 * in the Durable Object's KV space under its own key prefix, so no `db/schema.ts`
 * change and no SQL migration. Nothing here sends, holds credentials or deploys.
 *
 * Production-integration boundaries (integrator review on 837711d8):
 * - persisted keys and receipts carry the Registry's opaque local binding ID,
 *   never the raw provider session ID: nothing in this file accepts one
 * - every state transition is fenced by the exact opaque attempt identity and
 *   ordered by monotone state: attempted → ambiguous is forward; delivered and
 *   refused are terminal. A delayed conflicting ack, an old token or a late
 *   ambiguous marker can never erase a definitive receipt, and ambiguous →
 *   delivered exists only through verified reconciliation, never through settle
 * - `claim` reads the authoritative local snapshot — exact Track revision and the
 *   current arm/pause receipt — synchronously from KV inside the transaction.
 *   Callers never pass approval booleans. External Track/provider observations
 *   are written into that snapshot BEFORE claim by `writeAuthoritySnapshot`
 *   (which is where freshness belongs); nothing external is fetched within a
 *   transaction, because Durable Object transactions are synchronous only.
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
	/** The Registry's opaque local binding ID — never a provider session ID. */
	bindingId: string;
	episodeId: string;
	taskKey: string;
	dispatchId: string;
}

/**
 * The authoritative local snapshot: what the Registry last recorded from fresh
 * external evidence. Written before claim, read inside it. `arm` is the current
 * arm/pause receipt: the dispatcher must be armed and not paused.
 */
export interface AuthoritySnapshot {
	taskKey: string;
	taskRevision: number;
	approvalPositive: boolean;
	armed: boolean;
	paused: boolean;
	approvalExpiresAt: number;
	/** When this snapshot was written from external evidence (ms epoch). */
	writtenAt: number;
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

export type TransitionResult =
	| { transition: "applied"; claim: DispatchClaim }
	| { transition: "rejected"; reason: string; existing?: DispatchClaim };

const AUTHORITY_KEY = "dispatch:authority";

function consumptionKey(binding: ClaimBinding): string {
	return `dispatch:consume:${binding.workspaceId}:${binding.lane}:${binding.bindingId}:${binding.episodeId}`;
}

function attemptKey(binding: ClaimBinding): string {
	return `dispatch:attempt:${binding.workspaceId}:${binding.lane}:${binding.bindingId}:${binding.episodeId}:${binding.taskKey}`;
}

/** Monotone rank of claim states: transitions may only move forward or stay terminal. */
function rank(state: ClaimState): number {
	switch (state) {
		case "attempted":
			return 0;
		case "ambiguous":
			return 1;
		case "refused":
			return 2;
		case "delivered":
			return 3;
	}
}

function terminal(state: ClaimState): boolean {
	return state === "delivered" || state === "refused";
}

export class DispatchClaimStore {
	constructor(private readonly storage: ClaimStorage) {}

	/**
	 * Record the authoritative snapshot from fresh external evidence. This is the
	 * ONLY way approval/arm/pause facts enter the store, and it happens outside
	 * any claim transaction. `freshnessMs` bounds how old the external evidence
	 * may be; stale evidence is refused here, never inside a claim.
	 */
	writeAuthoritySnapshot(
		snapshot: Omit<AuthoritySnapshot, "writtenAt">,
		evidenceAt: number,
		now: number,
		freshnessMs: number,
	): { written: true } | { written: false; reason: string } {
		if (![evidenceAt, now, freshnessMs].every((v) => Number.isFinite(v)) || freshnessMs <= 0) {
			return { written: false, reason: "evidence-clock-invalid" };
		}
		if (now - evidenceAt > freshnessMs) return { written: false, reason: "evidence-stale" };
		if (now - evidenceAt < 0) return { written: false, reason: "evidence-from-the-future" };
		const record: AuthoritySnapshot = { ...snapshot, writtenAt: now };
		this.storage.kv.put(AUTHORITY_KEY, record);
		return { written: true };
	}

	/**
	 * Reserve the single attempt for an episode binding. Atomic: the authoritative
	 * snapshot is read synchronously from KV inside the transaction and compared
	 * with the exact task key/revision being claimed — nothing is trusted by value
	 * from the caller.
	 */
	claim(binding: ClaimBinding, expectedTaskRevision: number, now: number): ClaimOutcome {
		return this.storage.transactionSync(() => {
			if (!Number.isFinite(now)) return { outcome: "rejected", reason: "evidence-clock-invalid" };

			const snapshot = this.storage.kv.get<AuthoritySnapshot>(AUTHORITY_KEY);
			if (!snapshot) return { outcome: "rejected", reason: "authority-snapshot-absent" };
			if (snapshot.taskKey !== binding.taskKey)
				return { outcome: "rejected", reason: "authority-task-mismatch" };
			if (snapshot.taskRevision !== expectedTaskRevision) {
				return { outcome: "rejected", reason: "authority-revision-stale" };
			}
			if (!snapshot.approvalPositive)
				return { outcome: "rejected", reason: "approval-not-positive" };
			if (!snapshot.armed) return { outcome: "rejected", reason: "not-armed" };
			if (snapshot.paused) return { outcome: "rejected", reason: "paused" };
			if (!Number.isFinite(snapshot.approvalExpiresAt))
				return { outcome: "rejected", reason: "evidence-clock-invalid" };
			if (now >= snapshot.approvalExpiresAt)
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
				attemptedAt: now,
				updatedAt: now,
			};
			const key = attemptKey(binding);
			this.storage.kv.put(key, claim);
			this.storage.kv.put(consume, key);
			return { outcome: "claimed", claim };
		});
	}

	/**
	 * Settle an attempt on a definite acknowledgment. Fenced by the exact opaque
	 * attempt identity: a mismatched dispatch ID never touches the record. Terminal
	 * receipts are immutable — a delayed conflicting ack or one carried by an old
	 * token cannot erase them. Never transitions out of ambiguous: that path is
	 * `settleReconciled` only.
	 */
	settle(binding: ClaimBinding, state: "delivered" | "refused", now: number): TransitionResult {
		return this.storage.transactionSync(() => {
			const key = attemptKey(binding);
			const claim = this.storage.kv.get<DispatchClaim>(key);
			if (!claim) return { transition: "rejected", reason: "attempt-absent" };
			if (claim.binding.dispatchId !== binding.dispatchId) {
				return { transition: "rejected", reason: "attempt-identity-mismatch", existing: claim };
			}
			if (terminal(claim.state)) {
				return {
					transition: "rejected",
					reason: `terminal-receipt-immutable:${claim.state}`,
					existing: claim,
				};
			}
			if (claim.state === "ambiguous") {
				return {
					transition: "rejected",
					reason: "ambiguous-needs-verified-reconciliation",
					existing: claim,
				};
			}
			const next = { ...claim, state, updatedAt: now };
			this.storage.kv.put(key, next);
			return { transition: "applied", claim: next };
		});
	}

	/**
	 * The only path ambiguous → delivered: verified reconciliation. The caller must
	 * present the reconciliation proof shape from the pure policy (resolution
	 * "delivered" against trusted provider evidence); the store checks the shape,
	 * the exact attempt identity, and that the claim is still ambiguous.
	 */
	settleReconciled(
		binding: ClaimBinding,
		proof: { resolution: "delivered"; entry: { dispatchId: string; deliveredAt: number } },
		now: number,
	): TransitionResult {
		return this.storage.transactionSync(() => {
			const key = attemptKey(binding);
			const claim = this.storage.kv.get<DispatchClaim>(key);
			if (!claim) return { transition: "rejected", reason: "attempt-absent" };
			if (
				claim.binding.dispatchId !== binding.dispatchId ||
				proof.entry.dispatchId !== binding.dispatchId
			) {
				return { transition: "rejected", reason: "attempt-identity-mismatch", existing: claim };
			}
			if (claim.state !== "ambiguous") {
				return { transition: "rejected", reason: `not-ambiguous:${claim.state}`, existing: claim };
			}
			if (
				!Number.isFinite(proof.entry.deliveredAt) ||
				proof.entry.deliveredAt < claim.attemptedAt
			) {
				return { transition: "rejected", reason: "receipt-predates-attempt", existing: claim };
			}
			const next = { ...claim, state: "delivered" as const, updatedAt: now };
			this.storage.kv.put(key, next);
			return { transition: "applied", claim: next };
		});
	}

	/**
	 * Mark an attempt ambiguous after a lost acknowledgment. Forward-only: a late
	 * ambiguous marker against a terminal receipt is rejected and the definitive
	 * receipt stands.
	 */
	markAmbiguous(binding: ClaimBinding, now: number): TransitionResult {
		return this.storage.transactionSync(() => {
			const key = attemptKey(binding);
			const claim = this.storage.kv.get<DispatchClaim>(key);
			if (!claim) return { transition: "rejected", reason: "attempt-absent" };
			if (claim.binding.dispatchId !== binding.dispatchId) {
				return { transition: "rejected", reason: "attempt-identity-mismatch", existing: claim };
			}
			if (terminal(claim.state)) {
				return {
					transition: "rejected",
					reason: `terminal-receipt-immutable:${claim.state}`,
					existing: claim,
				};
			}
			if (rank("ambiguous") < rank(claim.state)) {
				return { transition: "rejected", reason: "non-monotone-transition", existing: claim };
			}
			const next = { ...claim, state: "ambiguous" as const, updatedAt: now };
			this.storage.kv.put(key, next);
			return { transition: "applied", claim: next };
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
