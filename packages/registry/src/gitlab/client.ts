/**
 * The little of GitLab's REST API (v4) a scan and an apply need, for gitlab.com or a self-managed GitLab: who
 * a token acts as, the projects it reaches, a branch's head, a commit's tree and raw blobs, and
 * what applying a setup writes: a commit onto a branch and its merge request. An
 * access token goes in `PRIVATE-TOKEN`, which takes personal, project and group tokens alike.
 *
 * GitLab's tree gives Git's blob ids, so files and assets get the same ids and hashes as on
 * GitHub. It does not give sizes; they are 0 here, and a blob too large to keep is found when it
 * is read.
 */
import { MAX_FILE_LENGTH } from "@gateweave/agents-model";
import { array, boolean, number, object, string, zodParse } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import type { SourceFile } from "../scanner";

export interface GitLabAccess {
	/** Such as `https://gitlab.com`, without a trailing slash. */
	baseUrl: string;
	token: string;
	/** Stands in for the global `fetch` in tests. */
	fetch?: typeof fetch;
}

/** A project as the registry keeps it. */
export interface GitLabProject {
	id: string;
	namespace: string;
	path: string;
	defaultBranch: string;
	private: boolean;
}

/** Most projects one connection brings in. */
export const MAX_GITLAB_PROJECTS = 1000;
/** Most tree entries a scan lists: GitLab pages them by 100. */
export const MAX_GITLAB_TREE_ENTRIES = 20_000;
const READS_AT_ONCE = 6;

export class GitLabError extends Error {
	/** GitLab's HTTP status, or 0 when GitLab could not be reached. */
	readonly status: number;

	constructor(message: string, status = 0) {
		super(message);
		this.status = status;
	}
}

/** GitLab's answers, as far as a scan reads them: what else they hold is dropped. */
export const gitlabUserAnswer = object({ username: string(), name: v.nullish(string()) });

export const gitlabProjectAnswer = object({
	id: number(),
	path: string(),
	path_with_namespace: string(),
	namespace: object({ full_path: string() }),
	// An empty repository has no default branch, and nothing to scan.
	default_branch: v.nullish(string()),
	visibility: v.nullish(string()),
	archived: v.nullish(boolean()),
});

export const gitlabBranchAnswer = object({ commit: object({ id: string() }) });

export const gitlabTreeEntryAnswer = object({
	id: string(),
	type: string(),
	path: string(),
	mode: string(),
});

/** Who the token acts as: a person, or a project's or group's bot. */
export async function gitlabUser(access: GitLabAccess): Promise<string> {
	const found = zodParse(gitlabUserAnswer, await json(access, "/user"));
	return found.username;
}

/**
 * The projects the token's user is a member of with at least Reporter access, which can read the
 * repository. Archived and empty projects are left out.
 */
export async function gitlabProjects(
	access: GitLabAccess,
): Promise<{ projects: GitLabProject[]; truncated: boolean }> {
	const projects: GitLabProject[] = [];
	let page: string | null = "1";
	while (page && projects.length < MAX_GITLAB_PROJECTS) {
		const response = await request(
			access,
			`/projects?membership=true&min_access_level=20&archived=false&order_by=id&sort=asc&per_page=100&page=${page}`,
		);
		for (const found of zodParse(array(gitlabProjectAnswer), await response.json())) {
			if (!found.default_branch || found.archived) continue;
			projects.push({
				id: String(found.id),
				namespace: found.namespace.full_path,
				path: found.path,
				defaultBranch: found.default_branch,
				private: found.visibility !== "public",
			});
		}
		page = response.headers.get("x-next-page") || null;
	}
	return {
		projects: projects.slice(0, MAX_GITLAB_PROJECTS),
		truncated: projects.length >= MAX_GITLAB_PROJECTS && page !== null,
	};
}

