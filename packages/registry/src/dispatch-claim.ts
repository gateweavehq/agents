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
	/** The exact approved Track revision the attempt is for. */
	taskRevision: number;
	dispatchId: string;
	/**
	 * The dispatcher identity and target session handle pinned at claim time.
	 * Reconciliation derives its expectations from these stored values only —
	 * a caller can never supply them independently. `sessionHandle` is the
	 * Registry's opaque session handle, never a raw provider session ID in keys.
	 */
	dispatcherSender: string;
	sessionHandle: string;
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
	/** The exact episode the primary's worker authored its BLOCKED on. */
	primaryEpisodeId: string;
	blockedBy: "worker-authored" | "provider" | "policy" | "unknown";
	scanComplete: boolean;
	preapprovedPositive: boolean;
}

export interface TaskAuthority {
	taskRevision: number;
	approvalPositive: boolean;
	approvalExpiresAt: number;
	/** Track workflow state in this evidence; persisted because it is part of authority. */
	taskState: string;
	/** The lane/binding Track shows as the task's current owner in this evidence. */
	ownerLane: string;
	ownerBindingId: string;
	/** Active holds (release/incident) in this evidence; required, never defaulted. */
	holds: readonly string[];
	/** Present only when this task is a positively preapproved standby for a blocked primary. */
	standby?: StandbyProof;
	/** When the external evidence was observed (ms epoch). */
	evidenceAt: number;
	/** When this record was written locally (ms epoch). */
	writtenAt: number;
}

/**
 * One lane's current hold state, written in the same transaction as its task
 * authority so a claim can require every configured lane's state without
 * knowing which task each lane is on. Missing or aged-out means unknown, and
 * unknown fails closed.
 */
