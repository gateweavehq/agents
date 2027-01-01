// Reading a pull request for someone with no GitHub access of their own (AGT-324): one exact
// snapshot, its head and base named by commit, and the files it changes. The head is read before
// and after the files are listed, and every file listed must name the commit it was listed at, so
// a list is never a mix of two heads, even one that moved and came back.
import {
	array,
	boolean,
	gtValue,
	integer,
	matching,
	minValue,
	number,
	object,
	picklist,
	pipe,
	string,
	zodParse,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { GitHubError, request, send } from "./app";
import type { RepositoryName } from "./contents";
import { pagination } from "./review-admission";

/** GitHub lists at most this many files of a pull request, 100 to a page. */
export const PULL_FILES_LIMIT = 3000;
const PAGE = 100;

const objectId = pipe(string(), matching(/^[0-9a-f]{40}$/));
const count = () => pipe(integer(), minValue(0));
const pullSchema = object({
	number: pipe(integer(), gtValue(0)),
	state: picklist(["open", "closed"]),
	draft: v.optional(boolean()),
	merged: v.optional(boolean()),
	merged_at: v.nullish(string()),
	title: string(),
	body: v.nullish(string()),
	changed_files: count(),
	head: object({ sha: objectId, repo: v.nullable(object({ id: number() })) }),
	base: object({ sha: objectId, repo: object({ id: number() }) }),
});
const fileSchema = object({
	filename: string(),
	status: string(),
	additions: count(),
	deletions: count(),
	changes: v.optional(count()),
	previous_filename: v.optional(string()),
	patch: v.optional(string()),
	/** Ends in `?ref=` the commit the entry was listed at: the head, or the merge base for a removed file. */
	contents_url: string(),
});
const fileList = array(fileSchema);
const compareSchema = object({ merge_base_commit: object({ sha: objectId }) });

const listedPull = object({
	number: pipe(integer(), gtValue(0)),
	title: string(),
	user: v.nullable(object({ login: string() })),
	draft: v.optional(boolean()),
	head: object({ sha: objectId }),
	base: object({ sha: objectId }),
	updated_at: string(),
});
const pullList = array(listedPull);

/** Pull requests on one page of a list, and the most pages one list is followed for. */
export const PULL_LIST_PAGE = 30;
export const PULL_LIST_MAX_PAGES = 20;

/** One row of a repository's list of pull requests. */
export interface ListedPull {
	number: number;
	title: string;
	/** Null when GitHub names no account, as for one that was deleted. */
	author: string | null;
	draft: boolean;
	head: string;
	base: string;
	updatedAt: string;
}

/**
 * One page of a repository's pull requests, newest first. `seen` holds the numbers the earlier
 * pages gave: a number listed twice, within the page or across them, fails the read, and so does
 * a Link that does not lead to the very next page. The URL in Link is never requested.
 */
export async function listPulls(
	token: string,
	repository: RepositoryName,
	state: "open" | "closed" | "all",
	page: number,
	seen: readonly number[] = [],
): Promise<{ pulls: ListedPull[]; more: boolean }> {
	const response = await send(
		`${repositoryPath(repository)}/pulls?state=${state}&per_page=${PULL_LIST_PAGE}&page=${page}`,
		token,
	);
	const listed = zodParse(pullList, await response.json());
	const links = pagination(response.headers.get("link"), page);
	if (links === null || (links.next && listed.length === 0)) {
		throw new GitHubError(502, "GitHub's list of pull requests does not lead onwards");
	}
	const numbers = new Set(seen);
	for (const { number } of listed) {
		if (numbers.has(number)) throw new GitHubError(502, "GitHub listed a pull request twice");
		numbers.add(number);
	}
	return {
		more: links.next,
		pulls: listed.map((pull) => ({
			number: pull.number,
			title: pull.title,
			author: pull.user?.login ?? null,
			draft: pull.draft ?? false,
			head: pull.head.sha,
			base: pull.base.sha,
			updatedAt: pull.updated_at,
		})),
	};
}

/** GitHub's answers this file reads, for the test that reads them as zod did. */
export const codePullSchemas = { pullSchema, fileList, compareSchema };

/** One file a pull request changes, with its patch when GitHub gives one. */
export interface PullFile {
	path: string;
	status: string;
	additions: number;
	deletions: number;
	previousPath?: string;
	/** GitHub leaves it out for a binary file and for one whose diff is too large to show. */
	patch?: string;
}

/** A pull request at one head: everything read is about that head and nothing else. */
export interface PullSnapshot {
	number: number;
	state: "open" | "closed";
	draft: boolean;
	merged: boolean;
	head: string;
	base: string;
	mergeBase: string;
	/** Whether its branch is in another repository, a fork, read here through this one. */
	fromFork: boolean;
	title: string;
	body: string;
	changedFiles: number;
	files: PullFile[];
	/** False when GitHub's list stopped at its limit or named fewer files than the count. */
	filesComplete: boolean;
	incompleteReason?: "file_limit_3000" | "count_mismatch";
}

export type PullRead =
	| { status: "read"; pull: PullSnapshot }
	| { status: "missing" }
	/** The head moved while the files were listed, twice (or the list named another commit). */
	| { status: "head_moved" };

function repositoryPath({ owner, name }: RepositoryName) {
	return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

async function pullAt(token: string, repository: RepositoryName, number: number) {
	try {
		return zodParse(
			pullSchema,
			await request(`${repositoryPath(repository)}/pulls/${number}`, token),
		);
	} catch (error) {
		if (error instanceof GitHubError && error.status === 404) return null;
		throw error;
	}
}

/** The commit a listed file names in its `contents_url`, or null when it names none. */
function listedAt(contentsUrl: string): string | null {
	try {
		return new URL(contentsUrl).searchParams.get("ref");
	} catch {
		return null;
	}
}

async function filesOf(token: string, repository: RepositoryName, number: number) {
	const files: PullFile[] = [];
	const at: { removed: boolean; ref: string | null }[] = [];
	const seen = new Set<string>();
	for (let page = 1; page <= PULL_FILES_LIMIT / PAGE; page++) {
		const listed = zodParse(
			fileList,
			await request(
				`${repositoryPath(repository)}/pulls/${number}/files?per_page=${PAGE}&page=${page}`,
				token,
			),
		);
		for (const file of listed) {
			// A page that repeats a file is not a list Gateweave can trust.
			if (seen.has(file.filename)) {
				throw new GitHubError(502, "GitHub listed a pull request's file twice");
			}
			seen.add(file.filename);
			files.push({
				path: file.filename,
				status: file.status,
				additions: file.additions,
				deletions: file.deletions,
				...(file.previous_filename === undefined ? {} : { previousPath: file.previous_filename }),
				...(file.patch === undefined ? {} : { patch: file.patch }),
			});
			at.push({ removed: file.status === "removed", ref: listedAt(file.contents_url) });
		}
		if (listed.length < PAGE) break;
	}
	return { files, at };
}

/**
 * A pull request of this repository, read at one head: its state, head and base commits, the
 * commit where its branch left the base, and the files it changes with their patches. A fork's
 * head is read through this repository (GitHub keeps it under `refs/pull/N/head`), never the fork.
 */
export async function pullSnapshot(
	token: string,
	repository: RepositoryName,
	number: number,
): Promise<PullRead> {
	for (let attempt = 0; attempt < 2; attempt++) {
		const before = await pullAt(token, repository, number);
		if (!before) return { status: "missing" };
		const { files, at } = await filesOf(token, repository, number);
		const after = await pullAt(token, repository, number);
		if (!after) return { status: "missing" };
		if (after.head.sha !== before.head.sha || after.base.sha !== before.base.sha) continue;
		const { merge_base_commit } = zodParse(
			compareSchema,
			await request(
				`${repositoryPath(repository)}/compare/${after.base.sha}...${after.head.sha}?per_page=1&page=1`,
				token,
			),
		);
		// The files API follows the live pull request: each page must have been listed at this head
		// (and a removed file against this merge base), or the list is not this snapshot.
		const pinned = at.every(
			({ removed, ref }) => ref === (removed ? merge_base_commit.sha : after.head.sha),
		);
		if (!pinned) continue;
		const limited = files.length >= PULL_FILES_LIMIT;
		const mismatch = !limited && files.length !== after.changed_files;
		return {
			status: "read",
			pull: {
				number: after.number,
				state: after.state,
				draft: after.draft ?? false,
				merged: after.merged ?? (after.merged_at !== null && after.merged_at !== undefined),
				head: after.head.sha,
				base: after.base.sha,
				mergeBase: merge_base_commit.sha,
				fromFork: after.head.repo === null || after.head.repo.id !== after.base.repo.id,
				title: after.title,
				body: after.body ?? "",
				changedFiles: after.changed_files,
				files,
				filesComplete: !limited && !mismatch,
				...(limited
					? { incompleteReason: "file_limit_3000" as const }
					: mismatch
						? { incompleteReason: "count_mismatch" as const }
						: {}),
			},
		};
	}
	return { status: "head_moved" };
}