/** The commit a branch points to. GitLab names trees by commit, so that stands for the tree too. */
export async function gitlabBranchHead(
	access: GitLabAccess,
	projectId: string,
	branchName: string,
): Promise<{ commit: string; tree: string }> {
	const found = zodParse(
		gitlabBranchAnswer,
		await json(
			access,
			`/projects/${encodeURIComponent(projectId)}/repository/branches/${encodeURIComponent(branchName)}`,
		),
	);
	return { commit: found.commit.id, tree: found.commit.id };
}

/** Every file at a commit: blobs and symlinks, without submodules. */
export async function gitlabTree(
	access: GitLabAccess,
	projectId: string,
	commit: string,
): Promise<{ files: SourceFile[]; truncated: boolean }> {
	const files: SourceFile[] = [];
	let entries = 0;
	let next: string | null =
		`/projects/${encodeURIComponent(projectId)}/repository/tree?ref=${encodeURIComponent(commit)}&recursive=true&per_page=100&pagination=keyset`;
	while (next && entries < MAX_GITLAB_TREE_ENTRIES) {
		const response = await request(access, next);
		const page = zodParse(array(gitlabTreeEntryAnswer), await response.json());
		entries += page.length;
		for (const entry of page) {
			if (entry.type !== "blob") continue;
			files.push({ path: entry.path, blob: entry.id, size: 0, symlink: entry.mode === "120000" });
		}
		next = nextLink(access, response.headers.get("link"));
	}
	return { files, truncated: next !== null };
}

/**
 * Texts by blob id; null for a blob that is binary, not UTF-8, or longer than the registry keeps.
 * A few are read at a time.
 */
export async function gitlabTexts(
	access: GitLabAccess,
	projectId: string,
	blobIds: readonly string[],
): Promise<Map<string, string | null>> {
	const texts = new Map<string, string | null>();
	const ids = [...new Set(blobIds)];
	for (let start = 0; start < ids.length; start += READS_AT_ONCE) {
		const batch = ids.slice(start, start + READS_AT_ONCE);
		const read = await Promise.all(batch.map((id) => readBlob(access, projectId, id)));
		for (const [index, id] of batch.entries()) texts.set(id, read[index] ?? null);
	}
	return texts;
}

async function readBlob(
	access: GitLabAccess,
	projectId: string,
	blobId: string,
): Promise<string | null> {
	if (!/^[0-9a-f]{40,64}$/.test(blobId)) throw new GitLabError("GitLab named a blob strangely");
	const response = await request(
		access,
		`/projects/${encodeURIComponent(projectId)}/repository/blobs/${blobId}/raw`,
	);
	const declared = Number(response.headers.get("content-length") ?? "0");
	// UTF-8 takes at least one byte for each character the registry keeps.
	if (declared > MAX_FILE_LENGTH * 4) {
		await response.body?.cancel();
		return null;
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.includes(0)) return null;
	let text: string;
	try {
		text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
	} catch {
		return null;
	}
	return text.length > MAX_FILE_LENGTH ? null : text;
}

/** One file of a commit: written, or with `delete` taken away. */
export type GitLabCommitAction =
	| { action: "create" | "update"; path: string; content: string; mode?: "100644" | "100755" }
	| { action: "delete"; path: string };

/**
 * One commit on `branch`. With `startSha` the branch is new and starts there; without it the
 * commit goes on top of what the branch holds. A branch is never rewritten: no force is sent.
 * Returns the commit's id.
 */
export async function gitlabCommit(
	access: GitLabAccess,
	projectId: string,
	input: {
		branch: string;
		startSha: string | null;
		message: string;
		actions: readonly GitLabCommitAction[];
	},
): Promise<string> {
	const actions = input.actions.map((file) =>
		file.action === "delete"
			? { action: file.action, file_path: file.path }
			: {
					action: file.action,
					file_path: file.path,
					content: file.content,
					encoding: "text",
					...(file.mode === "100755" ? { execute_filemode: true } : {}),
				},
	);
	const response = await request(
		access,
		`/projects/${encodeURIComponent(projectId)}/repository/commits`,
		{
			method: "POST",
			body: {
				branch: input.branch,
				...(input.startSha ? { start_sha: input.startSha } : {}),
				commit_message: input.message,
				actions,
			},
		},
	);
	return zodParse(gitlabCommitAnswer, await writtenAnswer(access, response)).id;
}

