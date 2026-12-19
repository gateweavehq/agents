// Reading one file of a repository for someone who has no access to GitHub of their own
// (AGT-324). A file is read only at a commit this repository names: a branch or tag is
// resolved through its exact ref first, never handed to GitHub as it is, because a fork
// network shares objects and an arbitrary commit id could read another fork through this one.
import { z } from "zod";
import { GitHubError, request } from "./app";
import type { RepositoryName } from "./contents";
import { gitBlobId } from "./contents";
import { fromBase64 } from "./encoding";

/** The largest file `fileAt` returns: GitHub's contents API holds no more than this inline. */
export const FILE_READ_MAX_BYTES = 1024 * 1024;

/** How many tag objects may stand between a tag's ref and its commit. */
const TAG_DEPTH = 4;

const objectId = z.string().regex(/^[0-9a-f]{40}$/);
const refSchema = z.object({
	ref: z.string(),
	object: z.object({ type: z.string(), sha: objectId }),
});
const tagSchema = z.object({ object: z.object({ type: z.string(), sha: objectId }) });
const fileSchema = z.object({
	type: z.string(),
	path: z.string(),
	sha: objectId,
	size: z.number().int().nonnegative(),
	encoding: z.string().optional(),
	content: z.string().optional(),
});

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

/**
 * One file at a commit this repository named (see `resolveRef`). The bytes are checked against
 * the blob's id, so what is returned is the file at that commit and nothing else. Text is UTF-8;
 * a file that is not, or holds a NUL byte, is binary and returned without its bytes.
 */
export async function fileAt(
	token: string,
	repository: RepositoryName,
	commit: string,
	path: string,
): Promise<FileRead> {
	const at = objectId.parse(commit);
	let answer: unknown;
	try {
		answer = await request(
			`${repositoryPath(repository)}/contents/${encodeRef(path)}?ref=${at}`,
			token,
		);
	} catch (error) {
		if (error instanceof GitHubError && error.status === 404) return { status: "missing" };
		throw error;
	}
	// A folder answers with its entries.
	if (Array.isArray(answer)) return { status: "not_a_file" };
	const file = fileSchema.parse(answer);
	if (file.type !== "file") return { status: "not_a_file" };
	// GitHub answers for the path asked, never another; anything else is not this file.
	if (file.path !== path) throw new GitHubError(502, "GitHub answered for another path");
	if (file.size > FILE_READ_MAX_BYTES || file.encoding !== "base64" || file.content === undefined) {
		return { status: "too_large", path, size: file.size };
	}
	const bytes = fromBase64(file.content.replace(/\s/g, ""));
	if (bytes.length !== file.size || (await gitBlobId(bytes)) !== file.sha) {
		throw new GitHubError(502, "GitHub answered with bytes that are not the file asked for");
	}
	const text = utf8(bytes);
	if (text === null) return { status: "binary", path, blob: file.sha, size: file.size };
	return { status: "text", path, blob: file.sha, size: file.size, text };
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
