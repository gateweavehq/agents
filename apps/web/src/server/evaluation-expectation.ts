import { createHash } from "node:crypto";
import {
	type RepositoryName,
	readBlob,
	readCommit,
	readTreeEntries,
	repositoryPathProblem,
	TREE_MODES,
} from "@gateweave/agents-github";
import { github } from "./github/config";

type PinnedRepository = RepositoryName & {
	repositoryId: string;
	installationId: string;
	commit: string;
};

// Match the sandbox's repository text boundary and keep BOM and line endings in the hashed bytes.
function decodeText(bytes: Uint8Array): string | null {
	if (bytes.includes(0)) return null;
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	} catch {
		return null;
	}
}

export async function expectedEditHashes(
	source: PinnedRepository,
	path: string,
	expected: string,
	maxBytes: number,
): Promise<{ beforeHash: string; expectedHash: string }> {
	if (repositoryPathProblem(path)) throw new Error("Enter a safe repository file path.");
	const expectedBytes = new TextEncoder().encode(expected);
	if (expectedBytes.length > maxBytes || decodeText(expectedBytes) !== expected) {
		throw new Error("Expected content must be UTF-8 text up to 64 KiB.");
	}
	const app = github()?.app;
	if (!app) throw new Error("The pinned GitHub repository is unavailable.");
	let before: Uint8Array;
	try {
		const repository = { owner: source.owner, name: source.name };
		const token = await app.repositoryToken(source.installationId, source.repositoryId, {
			contents: "read",
		});
		const { tree } = await readCommit(token, repository, source.commit);
		const { entries, truncated } = await readTreeEntries(token, repository, tree);
		const [entry, duplicate] = entries.filter((item) => item.path === path);
		if (
			truncated ||
			!entry ||
			duplicate ||
			entry.size > maxBytes ||
			(entry.mode !== TREE_MODES.file && entry.mode !== TREE_MODES.executable) ||
			entries.some((item) => path.startsWith(`${item.path}/`))
		)
			throw new Error();
		const blob = await readBlob(token, repository, entry.id, maxBytes);
		if (!blob.read || blob.size !== entry.size || decodeText(blob.bytes) === null)
			throw new Error();
		before = blob.bytes;
	} catch {
		throw new Error(
			"The pinned checkout must contain one readable regular UTF-8 file up to 64 KiB at that path.",
		);
	}
	const beforeHash = createHash("sha256").update(before).digest("hex");
	const expectedHash = createHash("sha256").update(expectedBytes).digest("hex");
	if (beforeHash === expectedHash)
		throw new Error("Expected content must differ from the starting file.");
	return { beforeHash, expectedHash };
}