/** The commit a branch is at, or null when there is no such branch. */
export async function gitlabBranchCommit(
	access: GitLabAccess,
	projectId: string,
	branchName: string,
): Promise<string | null> {
	try {
		return (await gitlabBranchHead(access, projectId, branchName)).commit;
	} catch (error) {
		if (error instanceof GitLabError && error.status === 404) return null;
		throw error;
	}
}

/** A merge request as a setup's application keeps it. */
export interface GitLabMergeRequest {
	iid: number;
	url: string;
	title: string;
	state: "open" | "closed" | "merged";
	/** The commit its branch is at. */
	head: string;
	headRef: string;
}

const gitlabCommitAnswer = object({ id: string() });

const mergeRequest = object({
	iid: number(),
	web_url: string(),
	title: string(),
	state: string(),
	sha: v.nullish(string()),
	source_branch: string(),
});

function toMergeRequest(answer: unknown): GitLabMergeRequest {
	const found = zodParse(mergeRequest, answer);
	// The address becomes a link on the setup's page, so nothing but a web address may be one.
	if (!/^https?:\/\//i.test(found.web_url)) {
		throw new GitLabError("GitLab gave a merge request a strange address");
	}
	return {
		iid: found.iid,
		url: found.web_url,
		title: found.title,
		// "locked" is a merge under way; until it ends, the request is still open.
		state: found.state === "merged" ? "merged" : found.state === "closed" ? "closed" : "open",
		head: found.sha ?? "",
		headRef: found.source_branch,
	};
}

/** The open merge request from `sourceBranch` into `targetBranch`, or null when there is none. */
export async function gitlabOpenMergeRequestFrom(
	access: GitLabAccess,
	projectId: string,
	sourceBranch: string,
	targetBranch: string,
): Promise<GitLabMergeRequest | null> {
	const query = new URLSearchParams({
		state: "opened",
		source_branch: sourceBranch,
		target_branch: targetBranch,
	});
	const found = zodParse(
		array(mergeRequest),
		await json(access, `/projects/${encodeURIComponent(projectId)}/merge_requests?${query}`),
	);
	return found[0] ? toMergeRequest(found[0]) : null;
}

/** Opens a merge request from `sourceBranch` into `targetBranch`. */
export async function gitlabOpenMergeRequest(
	access: GitLabAccess,
	projectId: string,
	input: { sourceBranch: string; targetBranch: string; title: string; description: string },
): Promise<GitLabMergeRequest> {
	const response = await request(
		access,
		`/projects/${encodeURIComponent(projectId)}/merge_requests`,
		{
			method: "POST",
			body: {
				source_branch: input.sourceBranch,
				target_branch: input.targetBranch,
				title: input.title,
				description: input.description,
				// The branch is the registry's: once merged, nobody needs it.
				remove_source_branch: true,
			},
		},
	);
	return toMergeRequest(await writtenAnswer(access, response));
}

/** A merge request by its number in the project, or null when there is none. */
export async function gitlabMergeRequest(
	access: GitLabAccess,
	projectId: string,
	iid: number,
): Promise<GitLabMergeRequest | null> {
	try {
		const found = await json(
			access,
			`/projects/${encodeURIComponent(projectId)}/merge_requests/${iid}`,
		);
		return toMergeRequest(found);
	} catch (error) {
		if (error instanceof GitLabError && error.status === 404) return null;
		throw error;
	}
}

export async function gitlabUpdateMergeRequest(
	access: GitLabAccess,
	projectId: string,
	iid: number,
	input: { title: string; description: string },
): Promise<GitLabMergeRequest> {
	const response = await request(
		access,
		`/projects/${encodeURIComponent(projectId)}/merge_requests/${iid}`,
		{ method: "PUT", body: { title: input.title, description: input.description } },
	);
	return toMergeRequest(await writtenAnswer(access, response));
}

