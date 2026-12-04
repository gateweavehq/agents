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
 * Both sides of the provider read must agree on the expected coordinates, owning conversation
 * and run, workspace, connection, repository lifetime, consent revision and time evidence.
 * The provider token is scoped to exactly the linked repository the evidence names, with
 * `pull_requests` read.
 *
 * GitHub REST reports machine accounts as `User`. Consent designates a GitHub reviewer account,
 * regardless of who or what used that account to write a particular review.
 *
 * The linking rows in D1 and the evidence in the workspace registry are separate stores. An
 * eligible answer records agreement across those reads, which can age independently.
 */

type LocalReason = Extract<ReviewContinuationEvidence, { eligible: false }>["reason"];
type ProviderReason = Extract<ReviewAdmissionOutcome, { eligible: false }>["reason"];
type ClaimReason = "claim_missing" | "claim_changed";
type TimingReason = "observation_invalid" | "observation_stale" | "post_provider_delay";

export type ReviewContinuationRefusal =
	| LocalReason
	| ProviderReason
	| "github_unconfigured"
	| "installation_missing"
	| "installation_unavailable"
	| "installation_suspended"
	| "installation_changed"
	| "evidence_unavailable"
	| "evidence_changed"
	| "provider_unreachable";

export type TimedReviewContinuationAdmission =
	| (Extract<ReviewContinuationAdmission, { eligible: true }> & {
			/** Server-internal identity of the claim and linking observed during this call. */
			scope: {
				workspaceId: string;
				receiptId: string;
				installationId: string;
				connection: string;
				repositoryId: string;
				repositoryEpoch: string;
				policyRevision: string;
				consentedAt: number;
				submittedAt: number;
				firstReceivedAt: number;
			};
			providerElapsedMs: number;
			postProviderElapsedMs: number;
	  })
	| { eligible: false; reason: ReviewContinuationRefusal | ClaimReason | TimingReason };

export interface ReviewObservationPolicy {
	maxProviderAgeMs: number;
	maxPostProviderMs: number;
}

export type ReviewContinuationAdmission =
	| {
			eligible: true;
			expected: ReviewAdmissionExpected;
			conversationId: string;
			runId: string;
	  }
	| { eligible: false; reason: ReviewContinuationRefusal };

function refuse(reason: ReviewContinuationRefusal | ClaimReason): TimedReviewContinuationAdmission {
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
	/**
	 * The installation as the provider currently reports it: the id it answered for, the
	 * suspension value and whether that field was answered at all — an omission is not null.
	 * Throws when unreachable.
	 */
	liveInstallation(
		installationId: string,
	): Promise<{ id: string; suspendedAt: string | null; suspendedAtDeclared: boolean }>;
	/** A token scoped to the one repository the evidence names, no wider. */
	providerToken(installationId: string, repositoryId: string): Promise<string>;
	checkProvider(token: string, expected: ReviewAdmissionExpected): Promise<ReviewAdmissionOutcome>;
}

export interface TimedReviewContinuationDeps extends ReviewContinuationDeps {
	readClaimEvidence(
		workspaceId: string,
		input: ReviewContinuationInput,
	): Promise<ReviewContinuationEvidence | { eligible: false; reason: ClaimReason }>;
}

type InternalDeps = Omit<ReviewContinuationDeps, "readEvidence"> & {
	readEvidence: TimedReviewContinuationDeps["readClaimEvidence"];
};

