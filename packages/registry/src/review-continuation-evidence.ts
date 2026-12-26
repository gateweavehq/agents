/**
 * The local half of admission after a signed changes-requested review: which repository,
 * branch, pull request and owning conversation the durable receipt can mean. This module only
 * reads. It does not call GitHub, claim the receipt, or start anything; a caller must re-read it
 * after provider I/O and treat any change as a skip.
 */

import { canonicalGitHubId, registryRowId, reviewTimestamp } from "@gateweave/agents-model";
import {
	gtValue,
	integer,
	matching,
	maxLength,
	minLength,
	object,
	picklist,
	pipe,
	string,
	uuid,
} from "@gateweave/agents-model/schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import * as v from "valibot";
import { conversations, pullRequestReviews, repositories, runs, triggers } from "./db/schema";
import { agentRepository, agentSnapshot } from "./definitions";
import { agentPauseById } from "./queries";
import { readReviewReceipt } from "./review-continuations";
import type { Db } from "./state";
import { teamTurnPlan } from "./team-turns";

const installationId = pipe(string(), minLength(1), maxLength(100));
const commitSha = pipe(string(), matching(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/));
const pullNumber = pipe(integer(), gtValue(0));

export const reviewContinuationInput = object({
	provider: picklist(["github"]),
	repositoryExternalId: canonicalGitHubId,
	installationId,
	pullNumber,
	reviewCommit: commitSha,
	reviewId: canonicalGitHubId,
	reviewerId: canonicalGitHubId,
});
export type ReviewContinuationInput = v.InferInput<typeof reviewContinuationInput>;

/** The signed receipt's immutable repository binding at intake. */
export interface ReviewContinuationBinding {
	connection: string;
	repositoryId: string;
	epoch: string;
}

export const reviewContinuationSnapshot = object({
	eligible: v.literal(true, "Invalid input: expected true"),
	receiptId: registryRowId,
	installationId,
	expected: object({
		owner: string(),
		repo: string(),
		repositoryId: canonicalGitHubId,
		pullNumber,
		commitSha,
		branchRef: pipe(string(), minLength(1)),
		reviewId: canonicalGitHubId,
		reviewerId: canonicalGitHubId,
	}),
	conversationId: registryRowId,
	runId: registryRowId,
	provenance: object({
		connection: pipe(string(), minLength(1), maxLength(100)),
		repositoryId: registryRowId,
		epoch: pipe(string(), maxLength(100)),
		submittedAt: reviewTimestamp,
		receivedAt: reviewTimestamp,
	}),
	policyRevision: uuid(),
	consentedAt: reviewTimestamp,
});
export type ReviewContinuationSnapshot = v.InferOutput<typeof reviewContinuationSnapshot>;

export type ReviewContinuationRefusal = Extract<ReviewContinuationEvidence, { eligible: false }>;

export type ReviewContinuationEvidence =
	| ReviewContinuationSnapshot
	| {
			eligible: false;
			reason:
				| "invalid_input"
				| "missing_receipt"
				| "provenance_unknown"
				| "repository_missing"
				| "opt_in_missing"
				| "reviewer_not_allowed"
				| "submission_time"
				| "ownership_missing"
				| "ownership_incomplete"
				| "ownership_ambiguous"
				| "conversation_ineligible"
				| "workspace_moving"
				| "workspace_deleted"
				| "installation_retired"
				| "installation_removed"
				| "installation_replaced"
				| "installation_reconnecting"
				| "lifetime_changed"
				| "repository_changed";
	  };

/**
 * Reads the local evidence for one receipt. Every negative answer is a fixed reason, never
 * provider or review text. Several runs in one conversation may record the same head; records
 * without the branch are incomplete rather than evidence, and the exact evidence must still be
 * unambiguous.
 */
