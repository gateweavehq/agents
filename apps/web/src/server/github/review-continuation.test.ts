import type { ReviewAdmissionExpected } from "@gateweave/agents-github";
import type {
	ReviewContinuationEvidence,
	ReviewContinuationInput,
} from "@gateweave/agents-registry";
import { describe, expect, it } from "vitest";
import {
	observeReviewContinuation,
	type ReviewContinuationDeps,
	reviewContinuationAdmission,
	type TimedReviewContinuationDeps,
} from "./review-continuation";

const input: ReviewContinuationInput = {
	provider: "github",
	repositoryExternalId: "42",
	installationId: "77",
	pullNumber: 12,
	reviewCommit: "a".repeat(40),
	reviewId: "90",
	reviewerId: "7",
};

const coordinates = {
	owner: "some-org",
	repo: "some-repo",
	repositoryId: "42",
	pullNumber: 12,
	commitSha: "a".repeat(40),
	branchRef: "fix/topic",
	reviewId: "90",
	reviewerId: "7",
};
const expected: ReviewAdmissionExpected = {
	...coordinates,
	submittedAt: Date.parse("2025-01-02T03:04:05Z"),
};

const eligibleEvidence: Extract<ReviewContinuationEvidence, { eligible: true }> = {
	eligible: true,
	receiptId: "receipt-1",
	installationId: input.installationId,
	expected: coordinates,
	conversationId: "conversation-1",
	runId: "run-1",
	policyRevision: "revision-1",
	consentedAt: expected.submittedAt - 500,
	provenance: {
		connection: "nonce-1",
		repositoryId: "repo-internal-1",
		epoch: "inst-1:repo-1",
		submittedAt: expected.submittedAt,
		receivedAt: expected.submittedAt + 500,
	},
};

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

