import {
	canonicalGitHubId,
	githubReviewSubmissionTime,
	reviewTimestamp,
} from "@gateweave/agents-model";
import {
	array,
	booleanLiteral,
	check,
	matching,
	maxLength,
	minLength,
	object,
	picklist,
	pipe,
	string,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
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
	// GitHub's own rule for a number (provider-id.ts).
	pullNumber: positiveNumber,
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

export const admissionPull = object({
	number: positiveNumber,
	state: picklist(["open"]),
	draft: booleanLiteral(false),
	head: object({ sha: commitSha, ref: string(), repo: providerRepository }),
	base: object({ repo: providerRepository }),
});

const reviewSchema = object({
	id: providerId,
	state: string(),
	commit_id: v.nullable(string()),
	submitted_at: v.nullish(string()),
	user: v.nullable(object({ id: providerId, type: string(), login: string() })),
});
export const reviewPage = pipe(array(reviewSchema), maxLength(100));
const decisiveState = picklist(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

export const permissionAnswer = object({
	permission: string(),
	user: object({ id: providerId }),
});

// GitHub's reviews are chronological. A malformed continuation is refused instead of guessing
// whether a later decision exists; the URL in Link is never used for a request.
export function pagination(
	link: string | null,
	page: number,
): { next: boolean; last?: number } | null {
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
		const result = v.safeParse(admissionPull, await (await send(pullPath, token, init)).json());
		if (
			!result.success ||
			result.output.number !== coordinates.pullNumber ||
			result.output.head.sha !== coordinates.commitSha ||
			result.output.head.ref !== coordinates.branchRef ||
			result.output.head.repo.id !== coordinates.repositoryId ||
			result.output.base.repo.id !== coordinates.repositoryId
		)
			return { eligible: false, reason: "pull_request" };
	} catch {
		return { eligible: false, reason: "pull_request" };
	}

	let selected: (v.InferOutput<typeof reviewSchema> & { submittedAt: number }) | undefined;
	try {
		const seen = new Set<string>();
		let knownLast = 1;
		for (let page = 1; page <= 5; page++) {
			const response = await send(`${pullPath}/reviews?per_page=100&page=${page}`, token, init);
			const parsedReviews = v.safeParse(reviewPage, await response.json());
			const links = pagination(response.headers.get("link"), page);
			if (!parsedReviews.success || links === null) {
				return { eligible: false, reason: "reviews" };
			}
			knownLast = Math.max(knownLast, links.last ?? page, links.next ? page + 1 : page);
			if (
				((page > 1 || links.next) && parsedReviews.output.length === 0) ||
				(!links.next && knownLast > page)
			) {
				return { eligible: false, reason: "reviews" };
			}
			for (const review of parsedReviews.output) {
				if (seen.has(review.id)) return { eligible: false, reason: "reviews" };
				seen.add(review.id);
				if (review.user?.id !== coordinates.reviewerId) continue;
				if (review.state === "COMMENTED" || review.state === "PENDING") continue;
				const submission = v.safeParse(githubReviewSubmissionTime, review.submitted_at);
				if (
					!v.is(decisiveState, review.state) ||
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
		const permission = v.safeParse(permissionAnswer, await response.json());
		if (
			!permission.success ||
			permission.output.user.id !== coordinates.reviewerId ||
			(permission.output.permission !== "write" && permission.output.permission !== "admin")
		)
			return { eligible: false, reason: "permission" };
	} catch {
		return { eligible: false, reason: "permission" };
	}

	return { eligible: true, verified: coordinates };
}
