/**
 * AGT-275: the inactive durable claim store for the cloud dispatcher, inside the
 * Registry storage boundary but wired into nothing. No migration: the store lives
 * in the Durable Object's KV space under its own key prefix, so no `db/schema.ts`
 * change and no SQL migration. Nothing here sends, holds credentials or deploys.
 *
 * Production-integration boundaries (integrator reviews on 837711d8, ef3c116a):
 * - persisted keys and receipts carry the Registry's opaque local binding ID,
 *   never a provider session ID: nothing in this file accepts one
 * - every state transition is fenced by the exact opaque attempt identity and
 *   ordered by monotone state: attempted → ambiguous is forward; delivered and
 *   refused are terminal. A delayed conflicting ack, an old token or a late
 *   ambiguous marker can never erase a definitive receipt, and ambiguous →
 *   delivered exists only through verified reconciliation, never through settle
 * - authority is scoped per workspace/lane/binding/task — one lane's evidence can
 *   never overwrite another's — and monotone in (evidenceAt, taskRevision): a
 *   delayed older poll is refused, so it can never undo a newer revocation
 * - the operator arm/pause receipt is a separate record with a strictly
 *   increasing generation, never written by evidence polls. Claim reads its
 *   current generation inside the transaction, so nothing observed can re-arm or
 *   re-pause behind the operator's back
 * - `claim` reads both records synchronously from KV inside the transaction and
 *   rechecks the persisted evidence's freshness at claim time. No external I/O
 *   ever happens inside a transaction — Durable Object transactions are
 *   synchronous only.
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

/** Scope of one lane's evidence about one task on one binding. */
export interface AuthorityScope {
	workspaceId: string;
	lane: string;
	bindingId: string;
	taskKey: string;
}

/**
 * What one lane last recorded from fresh external evidence about one task.
 * Monotone in (evidenceAt, taskRevision): a write with older evidence is refused.
 */
/**
 * Provenance for a standby dispatch: the positively preapproved standby may be
 * claimed only while the primary task's own worker authored a fully read BLOCKED
 * reason. Provider or policy blocks and incomplete scans never qualify.
 */
export interface StandbyProof {
	primaryTaskKey: string;
	blockedBy: "worker-authored" | "provider" | "policy" | "unknown";
	scanComplete: boolean;
	preapprovedPositive: boolean;
}

export interface TaskAuthority {
	taskRevision: number;
	approvalPositive: boolean;
	approvalExpiresAt: number;
	/** Present only when this task is a positively preapproved standby for a blocked primary. */
	standby?: StandbyProof;
	/** When the external evidence was observed (ms epoch). */
	evidenceAt: number;
	/** When this record was written locally (ms epoch). */
	writtenAt: number;
}

/**
 * The operator's arm/pause receipt for one lane. Separate from observed evidence
 * and monotone in generation: only a strictly newer generation may replace it, so
 * a delayed older write can never re-arm (or re-pause) behind the operator.
 */
export interface OperatorReceipt {
	generation: number;
	armed: boolean;
	paused: boolean;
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

function authorityKey(scope: AuthorityScope): string {
	return `dispatch:authority:${scope.workspaceId}:${scope.lane}:${scope.bindingId}:${scope.taskKey}`;
}

function operatorKey(workspaceId: string, lane: string): string {
	return `dispatch:operator:${workspaceId}:${lane}`;
}

function assignmentKey(workspaceId: string, taskKey: string, taskRevision: number): string {
	return `dispatch:assignment:${workspaceId}:${taskKey}:${taskRevision}`;
}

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
	/**
	 * @param maxEvidenceAgeMs the freshest evidence a claim may act on. Rechecked
	 * inside the claim transaction against the persisted `evidenceAt`, so evidence
	 * that was fresh when written but has since aged out cannot arm a send.
	 */
	constructor(
		private readonly storage: ClaimStorage,
		private readonly maxEvidenceAgeMs: number,
	) {}

	/**
	 * Record one lane's evidence about one task from fresh external observation.
	 * Refuses stale/future/non-finite evidence at write time, and refuses any write
	 * whose (evidenceAt, taskRevision) does not strictly advance the persisted
	 * record — a delayed older poll can never undo a newer revocation.
	 */
	writeAuthoritySnapshot(
		scope: AuthorityScope,
		snapshot: Omit<TaskAuthority, "writtenAt">,
		now: number,
		freshnessMs: number,
	): { written: true } | { written: false; reason: string } {
		const { evidenceAt } = snapshot;
		if (![evidenceAt, now, freshnessMs].every((v) => Number.isFinite(v)) || freshnessMs <= 0) {
			return { written: false, reason: "evidence-clock-invalid" };
		}
		if (now - evidenceAt > freshnessMs) return { written: false, reason: "evidence-stale" };
		if (now - evidenceAt < 0) return { written: false, reason: "evidence-from-the-future" };
		return this.storage.transactionSync(() => {
			const key = authorityKey(scope);
			const existing = this.storage.kv.get<TaskAuthority>(key);
			if (existing) {
				// Revision monotonicity is absolute: a lower Track revision is refused
				// even when the stale observation carrying it has a later read clock.
				if (snapshot.taskRevision < existing.taskRevision) {
					return { written: false as const, reason: "revision-regression" };
				}
				if (snapshot.taskRevision === existing.taskRevision && evidenceAt <= existing.evidenceAt) {
					return { written: false as const, reason: "evidence-not-newer" };
				}
			}
			this.storage.kv.put(key, { ...snapshot, writtenAt: now });
			return { written: true as const };
		});
	}

