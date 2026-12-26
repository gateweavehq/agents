import {
	canonicalGitHubId,
	githubReviewSubmissionTime,
	reviewTimestamp,
} from "@gateweave/agents-model";
import {
	check,
	gtValue,
	integer,
	matching,
	maxValue,
	minLength,
	object,
	pipe,
	string,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
// GitHub's own answers (the pull request, its reviews, a permission) are read with zod, as the
// provider ids in provider-id.ts are: that family has not moved yet (AGT-391).
import { z } from "zod";
import { send } from "./app";
import { positiveNumber, providerId, providerRepository } from "./provider-id";

const segment = pipe(
	string(),
	matching(/^[A-Za-z0-9_.-]+$/),
	check((value: string) => value !== "." && value !== "..", "Invalid input"),
);
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const commitSha = pipe(string(), matching(COMMIT_SHA));
export const reviewAdmissionExpected = object({
	owner: segment,
	repo: segment,
	repositoryId: canonicalGitHubId,
	// positiveNumber's rule (provider-id.ts), which reads GitHub's own answers and stays on zod:
	// its `.safe()` checked the int's bound a second time, in the same words.
	pullNumber: pipe(
		integer(),
		gtValue(0),
		maxValue(Number.MAX_SAFE_INTEGER, `Too big: expected int to be <=${Number.MAX_SAFE_INTEGER}`),
	),
	commitSha,
	branchRef: pipe(string(), minLength(1)),
	reviewId: canonicalGitHubId,
	reviewerId: canonicalGitHubId,
	submittedAt: reviewTimestamp,
});

/** Coordinates supplied by a trusted caller; this package does not establish local ownership. */
export type ReviewAdmissionExpected = v.InferOutput<typeof reviewAdmissionExpected>;

export type ReviewAdmissionOutcome =
	| { eligible: true; verified: ReviewAdmissionExpected }
	| { eligible: false; reason: "invalid_expected" | "pull_request" | "reviews" | "permission" };

const pullSchema = z.object({
	number: positiveNumber,
	state: z.literal("open"),
	draft: z.literal(false),
	head: z.object({ sha: z.string().regex(COMMIT_SHA), ref: z.string(), repo: providerRepository }),
	base: z.object({ repo: providerRepository }),
});

const reviewSchema = z.object({
	id: providerId,
	state: z.string(),
	commit_id: z.string().nullable(),
	submitted_at: z.string().nullish(),
	user: z.object({ id: providerId, type: z.string(), login: z.string() }).nullable(),
});
const reviewPageSchema = z.array(reviewSchema).max(100);
const decisiveState = z.enum(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

const permissionSchema = z.object({
	permission: z.string(),
	user: z.object({ id: providerId }),
});

// GitHub's reviews are chronological. A malformed continuation is refused instead of guessing
// whether a later decision exists; the URL in Link is never used for a request.
function pagination(link: string | null, page: number): { next: boolean; last?: number } | null {
	if (link === null) return { next: false };
	const links = new Map<string, number>();
	for (const part of link.split(",")) {
		const [, url, relation] = /^\s*<([^>]+)>;\s*rel="(next|prev|first|last)"\s*$/.exec(part) ?? [];
		if (!url || !relation || links.has(relation)) return null;
		const target = new URL(url).searchParams.get("page");
		if (target === null || !/^[1-9]\d*$/.test(target) || !Number.isSafeInteger(Number(target))) {
			return null;
		}
		links.set(relation, Number(target));
	}
	const next = links.get("next");
	const last = links.get("last");
	if (next !== undefined && next !== page + 1) return null;
	if (last !== undefined && (last < page || last > page !== (next !== undefined))) return null;
	return last === undefined ? { next: next !== undefined } : { next: next !== undefined, last };
}

/**
 * Current GitHub provider facts, subject to change between these reads and any later action.
 * The caller supplies an installation token with Metadata read and Pull requests read access.
 * GitHub's legacy permission field reports maintain as write and triage as read. GitHub may
 * describe machine accounts as User, so this result cannot distinguish those from people.
 */
export async function checkReviewAdmission(
	token: string,
	expected: ReviewAdmissionExpected,
): Promise<ReviewAdmissionOutcome> {
	const parsed = v.safeParse(reviewAdmissionExpected, expected);
	if (!parsed.success) return { eligible: false, reason: "invalid_expected" };
	const coordinates = parsed.output;
	const root = `/repos/${encodeURIComponent(coordinates.owner)}/${encodeURIComponent(coordinates.repo)}`;
	const pullPath = `${root}/pulls/${coordinates.pullNumber}`;
	const init: RequestInit = { redirect: "manual" };

	try {
		// Parse only after the body has been read; neither parsing errors nor provider text escape.
		const result = pullSchema.safeParse(await (await send(pullPath, token, init)).json());
		if (
			!result.success ||
			result.data.number !== coordinates.pullNumber ||
			result.data.head.sha !== coordinates.commitSha ||
			result.data.head.ref !== coordinates.branchRef ||
			result.data.head.repo.id !== coordinates.repositoryId ||
			result.data.base.repo.id !== coordinates.repositoryId
		)
			return { eligible: false, reason: "pull_request" };
	} catch {
		return { eligible: false, reason: "pull_request" };
	}

	let selected: (z.infer<typeof reviewSchema> & { submittedAt: number }) | undefined;
	try {
		const seen = new Set<string>();
		let knownLast = 1;
		for (let page = 1; page <= 5; page++) {
			const response = await send(`${pullPath}/reviews?per_page=100&page=${page}`, token, init);
			const parsedReviews = reviewPageSchema.safeParse(await response.json());
			const links = pagination(response.headers.get("link"), page);
			if (!parsedReviews.success || links === null) {
				return { eligible: false, reason: "reviews" };
			}
			knownLast = Math.max(knownLast, links.last ?? page, links.next ? page + 1 : page);
			if (
				((page > 1 || links.next) && parsedReviews.data.length === 0) ||
				(!links.next && knownLast > page)
			) {
				return { eligible: false, reason: "reviews" };
			}
			for (const review of parsedReviews.data) {
				if (seen.has(review.id)) return { eligible: false, reason: "reviews" };
				seen.add(review.id);
				if (review.user?.id !== coordinates.reviewerId) continue;
				if (review.state === "COMMENTED" || review.state === "PENDING") continue;
				const submission = v.safeParse(githubReviewSubmissionTime, review.submitted_at);
				if (
					!decisiveState.safeParse(review.state).success ||
					!v.is(commitSha, review.commit_id) ||
					!submission.success
				)
					return { eligible: false, reason: "reviews" };
				selected = { ...review, submittedAt: submission.output };
			}
			if (!links.next) break;
			if (page === 5) return { eligible: false, reason: "reviews" };
		}
		if (
			selected?.id !== coordinates.reviewId ||
			selected.state !== "CHANGES_REQUESTED" ||
			selected.commit_id !== coordinates.commitSha ||
			selected.submittedAt !== coordinates.submittedAt ||
			selected.user?.type !== "User" ||
			!v.is(segment, selected.user.login)
		)
			return { eligible: false, reason: "reviews" };
	} catch {
		return { eligible: false, reason: "reviews" };
	}

	try {
		const response = await send(
			`${root}/collaborators/${encodeURIComponent(selected.user.login)}/permission`,
			token,
			init,
		);
		const permission = permissionSchema.safeParse(await response.json());
		if (
			!permission.success ||
			permission.data.user.id !== coordinates.reviewerId ||
			(permission.data.permission !== "write" && permission.data.permission !== "admin")
		)
			return { eligible: false, reason: "permission" };
	} catch {
		return { eligible: false, reason: "permission" };
	}

	return { eligible: true, verified: coordinates };
}
