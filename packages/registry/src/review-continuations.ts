/**
 * The durable receipts of signed `pull_request_review` deliveries, extraction only. A receipt
 * identifies the review the signed delivery reported. A local claim records matched evidence
 * once without starting a turn.
 */
import { and, eq, isNull } from "drizzle-orm";
import { reviewReceipts } from "./db/schema";
import type {
	ReviewContinuationInput,
	ReviewContinuationSnapshot,
} from "./review-continuation-evidence";
import type { Db } from "./state";

export interface ReviewContinuationClaim {
	claimedAt: number;
	evidence: ReviewContinuationSnapshot;
}

/** An already claimed result reports history only. */
export type ReviewContinuationClaimResult =
	| { status: "claimed" | "already_claimed"; claim: ReviewContinuationClaim }
	| { status: "refused"; reason: "evidence_changed" };

export interface ReviewReceiptInput {
	id: string;
	provider: string;
	repositoryExternalId: string;
	pullNumber: number;
	reviewCommit: string;
	reviewId: string;
	reviewerId: string;
	now: number;
	/**
	 * The installation connection lifetime at intake, or null when the registry could not
	 * confirm it as the current one. Immutable once written.
	 */
	installationConnection: string | null;
	/** The workspace repository a confirmed binding named at intake; null when unconfirmed. */
	repositoryId: string | null;
	/** The signed submission time as epoch milliseconds, or null when the delivery carried none. */
	submittedAt: number | null;
	/** The registry's evidence epoch of the repository's reachability lifetime, or null. */
	evidenceEpoch: string | null;
}

/**
 * Records the delivery's normalized receipt. True when it is new; false on a duplicate
 * delivery, which must not cause anything to happen twice.
 */
export function recordReviewReceipt(db: Db, input: ReviewReceiptInput): boolean {
	const inserted = db
		.insert(reviewReceipts)
		.values({
			id: input.id,
			provider: input.provider,
			repositoryExternalId: input.repositoryExternalId,
			pullNumber: input.pullNumber,
			reviewCommit: input.reviewCommit,
			reviewId: input.reviewId,
			reviewerId: input.reviewerId,
			receivedAt: input.now,
			installationConnection: input.installationConnection,
			repositoryId: input.repositoryId,
			submittedAt: input.submittedAt,
			evidenceEpoch: input.evidenceEpoch,
		})
		.onConflictDoNothing()
		.returning({ id: reviewReceipts.id })
		.get();
	return inserted !== undefined;
}

/** Resolve the intake's unique tuple and confirm its immutable reviewer. */
export function readReviewReceipt(db: Db, input: ReviewContinuationInput) {
	return db
		.select()
		.from(reviewReceipts)
		.where(
			and(
				eq(reviewReceipts.provider, input.provider),
				eq(reviewReceipts.repositoryExternalId, input.repositoryExternalId),
				eq(reviewReceipts.pullNumber, input.pullNumber),
				eq(reviewReceipts.reviewCommit, input.reviewCommit),
				eq(reviewReceipts.reviewId, input.reviewId),
				eq(reviewReceipts.reviewerId, input.reviewerId),
			),
		)
		.get();
}

export function writeReviewContinuationClaim(db: Db, claim: ReviewContinuationClaim): boolean {
	return (
		db
			.update(reviewReceipts)
			.set({ admissionClaim: claim })
			.where(
				and(eq(reviewReceipts.id, claim.evidence.receiptId), isNull(reviewReceipts.admissionClaim)),
			)
			.returning({ id: reviewReceipts.id })
			.get() !== undefined
	);
}
