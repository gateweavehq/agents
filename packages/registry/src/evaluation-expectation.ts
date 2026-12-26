import { repositoryPathProblem } from "@gateweave/agents-github";
import { canonicalGitHubId, canSaveEvaluationDraft } from "@gateweave/agents-model";
import {
	check,
	matching,
	maxLength,
	minLength,
	pipe,
	refine,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import { eq, sql } from "drizzle-orm";
import * as v from "valibot";
// The evaluation family's own revision and installation binding are still zod (AGT-391).
import { evaluationDrafts, runs } from "./db/schema";
import { getEvaluationSetup } from "./evaluation-setup";
import type { Db } from "./state";

const sha256 = pipe(string(), matching(/^[0-9a-f]{64}$/));
const expectationFields = strictObject({
	verifierVersion: v.literal(1, "Invalid input: expected 1"),
	repositoryId: canonicalGitHubId,
	commit: pipe(string(), matching(/^[0-9a-f]{40}$/)),
	setupDigest: sha256,
	path: pipe(
		string(),
		maxLength(4096),
		check((path: string) => repositoryPathProblem(path) === null, "Invalid input"),
	),
	beforeHash: sha256,
	expectedHash: sha256,
});
export const runEvaluationExpectation = pipe(
	expectationFields,
	refine(
		({ beforeHash, expectedHash }: v.InferOutput<typeof expectationFields>) =>
			beforeHash !== expectedHash,
		"Invalid input",
		[],
	),
);

export type RunEvaluationExpectation = v.InferOutput<typeof runEvaluationExpectation>;

export const evaluationEditRevision = pipe(string(), matching(/^[0-9a-f]{32}$/));
export const evaluationInstallationBinding = strictObject({
	installationId: pipe(string(), minLength(1), maxLength(64)),
	connection: pipe(string(), minLength(1), maxLength(100)),
	epoch: pipe(string(), maxLength(100)),
});
type EvaluationInstallationBinding = v.InferOutput<typeof evaluationInstallationBinding>;

export function sameEvaluationInstallation(
	live: EvaluationInstallationBinding | null | undefined,
	observed: EvaluationInstallationBinding,
): boolean {
	return (
		live?.installationId === observed.installationId &&
		live.connection === observed.connection &&
		live.epoch === observed.epoch
	);
}

export function evaluationExpectationTarget(
	db: Db,
	runId: string,
	setup = getEvaluationSetup(db, runId),
) {
	const draft = db
		.select({
			editRevision: evaluationDrafts.editRevision,
			expectation: evaluationDrafts.expectation,
			parentRunId: runs.parentRunId,
			status: runs.status,
			hasPullRequest: sql<boolean>`${runs.pullRequest} is not null`.mapWith(Boolean),
		})
		.from(evaluationDrafts)
		.innerJoin(runs, eq(runs.id, evaluationDrafts.runId))
		.where(eq(evaluationDrafts.runId, runId))
		.get();
	if (!draft?.editRevision || !canSaveEvaluationDraft(draft)) return null;
	if (setup?.status !== "pinnable") return null;
	const { repositoryId, commit } = setup.startingRevision;
	if (
		!v.is(canonicalGitHubId, repositoryId) ||
		!Number.isSafeInteger(Number(repositoryId)) ||
		!/^[0-9a-f]{40}$/.test(commit)
	)
		return null;
	const setupDigest = setup.manifest.digest;
	const configured = v.safeParse(runEvaluationExpectation, draft.expectation);
	return {
		editRevision: draft.editRevision,
		repositoryId,
		commit,
		setupDigest,
		configured:
			configured.success &&
			configured.output.repositoryId === repositoryId &&
			configured.output.commit === commit &&
			configured.output.setupDigest === setupDigest,
	};
}

/**
 * The private target for checking the artifact a run recorded, while its exact draft is current.
 * `expectation` stays inside the registry except for the path the app's server needs for the read.
 */
export function evaluationOutcomeTarget(
	db: Db,
	runId: string,
	setup = getEvaluationSetup(db, runId),
) {
	const target = evaluationExpectationTarget(db, runId, setup);
	if (!target?.configured) return null;
	const draft = db
		.select({
			expectation: evaluationDrafts.expectation,
			pullRequest: runs.pullRequest,
		})
		.from(evaluationDrafts)
		.innerJoin(runs, eq(runs.id, evaluationDrafts.runId))
		.where(eq(evaluationDrafts.runId, runId))
		.get();
	const expectation = v.safeParse(runEvaluationExpectation, draft?.expectation);
	const artifactCommit = draft?.pullRequest?.head;
	if (
		!expectation.success ||
		draft?.pullRequest?.repositoryExternalId !== target.repositoryId ||
		artifactCommit === undefined ||
		!/^[0-9a-f]{40}$/.test(artifactCommit)
	)
		return null;
	return { ...target, expectation: expectation.output, artifactCommit };
}

export function writeEvaluationExpectation(
	db: Db,
	runId: string,
	expectation: RunEvaluationExpectation,
) {
	db.update(evaluationDrafts)
		.set({ expectation, editRevision: sql`lower(hex(randomblob(16)))` })
		.where(eq(evaluationDrafts.runId, runId))
		.run();
}
