import type { ReviewAdmissionExpected, ReviewAdmissionOutcome } from "@gateweave/agents-github";
import type {
	ReviewContinuationEvidence,
	ReviewContinuationInput,
} from "@gateweave/agents-registry";

/**
 * The read-only orchestration of one review continuation's admission: the local ownership and
 * opt-in evidence of `packages/registry`, the live linked installation, and the provider facts of
 * `checkReviewAdmission` in `packages/github`, which neither composes nor is composed anywhere
 * else. Nothing here writes: no receipt is claimed, no turn begins, no webhook is answered, and
 * no mutation reaches the registry or the provider.
 *
 * Provider facts age the moment they are read, so the local evidence and the installation's
 * linking are read once before the provider I/O and once after, and the whole tuple — every
 * expected coordinate, the owning conversation and run, the workspace and the connection token —
 * must be unchanged or the answer is a fixed refusal, never the earlier read.
 *
 * One known limitation is inherited from the provider and documented rather than solved here:
 * GitHub REST reports machine accounts as `User`, so an eligible answer is not hard proof that a
 * human being wrote the review. `checkReviewAdmission` carries the same caveat; admission remains
 * a review the owner opted into, not an identity proof.
 */

type LocalReason = Extract<ReviewContinuationEvidence, { eligible: false }>["reason"];
type ProviderReason = Extract<ReviewAdmissionOutcome, { eligible: false }>["reason"];

export type ReviewContinuationRefusal =
	| LocalReason
	| ProviderReason
	| "github_unconfigured"
	| "installation_missing"
	| "installation_unavailable"
	| "installation_suspended"
	| "installation_changed"
	| "evidence_changed"
	| "provider_unreachable";

export type ReviewContinuationAdmission =
	| {
			eligible: true;
			expected: ReviewAdmissionExpected;
			conversationId: string;
			runId: string;
	  }
	| { eligible: false; reason: ReviewContinuationRefusal };

function refuse(reason: ReviewContinuationRefusal): ReviewContinuationAdmission {
	return { eligible: false, reason };
}

/** The narrow reads and provider calls the orchestration composes, for wiring or for a test. */
export interface ReviewContinuationDeps {
	/** The workspace and connection token of the installation's linking row, or none. */
	linkedConnection(
		installationId: string,
	): Promise<{ workspaceId: string; connection: string } | undefined>;
	/** The workspace registry's local evidence read. */
	readEvidence(
		workspaceId: string,
		input: ReviewContinuationInput,
	): Promise<ReviewContinuationEvidence>;
	/** The installation as the provider currently reports it. Throws when unreachable. */
	liveInstallation(installationId: string): Promise<{ suspendedAt: string | null }>;
	providerToken(installationId: string): Promise<string>;
	checkProvider(token: string, expected: ReviewAdmissionExpected): Promise<ReviewAdmissionOutcome>;
}

function sameTuple(
	a: Extract<ReviewContinuationEvidence, { eligible: true }>,
	b: Extract<ReviewContinuationEvidence, { eligible: true }>,
): boolean {
	return (
		a.conversationId === b.conversationId &&
		a.runId === b.runId &&
		a.expected.owner === b.expected.owner &&
		a.expected.repo === b.expected.repo &&
		a.expected.repositoryId === b.expected.repositoryId &&
		a.expected.pullNumber === b.expected.pullNumber &&
		a.expected.commitSha === b.expected.commitSha &&
		a.expected.branchRef === b.expected.branchRef &&
		a.expected.reviewId === b.expected.reviewId &&
		a.expected.reviewerId === b.expected.reviewerId
	);
}

export async function reviewContinuationAdmission(
	deps: ReviewContinuationDeps,
	input: ReviewContinuationInput,
): Promise<ReviewContinuationAdmission> {
	const linked = await deps.linkedConnection(input.installationId);
	if (!linked) return refuse("installation_missing");

	const before = await deps.readEvidence(linked.workspaceId, input);
	if (!before.eligible) return refuse(before.reason);

	let live: { suspendedAt: string | null };
	try {
		live = await deps.liveInstallation(input.installationId);
	} catch {
		return refuse("installation_unavailable");
	}
	if (live.suspendedAt !== null) return refuse("installation_suspended");

	let outcome: ReviewAdmissionOutcome;
	try {
		const token = await deps.providerToken(input.installationId);
		outcome = await deps.checkProvider(token, before.expected);
	} catch {
		return refuse("provider_unreachable");
	}
	if (!outcome.eligible) return refuse(outcome.reason);

	const relinked = await deps.linkedConnection(input.installationId);
	if (
		!relinked ||
		relinked.workspaceId !== linked.workspaceId ||
		relinked.connection !== linked.connection
	)
		return refuse("installation_changed");

	const after = await deps.readEvidence(linked.workspaceId, input);
	if (!after.eligible || !sameTuple(before, after)) return refuse("evidence_changed");

	return {
		eligible: true,
		expected: after.expected,
		conversationId: after.conversationId,
		runId: after.runId,
	};
}
