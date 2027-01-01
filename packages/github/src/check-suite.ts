/**
 * The reads made before a failed check suite may count: the pull request as GitHub has it now,
 * and the latest check runs of the suite. Nothing here writes.
 */
import {
	array,
	integer,
	matching,
	maxLength,
	object,
	picklist,
	pipe,
	string,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { GitHubError, request } from "./app";
import type { RepositoryName } from "./contents";
import { positiveNumber, providerId, providerRepository } from "./provider-id";

const commitSha = pipe(string(), matching(/^[0-9a-f]{40}$/));

const pullNow = object({
	state: picklist(["open", "closed"]),
	head: object({ sha: commitSha, ref: string(), repo: v.nullable(providerRepository) }),
	base: object({ repo: providerRepository }),
});

const checkRunPage = object({
	total_count: pipe(integer(), v.minValue(0)),
	check_runs: pipe(
		array(
			object({
				name: pipe(string(), maxLength(1000)),
				head_sha: commitSha,
				status: string(),
				conclusion: v.nullable(string()),
				app: v.nullable(object({ id: positiveNumber })),
				// What the check says of itself: text from outside, cut before it goes anywhere.
				output: v.optional(
					v.nullable(object({ title: v.nullish(string()), summary: v.nullish(string()) })),
				),
			}),
		),
		maxLength(100),
	),
});

export interface PullRequestNow {
	open: boolean;
	head: string;
	branch: string;
	/** Null when the head's repository is gone. */
	headRepositoryId: string | null;
	baseRepositoryId: string;
}

export interface CheckRunNow {
	appId: number | null;
	name: string;
	head: string;
	status: string;
	conclusion: string | null;
	title: string | null;
	summary: string | null;
}

const path = ({ owner, name }: RepositoryName) =>
	`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

/** Null when GitHub has no such pull request. */
export async function pullRequestNow(
	token: string,
	repository: RepositoryName,
	pullNumber: number,
): Promise<PullRequestNow | null> {
	let answer: unknown;
	try {
		answer = await request(`${path(repository)}/pulls/${pullNumber}`, token);
	} catch (error) {
		if (error instanceof GitHubError && error.status === 404) return null;
		throw error;
	}
	const { state, head, base } = v.parse(pullNow, answer);
	return {
		open: state === "open",
		head: head.sha,
		branch: head.ref,
		headRepositoryId: head.repo?.id ?? null,
		baseRepositoryId: base.repo.id,
	};
}

/** The most kept of a check's title or summary. */
const OUTPUT_LIMIT = 2000;

/** GitHub's limit for a page, and how many pages are read before a suite is too large to judge. */
const PER_PAGE = 100;
const PAGES = 3;

/**
 * The latest run of each check in the suite. Null when GitHub has no such suite, `too_many` when
 * not all of them were read.
 */
export async function checkSuiteRuns(
	token: string,
	repository: RepositoryName,
	suiteId: string,
): Promise<CheckRunNow[] | "too_many" | null> {
	const id = v.parse(providerId, Number(suiteId));
	const found: CheckRunNow[] = [];
	for (let page = 1; page <= PAGES; page++) {
		let answer: unknown;
		try {
			answer = await request(
				`${path(repository)}/check-suites/${id}/check-runs?filter=latest&per_page=${PER_PAGE}&page=${page}`,
				token,
			);
		} catch (error) {
			if (error instanceof GitHubError && error.status === 404) return null;
			throw error;
		}
		const { total_count, check_runs } = v.parse(checkRunPage, answer);
		for (const run of check_runs) {
			found.push({
				appId: run.app?.id ?? null,
				name: run.name,
				head: run.head_sha,
				status: run.status,
				conclusion: run.conclusion,
				title: run.output?.title?.slice(0, OUTPUT_LIMIT) ?? null,
				summary: run.output?.summary?.slice(0, OUTPUT_LIMIT) ?? null,
			});
		}
		if (found.length >= total_count) return found;
		if (check_runs.length < PER_PAGE) break;
	}
	return "too_many";
}
