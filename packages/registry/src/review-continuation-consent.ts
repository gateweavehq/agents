import {
	canonicalGitHubId,
	registryRowId,
	reviewContinuationReviewers,
	reviewTimestamp,
} from "@gateweave/agents-model";
import {
	matching,
	maxLength,
	minLength,
	object,
	pipe,
	string,
	uuid,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";

export const REVIEW_CONTINUATION_CONSENT = "review-continuation-consent:";

const bindingEntries = {
	repositoryId: registryRowId,
	externalId: canonicalGitHubId,
	installationId: pipe(string(), minLength(1), maxLength(100)),
	connection: pipe(string(), minLength(1), maxLength(100)),
	epoch: pipe(string(), maxLength(100)),
};

export const reviewContinuationRepositoryBinding = object(bindingEntries);
export type ReviewContinuationRepositoryBinding = v.InferOutput<
	typeof reviewContinuationRepositoryBinding
>;

export const reviewContinuationObservation = object({
	...bindingEntries,
	policyRevision: v.nullable(uuid()),
});
export type ReviewContinuationObservation = v.InferOutput<typeof reviewContinuationObservation>;

export const storedReviewContinuationConsent = object({
	...bindingEntries,
	registryId: pipe(string(), matching(/^[0-9a-f]{64}$/)),
	revision: uuid(),
	reviewers: reviewContinuationReviewers,
	by: registryRowId,
	at: reviewTimestamp,
});
export type ReviewContinuationConsent = v.InferOutput<typeof storedReviewContinuationConsent>;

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
