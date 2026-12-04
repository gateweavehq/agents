import type { ReviewAdmissionExpected } from "@gateweave/agents-github";
import type {
	ReviewContinuationEvidence,
	ReviewContinuationInput,
} from "@gateweave/agents-registry";
import { describe, expect, it } from "vitest";
import { type ReviewContinuationDeps, reviewContinuationAdmission } from "./review-continuation";

const input: ReviewContinuationInput = {
	provider: "github",
	repositoryExternalId: "42",
	installationId: "77",
	pullNumber: 12,
	reviewCommit: "a".repeat(40),
	reviewId: "90",
	reviewerId: "7",
};

const expected: ReviewAdmissionExpected = {
	owner: "some-org",
	repo: "some-repo",
	repositoryId: "42",
	pullNumber: 12,
	commitSha: "a".repeat(40),
	branchRef: "fix/topic",
	reviewId: "90",
	reviewerId: "7",
};

const eligibleEvidence: ReviewContinuationEvidence = {
	eligible: true,
	expected,
	conversationId: "conversation-1",
	runId: "run-1",
};

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

function harness(overrides: Partial<ReviewContinuationDeps> = {}) {
	const calls = { evidence: 0, token: 0, check: 0, live: 0 };
	const checked: ReviewAdmissionExpected[] = [];
	const gate = deferred<undefined>();
	const deps: ReviewContinuationDeps = {
		linkedConnection: async () => ({ workspaceId: "workspace-1", connection: "nonce-1" }),
		readEvidence: async () => {
			calls.evidence += 1;
			return eligibleEvidence;
		},
		liveInstallation: async () => {
			calls.live += 1;
			return { suspendedAt: null };
		},
		providerToken: async () => {
			calls.token += 1;
			return "synthetic-token";
		},
		checkProvider: async (_token, coordinates) => {
			calls.check += 1;
			checked.push(structuredClone(coordinates));
			return { eligible: true, verified: coordinates };
		},
		...overrides,
	};
	// A provider answer that only arrives once the test opens the window with `gate`.
	const slowCheck: ReviewContinuationDeps["checkProvider"] = async (_token, coordinates) => {
		calls.check += 1;
		checked.push(structuredClone(coordinates));
		await gate.promise;
		return { eligible: true, verified: coordinates };
	};
	return { calls, checked, deps, gate, slowCheck };
}

describe("review continuation admission", () => {
	it("admits consistent evidence with the exact locally selected scope", async () => {
		const { deps, checked } = harness();
		const outcome = await reviewContinuationAdmission(deps, input);
		expect(outcome).toEqual({
			eligible: true,
			expected,
			conversationId: "conversation-1",
			runId: "run-1",
		});
		// The provider is asked exactly once, with the evidence tuple the registry selected — not
		// a widened, narrowed or caller-supplied variant of it.
		expect(checked).toEqual([expected]);
	});

	it("refuses a suspended installation without asking the provider's checker", async () => {
		const { deps, calls } = harness({
			liveInstallation: async () => ({ suspendedAt: "2025-01-02T03:04:05Z" }),
		});
		expect(await reviewContinuationAdmission(deps, input)).toEqual({
			eligible: false,
			reason: "installation_suspended",
		});
		expect(calls.check).toBe(0);
		expect(calls.token).toBe(0);
	});

	it("refuses a missing linking row before any local or provider read", async () => {
		const { deps, calls } = harness({ linkedConnection: async () => undefined });
		expect(await reviewContinuationAdmission(deps, input)).toEqual({
			eligible: false,
			reason: "installation_missing",
		});
		expect(calls.evidence).toBe(0);
		expect(calls.live).toBe(0);
	});

	it("passes the local evidence's fixed reason through and stops there", async () => {
		const { deps, calls } = harness({
			readEvidence: async () => ({ eligible: false, reason: "ownership_ambiguous" }),
		});
		expect(await reviewContinuationAdmission(deps, input)).toEqual({
			eligible: false,
			reason: "ownership_ambiguous",
		});
		expect(calls.live).toBe(0);
		expect(calls.check).toBe(0);
	});

	it("refuses when ownership evidence changes during a delayed provider answer", async () => {
		const reads: ReviewContinuationEvidence[] = [
			eligibleEvidence,
			{ eligible: false, reason: "ownership_missing" },
		];
		const { deps, gate, slowCheck } = harness({
			readEvidence: async () => reads.shift() ?? eligibleEvidence,
		});
		deps.checkProvider = slowCheck;
		const pending = reviewContinuationAdmission(deps, input);
		// The provider is slow; the local owner finishes its run and its rows meanwhile.
		await new Promise((resolve) => setTimeout(resolve, 10));
		gate.resolve(undefined);
		expect(await pending).toEqual({ eligible: false, reason: "evidence_changed" });
	});

	it("refuses when the exact tuple drifts even though both reads are eligible", async () => {
		const reads: ReviewContinuationEvidence[] = [
			eligibleEvidence,
			{ ...eligibleEvidence, runId: "run-2" },
		];
		const { deps, gate, slowCheck } = harness({
			readEvidence: async () => reads.shift() ?? eligibleEvidence,
		});
		deps.checkProvider = slowCheck;
		const pending = reviewContinuationAdmission(deps, input);
		await new Promise((resolve) => setTimeout(resolve, 10));
		gate.resolve(undefined);
		expect(await pending).toEqual({ eligible: false, reason: "evidence_changed" });
	});

	it("refuses when the installation is relinked during the provider window", async () => {
		const linkings = [
			{ workspaceId: "workspace-1", connection: "nonce-1" },
			{ workspaceId: "workspace-1", connection: "nonce-2" },
		];
		const { deps, gate, slowCheck } = harness({
			linkedConnection: async () => linkings.shift(),
		});
		deps.checkProvider = slowCheck;
		const pending = reviewContinuationAdmission(deps, input);
		await new Promise((resolve) => setTimeout(resolve, 10));
		gate.resolve(undefined);
		expect(await pending).toEqual({ eligible: false, reason: "installation_changed" });
	});

	it("delegates provider failure checks and propagates the refusal unaltered", async () => {
		const { deps } = harness({
			checkProvider: async () => ({ eligible: false, reason: "reviews" }),
		});
		expect(await reviewContinuationAdmission(deps, input)).toEqual({
			eligible: false,
			reason: "reviews",
		});
	});

	it("fails closed when the token or the provider cannot be reached", async () => {
		const { deps } = harness({
			providerToken: async () => {
				throw new Error("offline");
			},
		});
		expect(await reviewContinuationAdmission(deps, input)).toEqual({
			eligible: false,
			reason: "provider_unreachable",
		});
		const second = harness({
			liveInstallation: async () => {
				throw new Error("offline");
			},
		});
		expect(await reviewContinuationAdmission(second.deps, input)).toEqual({
			eligible: false,
			reason: "installation_unavailable",
		});
	});
});
