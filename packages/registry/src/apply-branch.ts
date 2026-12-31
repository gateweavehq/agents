/**
 * Writing a setup onto a branch that only takes commits on top of what it holds, as through
 * GitLab's Commits API. The branch ends up as the default branch's head with the setup's files
 * replaced, as far as those files go, without any history being rewritten.
 */
import type { WrittenFile } from "@gateweave/agents-adapters";
import { ApplyError, type BranchHost, type RepositoryWriter } from "./apply";
import { textBlobId } from "./hash";
import type { SourceFile } from "./scanner";

/** One file of a commit: written, or with `delete` taken away. */
export type BranchAction =
	| { action: "create" | "update"; path: string; content: string; mode?: "100644" | "100755" }
	| { action: "delete"; path: string };

async function filesAt(writer: RepositoryWriter, commit: string): Promise<Map<string, SourceFile>> {
	const listing = await writer.files(commit);
	if (listing.truncated) {
		throw new ApplyError("The branch has too many files to list, so it is not safe to write into");
	}
	return new Map(listing.files.map((file) => [file.path, file]));
}

/**
 * Commits what `branch` lacks: the setup's changes, and for each file an earlier apply wrote that
 * this one does not, the default branch's version again. `at` is the branch's commit, or null to
 * create it at `head`. Returns where the branch is afterwards.
 */
export async function commitOnBranch(
	writer: RepositoryWriter,
	host: BranchHost,
	input: {
		branch: string;
		at: string | null;
		head: string;
		/** The default branch's files at `head`. */
		entries: ReadonlyMap<string, SourceFile>;
		changes: readonly WrittenFile[];
		earlier: readonly string[];
		message: string;
	},
): Promise<string> {
	const { branch, at, entries, changes, message } = input;
	const held = at ? await filesAt(writer, at) : entries;
	const actions: BranchAction[] = [];
	for (const file of changes) {
		const now = held.get(file.path);
		if (now && !now.symlink && now.blob === textBlobId(file.content)) continue;
		actions.push({ ...file, action: now ? "update" : "create" });
	}
	const written = new Set(changes.map((file) => file.path));
	for (const path of input.earlier) {
		const wanted = entries.get(path);
		const now = held.get(path);
		if (written.has(path) || wanted?.blob === now?.blob) continue;
		if (!wanted) {
			actions.push({ action: "delete", path });
			continue;
		}
		const content = (await writer.texts([wanted.blob])).get(wanted.blob);
		if (typeof content !== "string") {
			throw new ApplyError(
				`${path} on the default branch cannot be read, so ${branch} was left as it is. Merge or close its request, delete the branch, then apply again.`,
			);
		}
		actions.push({ action: now ? "update" : "create", path, content });
	}
	if (at && actions.length === 0) return at;
	return host.commit({ branch, startSha: at ? null : input.head, message, actions });
}

/** Whether the branch at `at` differs from the default branch by these changes and nothing else. */
export async function holdsExactly(
	writer: RepositoryWriter,
	at: string,
	entries: ReadonlyMap<string, SourceFile>,
	changes: readonly WrittenFile[],
): Promise<boolean> {
	const held = await filesAt(writer, at);
	const wanted = new Map([...entries].map(([path, file]) => [path, file.blob]));
	for (const file of changes) wanted.set(file.path, textBlobId(file.content));
	return (
		held.size === wanted.size && [...wanted].every(([path, blob]) => held.get(path)?.blob === blob)
	);
}
