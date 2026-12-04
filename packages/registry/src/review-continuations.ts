/**
 * The durable receipts of signed `pull_request_review` deliveries, extraction only. A receipt
 * is evidence that a human review exists; nothing here admits or starts anything. Admission,
 * permission checks and the one bounded turn are later slices of the same design.
 */
import { reviewReceipts } from "./db/schema";
import type { Db } from "./state";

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