export interface LaneHolds {
	holds: readonly string[];
	evidenceAt: number;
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

/**
 * The workspace/task-authoritative latest assignment: the newest Track revision
 * observed for the task anywhere, plus the owner, workflow state and approval
 * that revision names. Written monotonically by evidence writes; read inside
 * every claim, so one lane's still-fresh approval can never outlive a newer
 * cross-lane revocation or completion.
 */
export interface LatestAssignment {
	taskRevision: number;
	ownerLane: string;
	ownerBindingId: string;
	taskState: string;
	approvalPositive: boolean;
	approvalExpiresAt: number;
	evidenceAt: number;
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

function laneHoldsKey(workspaceId: string, lane: string, bindingId: string): string {
	return `dispatch:laneholds:${workspaceId}:${lane}:${bindingId}`;
}

function latestKey(workspaceId: string, taskKey: string): string {
	return `dispatch:latest:${workspaceId}:${taskKey}`;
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
					// A non-advancing write is a harmless duplicate only when it is
					// byte-identical: the same evidence timestamp plus every authority
					// field — state, owner, approval, expiry, standby and the exact hold
					// contents — matching what is already recorded. Any conflict at an
					// equal or older timestamp means two evidence sources disagree about
					// the present, and disagreement fails closed.
					const sameHolds =
						snapshot.holds.length === existing.holds.length &&
						snapshot.holds.every((hold, index) => hold === existing.holds[index]);
					const sameStandby =
						JSON.stringify(snapshot.standby ?? null) === JSON.stringify(existing.standby ?? null);
					const duplicate =
						evidenceAt === existing.evidenceAt &&
						snapshot.approvalPositive === existing.approvalPositive &&
						snapshot.approvalExpiresAt === existing.approvalExpiresAt &&
						snapshot.taskState === existing.taskState &&
						snapshot.ownerLane === existing.ownerLane &&
						snapshot.ownerBindingId === existing.ownerBindingId &&
						sameHolds &&
						sameStandby;
					return duplicate
						? { written: false as const, reason: "evidence-not-newer" }
						: { written: false as const, reason: "evidence-conflict" };
				}
			}
			// Every conflict check comes before the first mutation: a refusal returned
			// part-way through the closure is not a rollback — neither the Durable
			// Object's transactionSync nor a test's in-memory stand-in undoes what was
			// already put — so nothing may be written before the write is known to be
			// acceptable. The lane-scoped hold mirror, same evidence, same transaction:
			// a claim requires every configured lane's current hold state without
			// needing to know which task each lane is on.
			const mirrorKey = laneHoldsKey(scope.workspaceId, scope.lane, scope.bindingId);
			const existingMirror = this.storage.kv.get<LaneHolds>(mirrorKey);
			if (
				existingMirror &&
				evidenceAt === existingMirror.evidenceAt &&
				(snapshot.holds.length !== existingMirror.holds.length ||
					snapshot.holds.some((hold, index) => hold !== existingMirror.holds[index]))
			) {
				// Two evidence writes at the same timestamp disagree about this lane's
				// holds — possibly about different tasks. There is no ordering to break
				// the tie, so the whole write is refused and every claim fails closed.
				return { written: false as const, reason: "lane-holds-conflict" };
			}
			// The workspace/task-authoritative latest assignment is read up front for
			// the same reason: two lanes writing the same task at the same revision
			// and timestamp with any disagreement about owner, workflow state or
			// approval have no ordering to break the tie. Last-write-wins would make
			// authority depend on write order, so an exact conflicting tie refuses the
			// whole write before anything is put.
			const lKey = latestKey(scope.workspaceId, scope.taskKey);
			const latest = this.storage.kv.get<LatestAssignment>(lKey);
			if (
				latest &&
				snapshot.taskRevision === latest.taskRevision &&
				evidenceAt === latest.evidenceAt &&
				(latest.ownerLane !== snapshot.ownerLane ||
					latest.ownerBindingId !== snapshot.ownerBindingId ||
					latest.taskState !== snapshot.taskState ||
					latest.approvalPositive !== snapshot.approvalPositive ||
					latest.approvalExpiresAt !== snapshot.approvalExpiresAt)
			) {
				return { written: false as const, reason: "assignment-conflict" };
			}
			this.storage.kv.put(key, { ...snapshot, writtenAt: now });
			// The mirror is monotone on its own
			// evidence timestamp, independent of any task's: a delayed older poll
			// about one task can never erase a newer hold observed for another.
			if (!existingMirror || evidenceAt > existingMirror.evidenceAt) {
				const laneHolds: LaneHolds = { holds: snapshot.holds, evidenceAt, writtenAt: now };
				this.storage.kv.put(mirrorKey, laneHolds);
			}
			// The workspace/task-authoritative latest revision+owner: whichever lane
			// records the newer revision owns the task, and any still-fresh evidence
			// at an older revision — or naming another owner — stops claiming at once.
			if (
				!latest ||
				snapshot.taskRevision > latest.taskRevision ||
				(snapshot.taskRevision === latest.taskRevision && evidenceAt >= latest.evidenceAt)
			) {
				const next: LatestAssignment = {
					taskRevision: snapshot.taskRevision,
					ownerLane: snapshot.ownerLane,
					ownerBindingId: snapshot.ownerBindingId,
					taskState: snapshot.taskState,
					approvalPositive: snapshot.approvalPositive,
					approvalExpiresAt: snapshot.approvalExpiresAt,
					evidenceAt,
				};
				this.storage.kv.put(lKey, next);
			}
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
	claim(
		binding: ClaimBinding,
		expectedTaskRevision: number,
		now: number,
		requiredLanes: readonly { lane: string; bindingId: string }[],
	): ClaimOutcome {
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
			if (binding.taskRevision !== expectedTaskRevision) {
				return { outcome: "rejected", reason: "attempt-revision-mismatch" };
			}
			// The workspace/task-authoritative latest revision+owner decides: once any
			// lane records a newer revision, or the same revision naming another owner,
			// this lane's still-fresh older evidence can no longer claim.
			const latest = this.storage.kv.get<LatestAssignment>(
				latestKey(binding.workspaceId, binding.taskKey),
			);
			if (!latest || latest.taskRevision !== expectedTaskRevision) {
				return { outcome: "rejected", reason: "assignment-superseded" };
			}
			if (latest.ownerLane !== binding.lane || latest.ownerBindingId !== binding.bindingId) {
				return { outcome: "rejected", reason: "ownership-moved" };
			}
			const actionable = (state: string) => state === "todo" || state === "in_progress";
			if (!actionable(authority.taskState) || !actionable(latest.taskState)) {
				return { outcome: "rejected", reason: "task-state-not-actionable" };
			}
			if (!authority.approvalPositive)
				return { outcome: "rejected", reason: "approval-not-positive" };
			if (!latest.approvalPositive) return { outcome: "rejected", reason: "approval-superseded" };
			if (
				!Number.isFinite(authority.approvalExpiresAt) ||
				!Number.isFinite(authority.evidenceAt) ||
				!Number.isFinite(latest.approvalExpiresAt) ||
				!Number.isFinite(latest.evidenceAt)
			) {
				return { outcome: "rejected", reason: "evidence-clock-invalid" };
			}
			if (now >= authority.approvalExpiresAt || now >= latest.approvalExpiresAt)
				return { outcome: "rejected", reason: "approval-expired" };
			// Persisted evidence freshness, rechecked at claim time: evidence written
			// fresh may have aged out while the episode waited. The freshest shared
			// workspace/task evidence is checked as well as this lane's own copy, so a
			// newer cross-lane revocation or completion is never bypassed.
			if (
				now - authority.evidenceAt > this.maxEvidenceAgeMs ||
				now - latest.evidenceAt > this.maxEvidenceAgeMs
			) {
				return { outcome: "rejected", reason: "evidence-aged-out" };
			}
			if (now - authority.evidenceAt < 0 || now - latest.evidenceAt < 0)
				return { outcome: "rejected", reason: "evidence-clock-invalid" };

			if (authority.standby) {
				const st = authority.standby;
				if (
					st.blockedBy !== "worker-authored" ||
					!st.scanComplete ||
					!st.preapprovedPositive ||
					st.primaryEpisodeId !== binding.episodeId ||
					st.primaryTaskKey === binding.taskKey
				) {
					return { outcome: "rejected", reason: "standby-not-eligible" };
				}
			}

			const operator = this.storage.kv.get<OperatorReceipt>(
				operatorKey(binding.workspaceId, binding.lane),
			);
			if (!operator) return { outcome: "rejected", reason: "operator-receipt-absent" };
			if (!operator.armed) return { outcome: "rejected", reason: "not-armed" };
			if (operator.paused) return { outcome: "rejected", reason: "paused" };

			// Every configured lane's current hold state is required before any
			// claim: a missing record means the lane's status is unknown, and
			// unknown fails closed, exactly like an active release/incident hold
			// on any lane — including lanes that are working rather than waiting.
			for (const lane of requiredLanes) {
				const laneHolds = this.storage.kv.get<LaneHolds>(
					laneHoldsKey(binding.workspaceId, lane.lane, lane.bindingId),
				);
				if (!laneHolds) {
					return { outcome: "rejected", reason: `lane-holds-unknown:${lane.lane}` };
				}
				if (!Number.isFinite(laneHolds.evidenceAt) || now - laneHolds.evidenceAt < 0) {
					return { outcome: "rejected", reason: "evidence-clock-invalid" };
				}
				if (now - laneHolds.evidenceAt > this.maxEvidenceAgeMs) {
					return { outcome: "rejected", reason: `lane-holds-stale:${lane.lane}` };
				}
				if (laneHolds.holds.length > 0) {
					return { outcome: "rejected", reason: `lane-holds-active:${lane.lane}` };
				}
			}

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
	 * `reconcileAndSettle` only, which derives every expectation
	 * from the stored attempt.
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

	/**
	 * Reconcile a lost acknowledgment and settle in one transaction, deriving every
	 * expectation — exact scope, sender and session — from the single stored
	 * attempt and its pinned binding. The caller supplies only the lookup identity
	 * and the trusted provider history; it cannot cross one attempt's dispatch ID
	 * with another's sender, session or scope, because none of those are arguments.
	 */
	reconcileAndSettle(
		lookup: {
			workspaceId: string;
			lane: string;
			bindingId: string;
			episodeId: string;
			taskKey: string;
		},
		history: {
			readonly fromTrustedProviderRead: true;
			readonly entries: readonly {
				dispatchId: string;
				deliveredAt: number;
				sender: string;
				sessionId: string;
			}[];
		} | null,
		now: number,
	): TransitionResult {
		return this.storage.transactionSync(() => {
			const key = attemptKey(lookup as ClaimBinding);
			const claim = this.storage.kv.get<DispatchClaim>(key);
			if (!claim) return { transition: "rejected", reason: "attempt-absent" };
			if (claim.state !== "ambiguous") {
				return { transition: "rejected", reason: `not-ambiguous:${claim.state}`, existing: claim };
			}
			if (history === null || history.fromTrustedProviderRead !== true) {
				return { transition: "rejected", reason: "evidence-unavailable-hold", existing: claim };
			}
			if (!Number.isFinite(claim.attemptedAt)) {
				return { transition: "rejected", reason: "evidence-unavailable-hold", existing: claim };
			}
			// Every expectation comes from the stored attempt: an adversarial caller
			// cannot cross this dispatch ID with another lane's session or another
			// attempt's scope, because those values are never arguments here.
			const entry = history.entries.find(
				(candidate) =>
					candidate.dispatchId === claim.binding.dispatchId &&
					candidate.sender === claim.binding.dispatcherSender &&
					candidate.sessionId === claim.binding.sessionHandle &&
					Number.isFinite(candidate.deliveredAt) &&
					candidate.deliveredAt >= claim.attemptedAt,
			);
			if (!entry) return { transition: "rejected", reason: "not-found-hold", existing: claim };
			const next = { ...claim, state: "delivered" as const, updatedAt: now };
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
