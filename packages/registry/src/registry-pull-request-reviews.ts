import {
	registryRowId as id,
	type PullRequestReview,
	type ReviewCounts,
	type ReviewDelivery,
	reviewCounts,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { textUpTo } from "./inline-checks";
import {
	listReviews,
	recordReviewCounts,
	reviewOfConversation,
	reviewRepository,
	skipReview,
} from "./pull-request-reviews";
import type { Db } from "./state";
import { deliveryOf } from "./triggers";

type Write = <T>(fn: () => T) => T;

/** The pull-request review bookkeeping RPC area of one registry. */
export class RegistryPullRequestReviews {
	readonly #db: Db;
	readonly #write: Write;

	constructor({ db, write }: { db: Db; write: Write }) {
		this.#db = db;
		this.#write = write;
	}

	/**
	 * What the review a conversation was opened for is of, for the runtime alone: the repository to
	 * check out, the pull request and the head it is reviewed at. Null once the review has had its
	 * run, or when the conversation is not a review's.
	 */
	reviewDelivery(conversationId: string, attemptId?: string): ReviewDelivery | null {
		const conversation = zodParse(id, conversationId);
		const attempt = attemptId === undefined ? null : zodParse(id, attemptId);
		const review = reviewOfConversation(this.#db, conversation);
		if (review?.status !== "queued") return null;
		if (!deliveryOf(this.#db, conversation, attempt)) return null;
		const repository = reviewRepository(this.#db, review);
		if ("problem" in repository) return null;
		return {
			repository,
			number: review.number,
			head: review.head,
			draft: review.draft,
			draftReason: review.draftReason,
		};
	}

	/**
	 * Ends a review as never reviewed, with why: the pull request closed, its head is gone, or its
	 * diff is too large. For the runtime alone. False when the conversation has no such review.
	 */
	skipReviewOf(conversationId: string, reason: string): boolean {
		const conversation = zodParse(id, conversationId);
		const why = zodParse(textUpTo(500), reason);
		return this.#write(() => {
			const review = reviewOfConversation(this.#db, conversation);
			if (!review) return false;
			skipReview(this.#db, review, why, Date.now());
			return true;
		});
	}

	/** Keeps what a review found, as counts, while its run goes. For the runtime alone. */
	recordReviewCounts(runId: string, counts: ReviewCounts): boolean {
		const run = zodParse(id, runId);
		const data = zodParse(reviewCounts, counts);
		return this.#write(() => recordReviewCounts(this.#db, run, data, Date.now()));
	}

	/** The workspace's reviews of pull requests, the oldest first. */
	listPullRequestReviews(): PullRequestReview[] {
		return listReviews(this.#db);
	}
}