async function json(access: GitLabAccess, path: string): Promise<unknown> {
	const response = await request(access, path);
	try {
		return await response.json();
	} catch {
		throw new GitLabError(`${access.baseUrl} gave an answer that could not be read`);
	}
}

/** What a write that GitLab took answers with. The time limit also runs while this is read. */
async function writtenAnswer(access: GitLabAccess, response: Response): Promise<unknown> {
	try {
		return await response.json();
	} catch (error) {
		if (isTimeout(error)) throw unansweredWrite(access);
		throw error;
	}
}

function isTimeout(error: unknown): boolean {
	return error instanceof Error && error.name === "TimeoutError";
}

function unansweredWrite(access: GitLabAccess): GitLabError {
	return new GitLabError(
		`${access.baseUrl} gave no answer. The change may have been made; look there before trying again`,
	);
}

/** Scans share these calls with the pages and read large listings, so this is not a page's 10 s. */
const TIMEOUT_MS = 30_000;

/** Why GitLab refused a write: the token reads, but applying a setup needs more. */
const CANNOT_WRITE =
	"The token cannot write here. Applying a setup needs the api scope and at least the Developer role";

/**
 * A request to the API, with GitLab's refusals in words a person can act on. Writes send a JSON
 * body; their 403 names what writing needs, which reading does not.
 */
async function request(
	access: GitLabAccess,
	path: string,
	write?: { method: "POST" | "PUT"; body: unknown },
): Promise<Response> {
	let response: Response;
	try {
		response = await (access.fetch ?? fetch)(`${access.baseUrl}/api/v4${path}`, {
			method: write?.method ?? "GET",
			headers: {
				"PRIVATE-TOKEN": access.token,
				Accept: "application/json",
				...(write ? { "Content-Type": "application/json" } : {}),
			},
			...(write ? { body: JSON.stringify(write.body) } : {}),
			// A redirect would send the token somewhere else.
			redirect: "manual",
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch (error) {
		if (write && isTimeout(error)) throw unansweredWrite(access);
		throw new GitLabError(`${access.baseUrl} could not be reached`);
	}
	if (response.ok) return response;
	const status = response.status;
	// GitLab explains a refused write, such as a branch that already exists, in `message`.
	let explained: string | null = null;
	if (write) explained = await refusalOf(response, access.token);
	else await response.body?.cancel();
	if (status === 401) throw new GitLabError("GitLab did not accept the token", status);
	if (status === 403) {
		throw new GitLabError(
			write ? CANNOT_WRITE : "The token cannot read this; it needs read_api and read_repository",
			status,
		);
	}
	if (status === 404) throw new GitLabError("GitLab has nothing at that address", status);
	if (status === 429) {
		throw new GitLabError("GitLab's limit on requests was reached; try again later", status);
	}
	if (status >= 300 && status < 400) {
		throw new GitLabError(
			`${access.baseUrl} redirects elsewhere; enter the GitLab's own address`,
			status,
		);
	}
	throw new GitLabError(
		explained
			? `GitLab refused the change: ${explained}`
			: `GitLab answered with an error (${status})`,
		status,
	);
}

/** GitLab's short reason for a refused write, kept to one line of plain text. */
async function refusalOf(response: Response, token: string): Promise<string | null> {
	const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
	const message = body?.message;
	const text =
		typeof message === "string"
			? message
			: Array.isArray(message)
				? message.filter((part) => typeof part === "string").join("; ")
				: null;
	// It is shown and logged, so a GitLab that repeats the token must not get it that far.
	return text ? text.replaceAll(token, "[token]").replace(/\s+/g, " ").slice(0, 300) : null;
}

/** The next page of a keyset listing, from GitLab's `Link` header, on the same GitLab only. */
function nextLink(access: GitLabAccess, header: string | null): string | null {
	const match = header ? /<([^>]+)>;\s*rel="next"/.exec(header) : null;
	if (!match?.[1]) return null;
	const prefix = `${access.baseUrl}/api/v4`;
	return match[1].startsWith(`${prefix}/`) ? match[1].slice(prefix.length) : null;
}
