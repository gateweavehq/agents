import { repositoryPathProblem } from "@gateweave/agents-github";
import { canonicalGitHubId, canSaveEvaluationDraft } from "@gateweave/agents-model";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { evaluationDrafts, runs } from "./db/schema";
import { getEvaluationSetup } from "./evaluation-setup";
import type { Db } from "./state";

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export const runEvaluationExpectation = z
	.strictObject({
		verifierVersion: z.literal(1),
		repositoryId: canonicalGitHubId,
		commit: z.string().regex(/^[0-9a-f]{40}$/),
		setupDigest: sha256,
		path: z
			.string()
			.max(4096)
			.refine((path) => repositoryPathProblem(path) === null),
		beforeHash: sha256,
		expectedHash: sha256,
	})
	.refine(({ beforeHash, expectedHash }) => beforeHash !== expectedHash);

export type RunEvaluationExpectation = z.infer<typeof runEvaluationExpectation>;

export const evaluationEditRevision = z.string().regex(/^[0-9a-f]{32}$/);
export const evaluationInstallationBinding = z.strictObject({
	installationId: z.string().min(1).max(64),
	connection: z.string().min(1).max(100),
	epoch: z.string().max(100),
});
type EvaluationInstallationBinding = z.infer<typeof evaluationInstallationBinding>;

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
		!canonicalGitHubId.safeParse(repositoryId).success ||
		!Number.isSafeInteger(Number(repositoryId)) ||
		!/^[0-9a-f]{40}$/.test(commit)
	)
		return null;
	const setupDigest = setup.manifest.digest;
	const configured = runEvaluationExpectation.safeParse(draft.expectation);
	return {
		editRevision: draft.editRevision,
		repositoryId,
		commit,
		setupDigest,
		configured:
			configured.success &&
			configured.data.repositoryId === repositoryId &&
			configured.data.commit === commit &&
			configured.data.setupDigest === setupDigest,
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
	const expectation = runEvaluationExpectation.safeParse(draft?.expectation);
	const artifactCommit = draft?.pullRequest?.head;
	if (
		!expectation.success ||
		draft?.pullRequest?.repositoryExternalId !== target.repositoryId ||
		artifactCommit === undefined ||
		!/^[0-9a-f]{40}$/.test(artifactCommit)
	)
		return null;
	return { ...target, expectation: expectation.data, artifactCommit };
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
