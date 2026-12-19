// Reading one file of a repository for someone who has no access to GitHub of their own
// (AGT-324). A file is read only at a commit this repository names: a branch or tag is
// resolved through its exact ref first, never handed to GitHub as it is, because a fork
// network shares objects and an arbitrary commit id could read another fork through this one.
import { z } from "zod";
import { GitHubError, request } from "./app";
import type { RepositoryName } from "./contents";
import { readBlob } from "./contents";

/** The largest file `fileAt` returns. */
export const FILE_READ_MAX_BYTES = 1024 * 1024;

/** How many tag objects may stand between a tag's ref and its commit. */
const TAG_DEPTH = 4;

const objectId = z.string().regex(/^[0-9a-f]{40}$/);
const refSchema = z.object({
	ref: z.string(),
	object: z.object({ type: z.string(), sha: objectId }),
});
const tagSchema = z.object({ object: z.object({ type: z.string(), sha: objectId }) });

function repositoryPath({ owner, name }: RepositoryName) {
	return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

/** A ref's name with its slashes kept, each part encoded. */
const encodeRef = (name: string) => name.split("/").map(encodeURIComponent).join("/");

async function exactRef(token: string, repository: RepositoryName, ref: string) {
	try {
		return refSchema.parse(await request(`${repositoryPath(repository)}/git/ref/${ref}`, token));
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
		object = tagSchema.parse(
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
	| { status: "missing" };

/** The modes of a regular file in a Git tree: plain or executable. Nothing else is read. */
const REGULAR = new Set(["100644", "100755"]);
const FOLDER = "040000";

const commitSchema = z.object({ tree: z.object({ sha: objectId }) });
const levelSchema = z.object({
	truncated: z.boolean(),
	tree: z.array(
		z.object({
			path: z.string(),
			mode: z.string(),
			type: z.string(),
			sha: objectId,
			size: z.number().int().nonnegative().optional(),
		}),
	),
});

/** One level of a tree, without `recursive`: the entries directly in that folder. */
async function levelOf(token: string, repository: RepositoryName, tree: string) {
	return levelSchema.parse(
		await request(`${repositoryPath(repository)}/git/trees/${objectId.parse(tree)}`, token),
	);
}

/**
 * One file at a commit this repository named (see `resolveRef`). The path is walked through the
 * commit's own trees, one folder at a time, so the entry's Git mode proves what it is: only a
 * regular file is read, never a symlink (whose target the contents API would answer with), a
 * submodule or a folder. The bytes are then the blob that entry names, checked against its id.
 * Text is UTF-8; a file that is not, or holds a NUL byte, is binary and returned without its bytes.
 */
export async function fileAt(
	token: string,
	repository: RepositoryName,
	commit: string,
	path: string,
): Promise<FileRead> {
	const at = objectId.parse(commit);
	const names = path.split("/");
	let tree = commitSchema.parse(
		await request(`${repositoryPath(repository)}/git/commits/${at}`, token),
	).tree.sha;
	for (const [index, name] of names.entries()) {
		const level = await levelOf(token, repository, tree);
		const entry = level.tree.find((each) => each.path === name);
		if (!entry) {
			// A cut listing cannot prove the entry is not there.
			if (level.truncated) throw new GitHubError(502, "GitHub cut the folder's listing");
			return { status: "missing" };
		}
		const last = index === names.length - 1;
		if (!last) {
			if (entry.mode !== FOLDER || entry.type !== "tree") return { status: "missing" };
			tree = entry.sha;
			continue;
		}
		if (!REGULAR.has(entry.mode) || entry.type !== "blob") return { status: "not_a_file" };
		const size = entry.size ?? 0;
		if (size > FILE_READ_MAX_BYTES) return { status: "too_large", path, size };
		const blob = await readBlob(token, repository, entry.sha, FILE_READ_MAX_BYTES);
		if (!blob.read) return { status: "too_large", path, size: blob.size ?? size };
		const text = utf8(blob.bytes);
		if (text === null) return { status: "binary", path, blob: entry.sha, size: blob.size };
		return { status: "text", path, blob: entry.sha, size: blob.size, text };
	}
	return { status: "missing" };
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
