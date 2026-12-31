// Reading one file of a repository for someone who has no access to GitHub of their own
// (AGT-324). A file is read only at a commit this repository names: a branch or tag is
// resolved through its exact ref first, never handed to GitHub as it is, because a fork
// network shares objects and an arbitrary commit id could read another fork through this one.
import {
	array,
	boolean,
	integer,
	matching,
	minValue,
	object,
	pipe,
	string,
	zodParse,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { GitHubError, request } from "./app";
import type { RepositoryName } from "./contents";
import { readBlob } from "./contents";

/** The largest file `fileAt` returns. */
export const FILE_READ_MAX_BYTES = 1024 * 1024;

/** How many tag objects may stand between a tag's ref and its commit. */
const TAG_DEPTH = 4;

const objectId = pipe(string(), matching(/^[0-9a-f]{40}$/));
const refSchema = object({
	ref: string(),
	object: object({ type: string(), sha: objectId }),
});
const tagSchema = object({ object: object({ type: string(), sha: objectId }) });

function repositoryPath({ owner, name }: RepositoryName) {
	return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

/** A ref's name with its slashes kept, each part encoded. */
const encodeRef = (name: string) => name.split("/").map(encodeURIComponent).join("/");

async function exactRef(token: string, repository: RepositoryName, ref: string) {
	try {
		return zodParse(
			refSchema,
			await request(`${repositoryPath(repository)}/git/ref/${ref}`, token),
		);
	} catch (error) {
		if (error instanceof GitHubError && error.status === 404) return null;
		throw error;
	}
}

/**
 * The commit a branch or tag of this repository points to, or null when it has neither of that
 * name. A branch wins over a tag of the same name, as `git` resolves them. A tag that points at
 * something other than a commit, such as a tree, is null too.
 */
export async function resolveRef(
	token: string,
	repository: RepositoryName,
	name: string,
): Promise<string | null> {
	const branch = await exactRef(token, repository, `heads/${encodeRef(name)}`);
	if (branch) {
		// `git/ref` matches exactly; an answer for another ref is not this branch.
		if (branch.ref !== `refs/heads/${name}` || branch.object.type !== "commit") return null;
		return branch.object.sha;
	}
	const tag = await exactRef(token, repository, `tags/${encodeRef(name)}`);
	if (!tag || tag.ref !== `refs/tags/${name}`) return null;
	let object = tag.object;
	for (let depth = 0; object.type === "tag"; depth++) {
		if (depth === TAG_DEPTH) return null;
		object = zodParse(
			tagSchema,
			await request(`${repositoryPath(repository)}/git/tags/${object.sha}`, token),
		).object;
	}
	return object.type === "commit" ? object.sha : null;
}

/** What one file at one commit came to. */
export type FileRead =
	| { status: "text"; path: string; blob: string; size: number; text: string }
	| { status: "binary"; path: string; blob: string; size: number }
	| { status: "too_large"; path: string; size: number }
	/** A folder, a symlink or a submodule: nothing a reader can take as the file's text. */
	| { status: "not_a_file" }
	/** Deeper than the folder-by-folder walk goes, in a tree too large to list whole. */
	| { status: "path_too_deep"; limit: number }
	| { status: "missing" };

/** The modes of a regular file in a Git tree: plain or executable. Nothing else is read. */
const REGULAR = new Set(["100644", "100755"]);
const FOLDER = "040000";

/**
 * How many folders deep a path may be when the tree is too large to list in one answer and is
 * walked a folder at a time instead. Each folder is a request, and a Worker on the Free plan has
 * 50: the token, the ref, its tags, the commit, the recursive listing and the blob take up to 9,
 * and the read's consent, membership, registry, ledger and audit calls are left room too.
 */
export const PATH_WALK_MAX_DEPTH = 24;

const commitSchema = object({ tree: object({ sha: objectId }) });
const levelSchema = object({
	truncated: boolean(),
	tree: array(
		object({
			path: string(),
			mode: string(),
			type: string(),
			sha: objectId,
			size: v.optional(pipe(integer(), minValue(0))),
		}),
	),
});

/** GitHub's answers and the ids this file reads, for the test that reads them as zod did. */
export const codeReadSchemas = { objectId, refSchema, tagSchema, commitSchema, levelSchema };

type Entry = v.InferOutput<typeof levelSchema>["tree"][number];

/** A tree's entries: one level, or with `recursive` every entry under it by its full path. */
async function listing(
	token: string,
	repository: RepositoryName,
	tree: string,
	recursive: boolean,
) {
	const query = recursive ? "?recursive=1" : "";
	return zodParse(
		levelSchema,
		await request(
			`${repositoryPath(repository)}/git/trees/${zodParse(objectId, tree)}${query}`,
			token,
		),
	);
}

/**
 * One file at a commit this repository named (see `resolveRef`). The path is found in the commit's
 * own trees, so the entry's Git mode proves what it is: only a regular file is read, never a
 * symlink (whose target the contents API would answer with), a submodule or a folder. The bytes
 * are then the blob that entry names, checked against its id. Text is UTF-8; a file that is not,
 * or holds a NUL byte, is binary and returned without its bytes.
 *
 * The whole tree is listed in one request first. Only when GitHub cuts that listing, and the path
 * is not in the part it sent, is the path walked a folder at a time, to `PATH_WALK_MAX_DEPTH`.
 */
export async function fileAt(
	token: string,
	repository: RepositoryName,
	commit: string,
	path: string,
): Promise<FileRead> {
	const at = zodParse(objectId, commit);
	const root = zodParse(
		commitSchema,
		await request(`${repositoryPath(repository)}/git/commits/${at}`, token),
	).tree.sha;
	const whole = await listing(token, repository, root, true);
	const listed = whole.tree.find((each) => each.path === path);
	if (listed) return read(token, repository, path, listed);
	// Not under a symlink, a submodule or a file either: a whole listing names every folder's entries.
	if (!whole.truncated) return { status: "missing" };
	const entry = await walk(token, repository, root, path);
	return "status" in entry ? entry : read(token, repository, path, entry);
}

/** One name in a folder: what Git says it is, and a file's size. */
export interface FolderEntry {
	name: string;
	type: "file" | "folder" | "symlink" | "submodule";
	size?: number;
}

/** What one folder at one commit came to. */
export type FolderRead =
	/** `truncated` is GitHub's own word that it did not send the whole folder. */
	| { status: "listed"; entries: FolderEntry[]; truncated: boolean }
	| { status: "not_a_folder" }
	| { status: "path_too_deep"; limit: number }
	| { status: "missing" };

const SYMLINK = "120000";
const SUBMODULE = "160000";

function folderEntry({ path, mode, size }: Entry): FolderEntry {
	if (mode === FOLDER) return { name: path, type: "folder" };
	if (mode === SUBMODULE) return { name: path, type: "submodule" };
	const type = mode === SYMLINK ? ("symlink" as const) : ("file" as const);
	return { name: path, type, ...(size === undefined ? {} : { size }) };
}

/**
 * One level of a folder at a commit this repository named (see `resolveRef`), the root when
 * `path` is left out. The path is walked through the commit's own trees, so a symlink or a
 * submodule is never followed.
 */
export async function folderAt(
	token: string,
	repository: RepositoryName,
	commit: string,
	path?: string,
): Promise<FolderRead> {
	const at = zodParse(objectId, commit);
	let tree = zodParse(
		commitSchema,
		await request(`${repositoryPath(repository)}/git/commits/${at}`, token),
	).tree.sha;
	if (path !== undefined) {
		const entry = await walk(token, repository, tree, path);
		if ("status" in entry) return entry;
		if (entry.mode !== FOLDER || entry.type !== "tree") return { status: "not_a_folder" };
		tree = entry.sha;
	}
	const level = await listing(token, repository, tree, false);
	return { status: "listed", entries: level.tree.map(folderEntry), truncated: level.truncated };
}

/** The entry at `path`, a folder at a time, for a tree too large to list whole. */
async function walk(
	token: string,
	repository: RepositoryName,
	root: string,
	path: string,
): Promise<Entry | { status: "path_too_deep"; limit: number } | { status: "missing" }> {
	const names = path.split("/");
	if (names.length > PATH_WALK_MAX_DEPTH) {
		return { status: "path_too_deep", limit: PATH_WALK_MAX_DEPTH };
	}
	let tree = root;
	for (const [index, name] of names.entries()) {
		const level = await listing(token, repository, tree, false);
		const entry = level.tree.find((each) => each.path === name);
		if (!entry) {
			// A cut listing cannot prove the entry is not there.
			if (level.truncated) throw new GitHubError(502, "GitHub cut the folder's listing");
			return { status: "missing" };
		}
		if (index === names.length - 1) return entry;
		if (entry.mode !== FOLDER || entry.type !== "tree") return { status: "missing" };
		tree = entry.sha;
	}
	return { status: "missing" };
}

/** The file a tree entry names, when it is a regular file. */
async function read(
	token: string,
	repository: RepositoryName,
	path: string,
	entry: Entry,
): Promise<FileRead> {
	if (!REGULAR.has(entry.mode) || entry.type !== "blob") return { status: "not_a_file" };
	const size = entry.size ?? 0;
	if (size > FILE_READ_MAX_BYTES) return { status: "too_large", path, size };
	const blob = await readBlob(token, repository, entry.sha, FILE_READ_MAX_BYTES);
	if (!blob.read) return { status: "too_large", path, size: blob.size ?? size };
	const text = utf8(blob.bytes);
	if (text === null) return { status: "binary", path, blob: entry.sha, size: blob.size };
	return { status: "text", path, blob: entry.sha, size: blob.size, text };
}

/** The bytes as text, a byte order mark kept as it is, or null when they are not UTF-8 text. */
function utf8(bytes: Uint8Array): string | null {
	if (bytes.includes(0)) return null;
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		return null;
	}
}