export function readReviewContinuationEvidence(
	db: Db,
	input: ReviewContinuationInput,
	authorize: (
		input: ReviewContinuationInput,
		binding: ReviewContinuationBinding,
	) => ReviewContinuationRefusal | { policyRevision: string; consentedAt: number },
): ReviewContinuationEvidence {
	const parsed = v.safeParse(reviewContinuationInput, input);
	if (!parsed.success) return { eligible: false, reason: "invalid_input" };
	const receiptInput = parsed.output;

	const repository = db
		.select({
			id: repositories.id,
			externalId: repositories.externalId,
			owner: repositories.owner,
			name: repositories.name,
		})
		.from(repositories)
		.where(
			and(
				eq(repositories.provider, receiptInput.provider),
				eq(repositories.externalId, receiptInput.repositoryExternalId),
				eq(repositories.installationId, receiptInput.installationId),
				isNull(repositories.removedAt),
			),
		)
		.get();
	if (!repository) return { eligible: false, reason: "repository_missing" };

	const receipt = readReviewReceipt(db, receiptInput);
	if (!receipt) return { eligible: false, reason: "missing_receipt" };
	// A receipt from before the provenance evidence existed, or one the registry could not
	// confirm, is deduplication only: it can never ground a continuation.
	if (!receipt.installationConnection || !receipt.repositoryId || receipt.evidenceEpoch === null)
		return { eligible: false, reason: "provenance_unknown" };
	// The receipt's binding is to this very workspace repository row, not merely to a live
	// scope and epoch: a row the signed identity resolves to that is not the recorded one is
	// another reachability lifetime's, whatever the scope says.
	if (receipt.repositoryId !== repository.id)
		return { eligible: false, reason: "repository_changed" };

	const receiptBinding = {
		connection: receipt.installationConnection,
		repositoryId: receipt.repositoryId,
		epoch: receipt.evidenceEpoch,
	};
	const consent = authorize(receiptInput, receiptBinding);
	if ("eligible" in consent) return consent;
	const { submittedAt, receivedAt } = receipt;
	if (
		submittedAt === null ||
		!v.is(reviewTimestamp, submittedAt) ||
		!v.is(reviewTimestamp, receivedAt) ||
		submittedAt <= consent.consentedAt ||
		submittedAt > receivedAt
	)
		return { eligible: false, reason: "submission_time" };

	const rows = db
		.select({
			runId: runs.id,
			runAgentId: runs.agentId,
			runTriggerId: runs.triggerId,
			runParentId: runs.parentRunId,
			runReplayOf: runs.replayOf,
			runStatus: runs.status,
			conversationId: runs.conversationId,
			pullRequest: runs.pullRequest,
			startedAt: runs.startedAt,
			conversationTriggerId: conversations.triggerId,
			conversationAgentId: conversations.agentId,
			teamId: conversations.teamId,
			conversationRootId: conversations.rootId,
			conversationReplayOf: conversations.replayOf,
		})
		.from(runs)
		.leftJoin(conversations, eq(conversations.id, runs.conversationId))
		.where(
			and(
				sql`json_extract(${runs.pullRequest}, '$.repositoryExternalId') = ${repository.externalId}`,
				sql`json_extract(${runs.pullRequest}, '$.number') = ${receiptInput.pullNumber}`,
				sql`json_extract(${runs.pullRequest}, '$.head') = ${receiptInput.reviewCommit}`,
			),
		)
		.all();
	if (rows.length === 0) return { eligible: false, reason: "ownership_missing" };

	const complete = rows.filter(
		(row) => row.conversationId !== null && typeof row.pullRequest?.branch === "string",
	);
	if (complete.length === 0) return { eligible: false, reason: "ownership_incomplete" };
	const owners = new Set(complete.map((row) => row.conversationId));
	if (owners.size !== 1) return { eligible: false, reason: "ownership_ambiguous" };
	const branches = new Set(complete.map((row) => row.pullRequest?.branch));
	if (branches.size !== 1) return { eligible: false, reason: "ownership_ambiguous" };
	const conversationId = complete[0]?.conversationId;
	const branch = complete[0]?.pullRequest?.branch;
	if (!conversationId || !branch) return { eligible: false, reason: "ownership_incomplete" };

	const latest = complete.reduce((chosen, row) =>
		row.startedAt > chosen.startedAt ||
		(row.startedAt === chosen.startedAt && row.runId > chosen.runId)
			? row
			: chosen,
	);
	if (
		latest.conversationRootId !== null ||
		latest.conversationReplayOf !== null ||
		latest.runParentId !== null ||
		latest.runReplayOf !== null ||
		latest.runStatus === "stopped" ||
		!latest.conversationAgentId
	)
		return { eligible: false, reason: "conversation_ineligible" };
	const plan = latest.teamId
		? teamTurnPlan(db, latest.teamId)
		: { agent: agentSnapshot(db, latest.conversationAgentId) };
	if (
		"refused" in plan ||
		plan.agent?.agentId !== latest.runAgentId ||
		agentPauseById(db, latest.runAgentId)
	)
		return { eligible: false, reason: "conversation_ineligible" };
	const binding = agentRepository(db, latest.runAgentId);
	if (
		!binding ||
		"problem" in binding ||
		binding.externalId !== repository.externalId ||
		binding.installationId !== receiptInput.installationId
	)
		return { eligible: false, reason: "conversation_ineligible" };
	const independent = db
		.select({ id: pullRequestReviews.id })
		.from(pullRequestReviews)
		.where(eq(pullRequestReviews.conversationId, conversationId))
		.get();
	if (independent) return { eligible: false, reason: "conversation_ineligible" };
	for (const triggerId of new Set([latest.conversationTriggerId, latest.runTriggerId])) {
		if (!triggerId) continue;
		const trigger = db
			.select({ pullRequest: triggers.pullRequest, active: triggers.active })
			.from(triggers)
			.where(eq(triggers.id, triggerId))
			.get();
		if (!trigger?.active || trigger.pullRequest)
			return { eligible: false, reason: "conversation_ineligible" };
	}

	return {
		eligible: true,
		receiptId: receipt.id,
		installationId: receiptInput.installationId,
		expected: {
			owner: repository.owner,
			repo: repository.name,
			repositoryId: repository.externalId,
			pullNumber: receiptInput.pullNumber,
			commitSha: receiptInput.reviewCommit,
			branchRef: branch,
			reviewId: receiptInput.reviewId,
			reviewerId: receiptInput.reviewerId,
		},
		conversationId,
		runId: latest.runId,
		provenance: { ...receiptBinding, submittedAt, receivedAt },
		...consent,
	};
}