	/**
	 * Write the operator's arm/pause receipt for one lane. Separate from evidence:
	 * polls never touch it, and only a strictly newer generation may replace it, so
	 * a delayed older write cannot re-arm after the operator paused.
	 */
	writeOperatorReceipt(
		workspaceId: string,
		lane: string,
		receipt: Omit<OperatorReceipt, "writtenAt">,
		now: number,
	): { written: true } | { written: false; reason: string } {
		if (!Number.isFinite(now) || !Number.isInteger(receipt.generation) || receipt.generation < 1) {
			return { written: false, reason: "receipt-invalid" };
		}
		return this.storage.transactionSync(() => {
			const key = operatorKey(workspaceId, lane);
			const existing = this.storage.kv.get<OperatorReceipt>(key);
			if (existing && receipt.generation <= existing.generation) {
				return { written: false as const, reason: "generation-not-newer" };
			}
			this.storage.kv.put(key, { ...receipt, writtenAt: now });
			return { written: true as const };
		});
	}

	/**
	 * Reserve the single attempt for an episode binding. Atomic: the scoped task
	 * authority and the lane's current operator receipt are read synchronously from
	 * KV inside the transaction, compared with the exact task key/revision being
	 * claimed, and the persisted evidence's freshness is rechecked against `now`.
	 * Nothing is trusted by value from the caller.
	 */
	claim(binding: ClaimBinding, expectedTaskRevision: number, now: number): ClaimOutcome {
		return this.storage.transactionSync(() => {
			if (!Number.isFinite(now)) return { outcome: "rejected", reason: "evidence-clock-invalid" };

			const scope: AuthorityScope = {
				workspaceId: binding.workspaceId,
				lane: binding.lane,
				bindingId: binding.bindingId,
				taskKey: binding.taskKey,
			};
			const authority = this.storage.kv.get<TaskAuthority>(authorityKey(scope));
			if (!authority) return { outcome: "rejected", reason: "authority-snapshot-absent" };
			if (authority.taskRevision !== expectedTaskRevision) {
				return { outcome: "rejected", reason: "authority-revision-stale" };
			}
			if (!authority.approvalPositive)
				return { outcome: "rejected", reason: "approval-not-positive" };
			if (!Number.isFinite(authority.approvalExpiresAt) || !Number.isFinite(authority.evidenceAt)) {
				return { outcome: "rejected", reason: "evidence-clock-invalid" };
			}
			if (now >= authority.approvalExpiresAt)
				return { outcome: "rejected", reason: "approval-expired" };
			// Persisted evidence freshness, rechecked at claim time: evidence written
			// fresh may have aged out while the episode waited.
			if (now - authority.evidenceAt > this.maxEvidenceAgeMs) {
				return { outcome: "rejected", reason: "evidence-aged-out" };
			}
			if (now - authority.evidenceAt < 0)
				return { outcome: "rejected", reason: "evidence-clock-invalid" };

			if (authority.standby) {
				const st = authority.standby;
				if (st.blockedBy !== "worker-authored" || !st.scanComplete || !st.preapprovedPositive) {
					return { outcome: "rejected", reason: "standby-not-eligible" };
				}
			}

			const operator = this.storage.kv.get<OperatorReceipt>(
				operatorKey(binding.workspaceId, binding.lane),
			);
			if (!operator) return { outcome: "rejected", reason: "operator-receipt-absent" };
			if (!operator.armed) return { outcome: "rejected", reason: "not-armed" };
			if (operator.paused) return { outcome: "rejected", reason: "paused" };

			// Both resources are consumed atomically in this one transaction: the
			// waiting episode on this binding, and the exact Track assignment
			// (workspace + task + revision) across every lane. One valid dispatch
			// globally per assignment.
			const consume = consumptionKey(binding);
			const existingKey = this.storage.kv.get<string>(consume);
			if (existingKey !== undefined) {
				const existing = this.storage.kv.get<DispatchClaim>(existingKey);
				return { outcome: "episode-already-consumed", existing: existing as DispatchClaim };
			}
			const assignment = assignmentKey(binding.workspaceId, binding.taskKey, expectedTaskRevision);
			if (this.storage.kv.get<string>(assignment) !== undefined) {
				return { outcome: "rejected", reason: "assignment-already-consumed" };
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
			this.storage.kv.put(assignment, key);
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
		proof: {
			resolution: "delivered";
			entry: {
				dispatchId: string;
				deliveredAt: number;
				workspaceId: string;
				lane: string;
				bindingId: string;
				episodeId: string;
			};
		},
		now: number,
	): TransitionResult {
		return this.storage.transactionSync(() => {
			const key = attemptKey(binding);
			const claim = this.storage.kv.get<DispatchClaim>(key);
			if (!claim) return { transition: "rejected", reason: "attempt-absent" };
			// The proof is scoped to the exact bound attempt: another lane or
			// binding's proof is rejected even when it carries the same dispatch ID.
			const e = proof.entry;
			if (
				claim.binding.dispatchId !== binding.dispatchId ||
				e.dispatchId !== binding.dispatchId ||
				e.workspaceId !== binding.workspaceId ||
				e.lane !== binding.lane ||
				e.bindingId !== binding.bindingId ||
				e.episodeId !== binding.episodeId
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
