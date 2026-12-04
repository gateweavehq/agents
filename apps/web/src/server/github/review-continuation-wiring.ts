import { checkReviewAdmission } from "@gateweave/agents-github";
import type { ReviewContinuationInput } from "@gateweave/agents-registry";
import { db } from "../auth";
import { findRegistry } from "../registry";
import { github } from "./config";
import { connectionToken, findInstallation } from "./installations";
import {
	observeReviewContinuation,
	type ReviewContinuationAdmission,
	type ReviewObservationPolicy,
	reviewContinuationAdmission,
	type TimedReviewContinuationAdmission,
} from "./review-continuation";

/**
 * The server's wiring of the read-only review continuation orchestration: the linking rows in
 * D1, the workspace's registry for local evidence, and the GitHub App for the live installation,
 * the token and the provider check. Server-only and read-only; nothing here is routed yet.
 */
export async function readReviewContinuationAdmission(
	input: ReviewContinuationInput,
): Promise<ReviewContinuationAdmission> {
	const config = github();
	if (!config) return { eligible: false, reason: "github_unconfigured" };
	return reviewContinuationAdmission(
		{
			linkedConnection: async (installationId) => {
				const row = await findInstallation(installationId);
				return row ? { workspaceId: row.workspaceId, connection: connectionToken(row) } : undefined;
			},
			readEvidence: async (workspaceId, evidenceInput) =>
				(await findRegistry(db, workspaceId)).reviewContinuationEvidence(evidenceInput),
			liveInstallation: (installationId) => config.app.installation(installationId),
			providerToken: (installationId, repositoryId) =>
				config.app.repositoryToken(installationId, repositoryId, { pull_requests: "read" }),
			checkProvider: (token, expected) => checkReviewAdmission(token, expected),
		},
		input,
	);
}

/** Internal, policy supplied observation of a previously claimed receipt. */
export async function observeClaimedReviewContinuation(
	input: ReviewContinuationInput,
	policy: ReviewObservationPolicy,
	clock: () => number,
): Promise<TimedReviewContinuationAdmission> {
	const config = github();
	if (!config) return { eligible: false, reason: "github_unconfigured" };
	return observeReviewContinuation(
		{
			linkedConnection: async (installationId) => {
				const row = await findInstallation(installationId);
				return row ? { workspaceId: row.workspaceId, connection: connectionToken(row) } : undefined;
			},
			readEvidence: async (workspaceId, evidenceInput) =>
				(await findRegistry(db, workspaceId)).reviewContinuationEvidence(evidenceInput),
			readClaimEvidence: async (workspaceId, evidenceInput) =>
				(await findRegistry(db, workspaceId)).reviewContinuationClaimEvidence(evidenceInput),
			liveInstallation: (installationId) => config.app.installation(installationId),
			providerToken: (installationId, repositoryId) =>
				config.app.repositoryToken(installationId, repositoryId, { pull_requests: "read" }),
			checkProvider: (token, expected) => checkReviewAdmission(token, expected),
		},
		input,
		policy,
		clock,
	);
}