function harness(overrides: Partial<ReviewContinuationDeps> = {}) {
	const calls = { evidence: 0, token: 0, check: 0, live: 0, link: 0 };
	let tokenRepository: string | undefined;
	const checked: ReviewAdmissionExpected[] = [];
	const gate = deferred<undefined>();
	const entered = deferred<undefined>();
	const deps: ReviewContinuationDeps = {
		linkedConnection: async () => {
			calls.link += 1;
			return { workspaceId: "workspace-1", connection: "nonce-1" };
		},
		readEvidence: async () => {
			calls.evidence += 1;
			return eligibleEvidence;
		},
		liveInstallation: async () => {
			calls.live += 1;
			return { id: input.installationId, suspendedAt: null, suspendedAtDeclared: true };
		},
		providerToken: async (_installationId, repositoryId) => {
			calls.token += 1;
			tokenRepository = repositoryId;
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
		entered.resolve(undefined);
		await gate.promise;
		return { eligible: true, verified: coordinates };
	};
	return { calls, checked, deps, gate, entered, slowCheck, tokenRepository: () => tokenRepository };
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

	it("scopes the provider token to exactly the repository the evidence verified", async () => {
		const { deps, tokenRepository } = harness();
		await reviewContinuationAdmission(deps, input);
		expect(tokenRepository()).toBe(expected.repositoryId);
	});

	it("refuses when the provider returns a different verified submission time", async () => {
		const { deps } = harness({
			checkProvider: async (_token, checked) => ({
				eligible: true,
				verified: { ...checked, submittedAt: checked.submittedAt + 1000 },
			}),
		});
		expect(await reviewContinuationAdmission(deps, input)).toEqual({
			eligible: false,
			reason: "reviews",
		});
	});

	it("refuses a suspended installation without asking the provider's checker", async () => {
		const { deps, calls } = harness({
			liveInstallation: async () => ({
				id: input.installationId,
				suspendedAt: "2025-01-02T03:04:05Z",
				suspendedAtDeclared: true,
			}),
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

	it("refuses a Registry connection that disagrees with the linked D1 connection before provider I/O", async () => {
		const { deps, calls } = harness({
			linkedConnection: async () => ({ workspaceId: "workspace-1", connection: "nonce-2" }),
		});
		expect(await reviewContinuationAdmission(deps, input)).toEqual({
			eligible: false,
			reason: "installation_changed",
		});
		expect(calls.live).toBe(0);
		expect(calls.token).toBe(0);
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

	it.each(["ownership_missing", "opt_in_missing"] as const)(
		"refuses when the Registry reports %s during a delayed provider answer",
		async (reason) => {
			const reads: ReviewContinuationEvidence[] = [eligibleEvidence, { eligible: false, reason }];
			const { deps, gate, entered, slowCheck } = harness({
				readEvidence: async () => reads.shift() ?? eligibleEvidence,
			});
			deps.checkProvider = slowCheck;
			const pending = reviewContinuationAdmission(deps, input);
			await entered.promise;
			gate.resolve(undefined);
			expect(await pending).toEqual({ eligible: false, reason: "evidence_changed" });
		},
	);

	it("refuses a replacement receipt with the same review coordinates", async () => {
		const reads = [eligibleEvidence, { ...eligibleEvidence, receiptId: "receipt-2" }];
		const { deps } = harness({ readEvidence: async () => reads.shift() ?? eligibleEvidence });
		expect(await reviewContinuationAdmission(deps, input)).toEqual({
			eligible: false,
			reason: "evidence_changed",
		});
	});

	it("passes a stale binding's fixed provenance refusal through, and a mid-flight relink is evidence_changed", async () => {
		// A relink landing during the provider I/O: the first read is eligible, the read after
		// it is the registry's fixed provenance refusal, and the answer is exactly that - never
		// the earlier eligible observation.
		const reads: ReviewContinuationEvidence[] = [
			eligibleEvidence,
			{ eligible: false, reason: "installation_replaced" },
		];
		// Already stale at entry: the first read's fixed refusal is the answer, unchanged.
		const stale = harness({
			readEvidence: async () => ({ eligible: false, reason: "installation_replaced" }),
		});
		expect(await reviewContinuationAdmission(stale.deps, input)).toEqual({
			eligible: false,
			reason: "installation_replaced",
		});
		// Landing during the provider I/O: the drift is evidence_changed, never the earlier read.
		const { deps } = harness({
			readEvidence: async () =>
				reads.shift() ?? { eligible: false, reason: "installation_replaced" },
		});
		expect(await reviewContinuationAdmission(deps, input)).toEqual({
			eligible: false,
			reason: "evidence_changed",
		});
	});

	it.each([
		["owning run", { runId: "run-2" }],
		["policy after revoke and regrant", { policyRevision: "revision-2" }],
		[
			"receipt's connection",
			{ provenance: { ...eligibleEvidence.provenance, connection: "nonce-2" } },
		],
		[
			"receipt's repository",
			{ provenance: { ...eligibleEvidence.provenance, repositoryId: "repo-2" } },
		],
		["receipt's epoch", { provenance: { ...eligibleEvidence.provenance, epoch: "epoch-2" } }],
		["consent time", { consentedAt: eligibleEvidence.consentedAt + 1 }],
		[
			"signed submission time",
			{ provenance: { ...eligibleEvidence.provenance, submittedAt: expected.submittedAt + 1 } },
		],
		[
			"first receipt time",
			{ provenance: { ...eligibleEvidence.provenance, receivedAt: expected.submittedAt + 1 } },
		],
	])("refuses a changed %s even though both reads are eligible", async (_field, change) => {
		let evidence = eligibleEvidence;
		const { deps, gate, entered, slowCheck } = harness({
			readEvidence: async () => evidence,
		});
		deps.checkProvider = slowCheck;
		const pending = reviewContinuationAdmission(deps, input);
		await entered.promise;
		evidence = { ...eligibleEvidence, ...change };
		gate.resolve(undefined);
		expect(await pending).toEqual({ eligible: false, reason: "evidence_changed" });
	});

	// The nonce stands for one linking lifetime: a same-workspace OAuth update keeps it by design
	// (and is not observed here — correctly, since nothing about the connection's authority
	// changed), while unlinking and linking again begins a new lifetime with a new nonce, which is
	// exactly what this test flips mid-flight.
	it("refuses when the linking lifetime changes during the provider window", async () => {
		let connection = "nonce-1";
		const { deps, gate, entered, slowCheck } = harness({
			linkedConnection: async () => ({ workspaceId: "workspace-1", connection }),
		});
		deps.checkProvider = slowCheck;
		const pending = reviewContinuationAdmission(deps, input);
		await entered.promise;
		connection = "nonce-2";
		gate.resolve(undefined);
		expect(await pending).toEqual({ eligible: false, reason: "installation_changed" });
	});

	it("refuses a provider answer about a different installation id", async () => {
		const { deps, calls } = harness({
			liveInstallation: async () => ({
				id: "78",
				suspendedAt: null,
				suspendedAtDeclared: true,
			}),
		});
		expect(await reviewContinuationAdmission(deps, input)).toEqual({
			eligible: false,
			reason: "installation_unavailable",
		});
		expect(calls.check).toBe(0);
	});

	it("refuses when the provider omits the suspension field instead of answering null", async () => {
		const { deps, calls } = harness({
			liveInstallation: async () => ({
				id: input.installationId,
				suspendedAt: null,
				suspendedAtDeclared: false,
			}),
		});
		expect(await reviewContinuationAdmission(deps, input)).toEqual({
			eligible: false,
			reason: "installation_unavailable",
		});
		expect(calls.check).toBe(0);
	});

	it("fails closed when the linking row read fails in either pass", async () => {
		const first = harness({
			linkedConnection: async () => {
				throw new Error("D1 offline");
			},
		});
		expect(await reviewContinuationAdmission(first.deps, input)).toEqual({
			eligible: false,
			reason: "installation_unavailable",
		});

		// The first pass answers; the post-I/O pass fails. No payload escapes either way.
		const linkings = [{ workspaceId: "workspace-1", connection: "nonce-1" }];
		const second = harness({
			linkedConnection: async () => {
				const row = linkings.shift();
				if (!row) throw new Error("D1 offline");
				return row;
			},
		});
		const outcome = await reviewContinuationAdmission(second.deps, input);
		expect(outcome).toEqual({ eligible: false, reason: "installation_unavailable" });
		expect(outcome).not.toHaveProperty("error");
	});

	it("fails closed when the registry evidence read fails in either pass", async () => {
		const first = harness({
			readEvidence: async () => {
				throw new Error("registry offline");
			},
		});
		expect(await reviewContinuationAdmission(first.deps, input)).toEqual({
			eligible: false,
			reason: "evidence_unavailable",
		});

		const reads: (ReviewContinuationEvidence | "fail")[] = [eligibleEvidence, "fail"];
		const second = harness({
			readEvidence: async () => {
				const next = reads.shift();
				if (next === "fail" || next === undefined) throw new Error("registry offline");
				return next;
			},
		});
		expect(await reviewContinuationAdmission(second.deps, input)).toEqual({
			eligible: false,
			reason: "evidence_unavailable",
		});
	});

	it("refuses a relinked lifetime that flips during the final registry await", async () => {
		// One mutable nonce, read fresh at every linking lookup. The final registry read signals
		// when it has STARTED; only then does the lifetime flip underneath it, and the read is
		// released. With the nonce check correctly ordered after that read, the flip is always
		// seen — preloading the answers would not prove it, since the wrong order would read the
		// same preload.
		let connection = "nonce-1";
		const firstRead: ReviewContinuationEvidence[] = [eligibleEvidence];
		const entered = deferred<undefined>();
		const release = deferred<undefined>();
		const { deps } = harness({
			linkedConnection: async () => ({ workspaceId: "workspace-1", connection }),
			readEvidence: async () => {
				const first = firstRead.shift();
				if (first) return first;
				entered.resolve(undefined);
				await release.promise;
				return eligibleEvidence;
			},
		});
		const pending = reviewContinuationAdmission(deps, input);
		await entered.promise;
		connection = "nonce-2";
		release.resolve(undefined);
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

describe("claimed review observation", () => {
	const policy = { maxProviderAgeMs: 20, maxPostProviderMs: 5 };
	function claimed(overrides: Partial<ReviewContinuationDeps> = {}) {
		const fixture = harness(overrides);
		const deps: TimedReviewContinuationDeps = {
			...fixture.deps,
			readClaimEvidence: fixture.deps.readEvidence,
		};
		return {
			...fixture,
			deps,
		};
	}

	it("accepts exact limits and zero elapsed without carrying a clock result forward", async () => {
		const { deps } = claimed();
		const clock = [10, 25, 30];
		expect(
			await observeReviewContinuation(deps, input, policy, () => clock.shift() ?? NaN),
		).toMatchObject({
			eligible: true,
			providerElapsedMs: 20,
			postProviderElapsedMs: 5,
			scope: {
				workspaceId: "workspace-1",
				receiptId: eligibleEvidence.receiptId,
				installationId: input.installationId,
				connection: eligibleEvidence.provenance.connection,
				repositoryId: eligibleEvidence.provenance.repositoryId,
				repositoryEpoch: eligibleEvidence.provenance.epoch,
				policyRevision: eligibleEvidence.policyRevision,
				consentedAt: eligibleEvidence.consentedAt,
				submittedAt: expected.submittedAt,
				firstReceivedAt: eligibleEvidence.provenance.receivedAt,
			},
		});
		expect(await observeReviewContinuation(deps, input, policy, () => 0)).toMatchObject({
			eligible: true,
			providerElapsedMs: 0,
			postProviderElapsedMs: 0,
		});
		expect(await observeReviewContinuation(deps, input, policy, () => NaN)).toEqual({
			eligible: false,
			reason: "observation_invalid",
		});
	});

	it.each([NaN, Infinity, 0, -1])(
		"rejects invalid policy %s before provider I/O",
		async (bound) => {
			const { deps, calls } = claimed();
			expect(
				await observeReviewContinuation(
					deps,
					input,
					{ ...policy, maxProviderAgeMs: bound },
					() => 0,
				),
			).toEqual({ eligible: false, reason: "observation_invalid" });
			expect(calls.live).toBe(0);
		},
	);

	it("reads each timing bound once and enforces the validated values", async () => {
		const { deps } = claimed();
		let providerAgeReads = 0;
		let postProviderReads = 0;
		const changingPolicy = {
			get maxProviderAgeMs() {
				providerAgeReads += 1;
				return providerAgeReads === 1 ? 20 : NaN;
			},
			get maxPostProviderMs() {
				postProviderReads += 1;
				return postProviderReads === 1 ? 5 : NaN;
			},
		};
		const ticks = [0, 21, 21];
		expect(
			await observeReviewContinuation(deps, input, changingPolicy, () => ticks.shift() ?? NaN),
		).toEqual({ eligible: false, reason: "observation_stale" });
		expect([providerAgeReads, postProviderReads]).toEqual([1, 1]);
	});

	it("refuses an unreadable timing policy before any I/O", async () => {
		const { deps, calls } = claimed();
		const unreadablePolicy = {
			...policy,
			get maxPostProviderMs(): number {
				throw new Error("policy unavailable");
			},
		};
		expect(await observeReviewContinuation(deps, input, unreadablePolicy, () => 0)).toEqual({
			eligible: false,
			reason: "observation_invalid",
		});
		expect(calls).toEqual({ evidence: 0, token: 0, check: 0, live: 0, link: 0 });
	});

	it("includes the first installation request despite a recent last provider reply", async () => {
		let currentTime = 0;
		const { deps } = claimed({
			liveInstallation: async () => {
				currentTime += 11;
				return { id: input.installationId, suspendedAt: null, suspendedAtDeclared: true };
			},
			checkProvider: async (_token, verified) => {
				currentTime += 10;
				return { eligible: true, verified };
			},
		});
		expect(await observeReviewContinuation(deps, input, policy, () => currentTime)).toEqual({
			eligible: false,
			reason: "observation_stale",
		});
	});

	it.each(["Registry", "D1"])(
		"includes a slow final %s reread in the post-provider delay",
		async (store) => {
			const { deps } = claimed();
			let currentTime = 0;
			let evidenceReads = 0;
			let linkReads = 0;
			const readClaimEvidence = deps.readClaimEvidence;
			const linkedConnection = deps.linkedConnection;
			deps.readClaimEvidence = async (...args) => {
				const evidence = await readClaimEvidence(...args);
				if (++evidenceReads === 2 && store === "Registry") currentTime += 6;
				return evidence;
			};
			deps.linkedConnection = async (...args) => {
				const linking = await linkedConnection(...args);
				if (++linkReads === 2 && store === "D1") currentTime += 6;
				return linking;
			};
			expect(await observeReviewContinuation(deps, input, policy, () => currentTime)).toEqual({
				eligible: false,
				reason: "post_provider_delay",
			});
		},
	);

	it.each([
		[[0, -1, 0], "observation_invalid"],
		[[0, Infinity, Infinity], "observation_invalid"],
		[[0, 1, 0], "observation_invalid"],
	] as const)("refuses invalid or stale clock sequence %j", async (samples, reason) => {
		const { deps } = claimed();
		const ticks: number[] = [...samples];
		expect(
			await observeReviewContinuation(deps, input, policy, () => ticks.shift() ?? NaN),
		).toEqual({
			eligible: false,
			reason,
		});
	});

	it("requires a claim again on each local read and a fresh provider check on each call", async () => {
		const { deps, calls } = claimed();
		let reads = 0;
		deps.readClaimEvidence = async () => {
			reads += 1;
			return reads === 2 ? { eligible: false, reason: "claim_changed" } : eligibleEvidence;
		};
		expect(await observeReviewContinuation(deps, input, policy, () => 0)).toEqual({
			eligible: false,
			reason: "evidence_changed",
		});
		expect(await observeReviewContinuation(deps, input, policy, () => 0)).toMatchObject({
			eligible: true,
		});
		expect(calls.check).toBe(2);
	});

	it("stops before provider calls when the claim is absent", async () => {
		const { deps, calls } = claimed();
		deps.readClaimEvidence = async () => ({ eligible: false, reason: "claim_missing" });
		expect(await observeReviewContinuation(deps, input, policy, () => 0)).toEqual({
			eligible: false,
			reason: "claim_missing",
		});
		expect(calls.live).toBe(0);
	});

	it("stops before provider calls when the first clock sample throws", async () => {
		const { deps, calls } = claimed();
		expect(
			await observeReviewContinuation(deps, input, policy, () => {
				throw new Error("clock unavailable");
			}),
		).toEqual({ eligible: false, reason: "observation_invalid" });
		expect(calls.live).toBe(0);
	});

	it.each(["pull_request", "reviews", "permission"] as const)(
		"keeps the provider's %s refusal in the timed flow",
		async (reason) => {
			const { deps } = claimed({ checkProvider: async () => ({ eligible: false, reason }) });
			expect(await observeReviewContinuation(deps, input, policy, () => 0)).toEqual({
				eligible: false,
				reason,
			});
		},
	);
});
