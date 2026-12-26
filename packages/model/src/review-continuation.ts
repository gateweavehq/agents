import * as v from "valibot";
import {
	array,
	check,
	gtValue,
	integer,
	isoDateTime,
	matching,
	maxLength,
	minLength,
	pipe,
	string,
} from "./schema";

export const canonicalGitHubId = pipe(string(), matching(/^[1-9]\d{0,19}$/));

/** The millisecond representation used by consent, receipts and provider admission. */
export const reviewTimestamp = pipe(integer(), gtValue(0));

// Seconds, and no digit past the millisecond but zeros.
const MILLISECOND_EXACT = /:\d{2}:\d{2}(?:\.\d{1,3}0*)?Z$/;

/** Require seconds and an instant that can be represented exactly in milliseconds. */
export const githubReviewSubmissionTime = pipe(
	isoDateTime(),
	check((value: string) => MILLISECOND_EXACT.test(value), "Invalid input"),
	v.transform(Date.parse),
	reviewTimestamp,
);

/** The workspace owner's designated reviewers. An empty list revokes consent. */
export const reviewContinuationReviewers = pipe(
	array(canonicalGitHubId),
	maxLength(20),
	v.transform((ids: string[]) =>
		[...new Set(ids)].sort((a, b) => a.length - b.length || a.localeCompare(b)),
	),
);

/**
 * A registry row's id, as `registryId` in inputs.ts reads one. The registry reads its row ids
 * with this one; that one stays on zod only inside the zod objects that still hold it.
 */
export const registryRowId = pipe(string(), minLength(1), maxLength(64));
