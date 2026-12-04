import { z } from "zod";

export const canonicalGitHubId = z.string().regex(/^[1-9]\d{0,19}$/);

/** The workspace owner's designated reviewers. An empty list revokes consent. */
export const reviewContinuationReviewers = z
	.array(canonicalGitHubId)
	.max(20)
	.transform((ids) => [...new Set(ids)].sort((a, b) => a.length - b.length || a.localeCompare(b)));
