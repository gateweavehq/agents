import { createHash } from "node:crypto";
import {
	type RepositoryName,
	readBlob,
	readCommit,
	readTreeEntries,
	TREE_MODES,
} from "@gateweave/agents-github";
import { decodeEvaluationText, MAX_EVALUATION_FILE_BYTES } from "#/lib/evaluation-file";
import { github } from "./github/config";

type PinnedArtifact = RepositoryName & {
	repositoryId: string;
	installationId: string;
	artifactCommit: string;
};

export type EvaluationOutcomeFile =
	| { status: "ok"; observedHash: string }
	| { status: "invalid" }
	| { status: "blocked" };

/**
 * Reads one regular UTF-8 file at an immutable artifact commit without exposing its bytes.
 * Provider and linkage failures are blocked; only a readable artifact can pass or fail.
 */
export async function evaluationOutcomeFile(
	target: PinnedArtifact,
	path: string,
	assertLinked: () => Promise<void>,
): Promise<EvaluationOutcomeFile> {
	const app = github()?.app;
	if (!app) return { status: "blocked" };
	const repository = { owner: target.owner, name: target.name };
	let token: string;
	try {
		token = await app.repositoryToken(target.installationId, target.repositoryId, {
			contents: "read",
		});
	} catch {
		return { status: "blocked" };
	}
	await assertLinked();
	let tree: string;
	try {
		tree = (await readCommit(token, repository, target.artifactCommit)).tree;
	} catch {
		return { status: "blocked" };
	}
	await assertLinked();
	let entries: Awaited<ReturnType<typeof readTreeEntries>>;
	try {
		entries = await readTreeEntries(token, repository, tree);
	} catch {
		return { status: "blocked" };
	}
	await assertLinked();
	const [entry, duplicate] = entries.entries.filter((item) => item.path === path);
	if (
		entries.truncated ||
		!entry ||
		duplicate ||
		entry.size > MAX_EVALUATION_FILE_BYTES ||
		(entry.mode !== TREE_MODES.file && entry.mode !== TREE_MODES.executable) ||
		entries.entries.some((item) => path.startsWith(`${item.path}/`))
	)
		return { status: "invalid" };
	let blob: Awaited<ReturnType<typeof readBlob>>;
	try {
		blob = await readBlob(token, repository, entry.id, MAX_EVALUATION_FILE_BYTES);
	} catch {
		return { status: "blocked" };
	}
	await assertLinked();
	if (!blob.read || blob.size !== entry.size || decodeEvaluationText(blob.bytes) === null) {
		return { status: "invalid" };
	}
	return {
		status: "ok",
		observedHash: createHash("sha256").update(blob.bytes).digest("hex"),
	};
}