function sameTuple(
	a: Extract<ReviewContinuationEvidence, { eligible: true }>,
	b: Extract<ReviewContinuationEvidence, { eligible: true }>,
): boolean {
	return (
		a.receiptId === b.receiptId &&
		a.installationId === b.installationId &&
		a.conversationId === b.conversationId &&
		a.runId === b.runId &&
		a.policyRevision === b.policyRevision &&
		a.consentedAt === b.consentedAt &&
		a.provenance.connection === b.provenance.connection &&
		a.provenance.repositoryId === b.provenance.repositoryId &&
		a.provenance.epoch === b.provenance.epoch &&
		a.provenance.submittedAt === b.provenance.submittedAt &&
		a.provenance.receivedAt === b.provenance.receivedAt &&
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

async function evaluate(
	deps: InternalDeps,
	input: ReviewContinuationInput,
	timing?: { clock: () => number; policy: ReviewObservationPolicy },
): Promise<TimedReviewContinuationAdmission | ReviewContinuationAdmission> {
	let maxProviderAgeMs = 0;
	let maxPostProviderMs = 0;
	if (timing) {
		try {
			({ maxProviderAgeMs, maxPostProviderMs } = timing.policy);
		} catch {
			return { eligible: false, reason: "observation_invalid" };
		}
		if (
			!Number.isFinite(maxProviderAgeMs) ||
			maxProviderAgeMs <= 0 ||
			!Number.isFinite(maxPostProviderMs) ||
			maxPostProviderMs <= 0
		)
			return { eligible: false, reason: "observation_invalid" };
	}
	let linked: { workspaceId: string; connection: string } | undefined;
	try {
		linked = await deps.linkedConnection(input.installationId);
	} catch {
		return refuse("installation_unavailable");
	}
	if (!linked) return refuse("installation_missing");

	let before: Awaited<ReturnType<InternalDeps["readEvidence"]>>;
	try {
		before = await deps.readEvidence(linked.workspaceId, input);
	} catch {
		return refuse("evidence_unavailable");
	}
	if (!before.eligible) return refuse(before.reason);
	if (before.provenance.connection !== linked.connection) return refuse("installation_changed");
	let providerStarted = 0;
	if (timing) {
		try {
			providerStarted = timing.clock();
		} catch {
			return { eligible: false, reason: "observation_invalid" };
		}
		if (!Number.isFinite(providerStarted) || providerStarted < 0)
			return { eligible: false, reason: "observation_invalid" };
	}

	let live: { id: string; suspendedAt: string | null; suspendedAtDeclared: boolean };
	try {
		live = await deps.liveInstallation(input.installationId);
	} catch {
		return refuse("installation_unavailable");
	}
	// Only an answer for this very installation, explicitly not suspended, is live; a provider
	// answer about a different installation or one omitting the field proves nothing.
	if (live.id !== input.installationId || !live.suspendedAtDeclared)
		return refuse("installation_unavailable");
	if (live.suspendedAt !== null) return refuse("installation_suspended");

	let outcome: ReviewAdmissionOutcome;
	const expected = { ...before.expected, submittedAt: before.provenance.submittedAt };
	try {
		const token = await deps.providerToken(input.installationId, before.expected.repositoryId);
		outcome = await deps.checkProvider(token, expected);
	} catch {
		return refuse("provider_unreachable");
	}
	if (!outcome.eligible) return refuse(outcome.reason);
	if (outcome.verified.submittedAt !== expected.submittedAt) return refuse("reviews");
	let providerFinished = 0;
	if (timing) {
		try {
			providerFinished = timing.clock();
		} catch {
			return { eligible: false, reason: "observation_invalid" };
		}
		if (!Number.isFinite(providerFinished) || providerFinished < providerStarted)
			return { eligible: false, reason: "observation_invalid" };
	}

	// The registry read is the long pole, so the linking nonce is checked after it: the window
	// left unprotected is the fast D1 read, not the cross-store round trip.
	let after: Awaited<ReturnType<InternalDeps["readEvidence"]>>;
	try {
		after = await deps.readEvidence(linked.workspaceId, input);
	} catch {
		return refuse("evidence_unavailable");
	}
	if (!after.eligible || !sameTuple(before, after)) return refuse("evidence_changed");

	let relinked: { workspaceId: string; connection: string } | undefined;
	try {
		relinked = await deps.linkedConnection(input.installationId);
	} catch {
		return refuse("installation_unavailable");
	}
	if (
		!relinked ||
		relinked.workspaceId !== linked.workspaceId ||
		relinked.connection !== linked.connection
	)
		return refuse("installation_changed");

	let elapsed: { providerElapsedMs: number; postProviderElapsedMs: number } | undefined;
	if (timing) {
		let finished: number;
		try {
			finished = timing.clock();
		} catch {
			return { eligible: false, reason: "observation_invalid" };
		}
		if (!Number.isFinite(finished) || finished < providerFinished)
			return { eligible: false, reason: "observation_invalid" };
		const providerElapsedMs = finished - providerStarted;
		const postProviderElapsedMs = finished - providerFinished;
		if (!Number.isFinite(providerElapsedMs) || !Number.isFinite(postProviderElapsedMs))
			return { eligible: false, reason: "observation_invalid" };
		if (providerElapsedMs > maxProviderAgeMs)
			return { eligible: false, reason: "observation_stale" };
		if (postProviderElapsedMs > maxPostProviderMs)
			return { eligible: false, reason: "post_provider_delay" };
		elapsed = { providerElapsedMs, postProviderElapsedMs };
	}
	const admission = {
		eligible: true,
		expected,
		conversationId: after.conversationId,
		runId: after.runId,
	} as const;
	if (!elapsed) return admission;
	return {
		...admission,
		...elapsed,
		scope: {
			workspaceId: relinked.workspaceId,
			receiptId: after.receiptId,
			installationId: after.installationId,
			connection: relinked.connection,
			repositoryId: after.provenance.repositoryId,
			repositoryEpoch: after.provenance.epoch,
			policyRevision: after.policyRevision,
			consentedAt: after.consentedAt,
			submittedAt: after.provenance.submittedAt,
			firstReceivedAt: after.provenance.receivedAt,
		},
	};
}

export async function reviewContinuationAdmission(
	deps: ReviewContinuationDeps,
	input: ReviewContinuationInput,
): Promise<ReviewContinuationAdmission> {
	return evaluate(deps, input) as Promise<ReviewContinuationAdmission>;
}

/**
 * One fresh observation of the named scope, from the first provider read through the final
 * local rereads. GitHub, Registry and D1 can change between reads or after the call. The
 * result identifies observed facts about an account and cannot authorize a later action.
 */
export async function observeReviewContinuation(
	deps: TimedReviewContinuationDeps,
	input: ReviewContinuationInput,
	policy: ReviewObservationPolicy,
	clock: () => number,
): Promise<TimedReviewContinuationAdmission> {
	return evaluate({ ...deps, readEvidence: deps.readClaimEvidence }, input, {
		policy,
		clock,
	}) as Promise<TimedReviewContinuationAdmission>;
}
