import { z } from "zod";

export const canonicalGitHubId = z.string().regex(/^[1-9]\d{0,19}$/);

/** The millisecond representation used by consent, receipts and provider admission. */
export const reviewTimestamp = z.number().int().positive();

/** Require seconds and an instant that can be represented exactly in milliseconds. */
export const githubReviewSubmissionTime = z.iso
	.datetime()
	.refine((value) => /:\d{2}:\d{2}(?:\.\d{1,3}0*)?Z$/.test(value))
	.transform(Date.parse)
	.pipe(reviewTimestamp);

/** The workspace owner's designated reviewers. An empty list revokes consent. */
export const reviewContinuationReviewers = z
	.array(canonicalGitHubId)
	.max(20)
	.transform((ids) => [...new Set(ids)].sort((a, b) => a.length - b.length || a.localeCompare(b)));
