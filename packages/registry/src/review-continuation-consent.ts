import {
	canonicalGitHubId,
	registryId,
	reviewContinuationReviewers,
	reviewTimestamp,
} from "@gateweave/agents-model";
import { z } from "zod";

export const REVIEW_CONTINUATION_CONSENT = "review-continuation-consent:";

export const reviewContinuationRepositoryBinding = z.object({
	repositoryId: registryId,
	externalId: canonicalGitHubId,
	installationId: z.string().min(1).max(100),
	connection: z.string().min(1).max(100),
	epoch: z.string().max(100),
});
export type ReviewContinuationRepositoryBinding = z.infer<
	typeof reviewContinuationRepositoryBinding
>;

export const reviewContinuationObservation = reviewContinuationRepositoryBinding.extend({
	policyRevision: z.uuid().nullable(),
});
export type ReviewContinuationObservation = z.infer<typeof reviewContinuationObservation>;

export const storedReviewContinuationConsent = reviewContinuationRepositoryBinding.extend({
	registryId: z.string().regex(/^[0-9a-f]{64}$/),
	revision: z.uuid(),
	reviewers: reviewContinuationReviewers,
	by: registryId,
	at: reviewTimestamp,
});
export type ReviewContinuationConsent = z.infer<typeof storedReviewContinuationConsent>;

export function sameReviewContinuationBinding(
	a: ReviewContinuationRepositoryBinding,
	b: ReviewContinuationRepositoryBinding,
): boolean {
	return (
		a.repositoryId === b.repositoryId &&
		a.externalId === b.externalId &&
		a.installationId === b.installationId &&
		a.connection === b.connection &&
		a.epoch === b.epoch
	);
}
