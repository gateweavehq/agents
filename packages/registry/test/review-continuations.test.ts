/**
 * The durable extraction receipts of signed pull_request_review deliveries: written once for
 * a repository of the workspace, idempotent on duplicate delivery. Local claims record the
 * evidence once and leave execution to a separate step.
 */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { RepositoryInput } from "@gateweave/agents-model";
import { describe, expect, it, vi } from "vitest";
import type { MoveKeys } from "../src/move";
import { REVIEW_CONTINUATION_CONSENT } from "../src/review-continuation-consent";
import type { ReviewContinuationEvidence } from "../src/review-continuation-evidence";
import { saveAgent } from "./agent-update";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

const COMMIT = "c".repeat(40);

async function seedLiveScope(
	stub: ReturnType<typeof registry>,
	installation: string,
	token: string,
	epochs: { installation?: string; repository?: string } = {},
) {
	await runInDurableObject(stub, async (instance) => {
		const exposed = instance as unknown as {
			ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
		};
		exposed.ctx.storage.kv.put(`check-evidence-connection:${installation}`, {
			token,
			removed: false,
		});
		if (epochs.installation)
			exposed.ctx.storage.kv.put(
				`check-evidence-installation:${installation}`,
				epochs.installation,
			);
		if (epochs.repository)
			exposed.ctx.storage.kv.put("check-evidence-repository:7", epochs.repository);
	});
}
const github = (externalId: string, name: string): RepositoryInput => ({
	provider: "github",
	externalId,
	installationId: "100",
	owner: "acme",
	name,
	defaultBranch: "main",
	private: true,
});

describe("a signed review delivery's receipt", () => {
	it("is recorded once for the workspace's own repository, never twice", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(true);
		// A duplicate delivery of the same review changes nothing.
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(false);
		// A different review, or the same review on another commit, is its own receipt.
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9002",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(true);
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				"d".repeat(40),
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(true);
	});

	it("is refused before insertion for an id that is no canonical positive decimal", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		for (const bad of ["0", "007", "abc", "x!"]) {
			expect(
				await stub.recordPullRequestReview(
					"github",
					"7",
					"100",
					12,
					COMMIT,
					bad,
					"4182",
					"nonce-1",
					null,
				),
			).toBe(false);
			expect(
				await stub.recordPullRequestReview(
					"github",
					"7",
					"100",
					12,
					COMMIT,
					"9001",
					bad,
					"nonce-1",
					null,
				),
			).toBe(false);
		}
		// Nothing of the malformed deliveries was inserted: the well-formed one is still new.
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(true);
	});

	it("is refused when the repository belongs to another installation, even of this workspace", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"999",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(false);
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(true);
	});

	it("is refused for a repository the workspace does not have", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		expect(
			await stub.recordPullRequestReview(
				"github",
				"8",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(false);
	});

	it("carries the confirmed connection lifetime, the repository and the signed time", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		await seedLiveScope(stub, "100", "nonce-1", {
			installation: "inst-epoch-1",
			repository: "repo-epoch-1",
		});
		const submitted = Date.parse("2026-01-02T03:04:05Z");
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				submitted,
			),
		).toBe(true);
		const rows = await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { sql: { exec(sql: string): { toArray(): unknown[] } } } };
			};
			return exposed.ctx.storage.sql
				.exec(
					"SELECT installation_connection, repository_id, submitted_at, received_at, evidence_epoch FROM review_receipts",
				)
				.toArray() as {
				installation_connection: string;
				repository_id: string;
				submitted_at: number;
				received_at: number;
			}[];
		});
		expect(rows).toHaveLength(1);
		const row = rows[0];
		if (!row) throw new Error("missing receipt row");
		expect(row.installation_connection).toBe("nonce-1");
		expect(row.repository_id).toBeTruthy();
		expect((row as unknown as { evidence_epoch?: string }).evidence_epoch).toBe(
			"inst-epoch-1:repo-epoch-1",
		);
		expect(row.submitted_at).toBe(submitted);
		expect(row.received_at).toBeGreaterThan(0);
	});

	it("records an unconfirmable binding with its provenance unknown, still deduplicated", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		// No connection scope exists yet: the registry cannot confirm the token is current.
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(true);
		// The exact delivery is still the duplicate it is.
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(false);
		const rows = await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { sql: { exec(sql: string): { toArray(): unknown[] } } } };
			};
			return exposed.ctx.storage.sql
				.exec("SELECT installation_connection, repository_id, evidence_epoch FROM review_receipts")
				.toArray() as {
				installation_connection: string | null;
				repository_id: string | null;
				evidence_epoch: string | null;
			}[];
		});
		expect(rows).toHaveLength(1);
		expect(rows[0]?.installation_connection).toBeNull();
		expect(rows[0]?.repository_id).toBeNull();
		expect(rows[0]?.evidence_epoch).toBeNull();
	});

	it("leaves the arrival and the linkage of a delivery without a submission time unknown", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(true);
		const rows = await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { sql: { exec(sql: string): { toArray(): unknown[] } } } };
			};
			return exposed.ctx.storage.sql
				.exec("SELECT submitted_at, received_at FROM review_receipts")
				.toArray() as { submitted_at: number | null; received_at: number }[];
		});
		expect(rows[0]?.submitted_at).toBeNull();
		expect(rows[0]?.received_at).toBeGreaterThan(0);
	});

	it("refuses a binding of a retired or replaced connection lifetime without touching rows", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		// A live binding of the current lifetime is recorded.
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(true);
		// A relink retires the first lifetime and the registry's live scope names the new one.
		await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
			};
			exposed.ctx.storage.kv.put("check-evidence-retired:100:nonce-1", true);
			exposed.ctx.storage.kv.put("check-evidence-connection:100", {
				token: "nonce-2",
				removed: false,
			});
		});
		// A further delivery under the retired lifetime is refused, even for a new review.
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9002",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(false);
		// One that only mismatches the distinct live token is refused the same way.
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9002",
				"4182",
				"nonce-3",
				null,
			),
		).toBe(false);
		// The current lifetime's own delivery is recorded with confirmed provenance.
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9002",
				"4182",
				"nonce-2",
				null,
			),
		).toBe(true);
		// And the first receipt is untouched: it still blocks its exact duplicate.
		const rows = await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { sql: { exec(sql: string): { toArray(): unknown[] } } } };
			};
			return exposed.ctx.storage.sql
				.exec("SELECT installation_connection FROM review_receipts ORDER BY rowid")
				.toArray() as { installation_connection: string }[];
		});
		expect(rows).toHaveLength(2);
		expect(rows[0]?.installation_connection).toBeNull();
		expect(rows[1]?.installation_connection).toBe("nonce-2");
	});

	it("refuses a delivery while a removal is recorded for the connection", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
			};
			exposed.ctx.storage.kv.put("check-evidence-connection:100", {
				token: "nonce-1",
				removed: true,
			});
		});
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(false);
	});

	it("distinguishes the reachability lifetimes of a remove and re-add by epoch", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		// First lifetime: confirmed under epoch inst-1:repo-1.
		await seedLiveScope(stub, "100", "nonce-1", { installation: "inst-1", repository: "repo-1" });
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(true);
		// The removal retires nonce-1 and turns both epochs; the re-add lives under nonce-2.
		await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
			};
			exposed.ctx.storage.kv.put("check-evidence-retired:100:nonce-1", true);
			exposed.ctx.storage.kv.put("check-evidence-installation:100", "inst-2");
			exposed.ctx.storage.kv.put("check-evidence-repository:7", "repo-2");
			exposed.ctx.storage.kv.put("check-evidence-connection:100", {
				token: "nonce-2",
				removed: false,
			});
		});
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				"d".repeat(40),
				"9001",
				"4182",
				"nonce-2",
				null,
			),
		).toBe(true);
		const rows = await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { sql: { exec(sql: string): { toArray(): unknown[] } } } };
			};
			return exposed.ctx.storage.sql
				.exec("SELECT evidence_epoch FROM review_receipts ORDER BY rowid")
				.toArray() as { evidence_epoch: string | null }[];
		});
		expect(rows).toHaveLength(2);
		expect(rows[0]?.evidence_epoch).toBe("inst-1:repo-1");
		expect(rows[1]?.evidence_epoch).toBe("inst-2:repo-2");
		expect(rows[0]?.evidence_epoch).not.toBe(rows[1]?.evidence_epoch);
	});

	it("is refused for a repository the connection no longer reaches", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { sql: { exec(sql: string, ...args: unknown[]): void } } };
			};
			exposed.ctx.storage.sql.exec(
				"UPDATE repositories SET removed_at = 1 WHERE external_id = '7'",
			);
		});
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(false);
	});

	it("is refused while the workspace is moving", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
			};
			exposed.ctx.storage.kv.put("move.freeze", {
				token: "t",
				until: Date.now() + 60000,
			});
		});
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(false);
	});

	it("keeps rows written before the linkage evidence existed, with both unknown", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		// A row of the old shape: no connection, no repository, no submission time.
		await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { sql: { exec(sql: string, ...args: unknown[]): void } } };
			};
			exposed.ctx.storage.sql.exec(
				"INSERT INTO review_receipts (id, provider, repository_external_id, pull_number, review_commit, review_id, reviewer_id, received_at) VALUES (?, 'github', '7', 12, ?, '9001', '4182', 1)",
				crypto.randomUUID(),
				COMMIT,
			);
		});
		// Its exact delivery is still the duplicate it was, and a new one writes beside it.
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(false);
		expect(
			await stub.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9002",
				"4182",
				"nonce-1",
				null,
			),
		).toBe(true);
		const rows = await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { sql: { exec(sql: string): { toArray(): unknown[] } } } };
			};
			return exposed.ctx.storage.sql
				.exec("SELECT installation_connection, submitted_at FROM review_receipts ORDER BY rowid")
				.toArray() as { installation_connection: string | null; submitted_at: number | null }[];
		});
		expect(rows).toHaveLength(2);
		expect(rows[0]?.installation_connection).toBeNull();
		expect(rows[0]?.submitted_at).toBeNull();
	});

	describe("local review-continuation evidence", () => {
		const consentedAt = Date.parse("2025-01-02T03:04:04.250Z");
		const submittedAt = Date.parse("2025-01-02T03:04:05Z");
		const receivedAt = submittedAt + 500;
		const evidenceInput = {
			provider: "github",
			repositoryExternalId: "7",
			installationId: "100",
			pullNumber: 12,
			reviewCommit: COMMIT,
			reviewId: "9001",
			reviewerId: "4182",
		} as const;
		const builder = {
			name: "Builder",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
			sandbox: false,
			files: true,
		} as const;

		async function record(
			stub: ReturnType<typeof registry>,
			{ reviewId, reviewerId }: { reviewId: string; reviewerId: string } = evidenceInput,
			submission: number | null = submittedAt,
			receiptTime = receivedAt,
			externalId = "7",
		) {
			const clock = vi.spyOn(Date, "now").mockReturnValue(receiptTime);
			try {
				return await stub.recordPullRequestReview(
					"github",
					externalId,
					"100",
					12,
					COMMIT,
					reviewId,
					reviewerId,
					"nonce-1",
					submission,
				);
			} finally {
				clock.mockRestore();
			}
		}

		/**
		 * Does the work the registry has queued, as the scan of a repository that is new or came back,
		 * and returns once it is done. Alarms are held, so none does it at a moment of its own.
		 */
		async function finishQueuedWork(stub: ReturnType<typeof registry>) {
			await runInDurableObject(stub, async (instance, { storage }) => {
				await storage.deleteAlarm();
				await (instance as unknown as { alarmNow(): Promise<void> }).alarmNow();
			});
		}

		async function fixture(branch: string | null = "feature/fix", proof: string | null = "7") {
			const stub = registry();
			await (stub as unknown as { holdAlarms(): Promise<void> }).holdAlarms();
			const [repositoryId = ""] = await stub.syncRepositories([github("7", "site")]);
			await seedLiveScope(stub, "100", "nonce-1");
			const binding = await stub.reviewContinuationRepository(repositoryId);
			if (!binding) throw new Error("Expected a live repository binding");
			const agent = await stub.createAgent({
				...builder,
				repositoryId,
			});
			const conversation = await stub.startConversation(agent.id, "Ada");
			if (!conversation) throw new Error("Expected a conversation");
			const runId = crypto.randomUUID();
			const pull = {
				repository: "acme/site",
				number: 12,
				url: "https://github.com/acme/site/pull/12",
				head: COMMIT,
				...(branch === null ? {} : { branch }),
				...(proof === null ? {} : { repositoryExternalId: proof }),
			};
			// Seed a completed historical run without starting a turn.
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec(
					"INSERT INTO runs (id, agent_id, conversation_id, started_by, provider, model, status, started_at, ended_at, pull_request) VALUES (?, ?, ?, 'Ada', 'anthropic', 'claude-sonnet-5-5', 'succeeded', 1, 2, ?)",
					runId,
					agent.id,
					conversation.id,
					JSON.stringify(pull),
				);
			});
			const consent = async (reviewers = ["4182"], at = consentedAt) => {
				const current = await stub.reviewContinuationRepository(binding.repositoryId);
				const clock = vi.spyOn(Date, "now").mockReturnValue(at);
				try {
					return await stub.setReviewContinuationConsent(
						{ ...binding, policyRevision: current?.policyRevision ?? null },
						reviewers,
						"owner",
					);
				} finally {
					clock.mockRestore();
				}
			};
			const read = () => stub.reviewContinuationEvidence(evidenceInput);
			return { stub, binding, agent, conversation, runId, consent, read };
		}

		function snapshot(evidence: ReviewContinuationEvidence) {
			if (!evidence.eligible) throw new Error(`Expected eligible evidence: ${evidence.reason}`);
			return evidence;
		}

		async function admittedFixture() {
			const setup = await fixture();
			expect(await setup.consent()).toBe(true);
			expect(await record(setup.stub)).toBe(true);
			return { ...setup, observed: snapshot(await setup.read()) };
		}

		const refused = { status: "refused", reason: "evidence_changed" };

		it("resolves only a claim matching current local evidence", async () => {
			const { stub, observed, consent } = await admittedFixture();
			expect(await stub.reviewContinuationClaimEvidence(evidenceInput)).toEqual({
				eligible: false,
				reason: "claim_missing",
			});
			expect(await stub.claimReviewContinuation(observed)).toMatchObject({ status: "claimed" });
			expect(await stub.reviewContinuationClaimEvidence(evidenceInput)).toEqual(observed);
			expect(
				await stub.reviewContinuationClaimEvidence({ ...evidenceInput, installationId: "other" }),
			).not.toMatchObject({ eligible: true });
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec(
					"UPDATE runs SET pull_request = json_set(pull_request, '$.branch', 'fix/new')",
				);
			});
			expect(await stub.reviewContinuationClaimEvidence(evidenceInput)).toEqual({
				eligible: false,
				reason: "claim_changed",
			});
			await consent([], receivedAt + 100);
			expect(await stub.reviewContinuationClaimEvidence(evidenceInput)).toMatchObject({
				eligible: false,
			});
		});

		async function expectUnchangedRefusal(
			stub: ReturnType<typeof registry>,
			observed: ReturnType<typeof snapshot>,
		) {
			// Only the claim may come between the two readings.
			await finishQueuedWork(stub);
			const digest = await stub.moveDigest();
			const alarm = await stub.maintenanceAlarmAt();
			expect(await stub.claimReviewContinuation(observed)).toEqual(refused);
			expect(await stub.moveDigest()).toEqual(digest);
			expect(await stub.maintenanceAlarmAt()).toBe(alarm);
		}

		it("claims once during concurrent RPCs without sending a message, starting a run or calling a provider", async () => {
			const { stub, observed } = await admittedFixture();
			await finishQueuedWork(stub);
			const before = await stub.moveDigest();
			const alarm = await stub.maintenanceAlarmAt();
			const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected fetch"));
			try {
				const attempts = await Promise.all([
					stub.claimReviewContinuation(observed),
					stub.claimReviewContinuation(observed),
				]);
				expect(attempts.map((result) => result.status).sort()).toEqual([
					"already_claimed",
					"claimed",
				]);
				const first = attempts.find((result) => result.status === "claimed");
				if (first?.status !== "claimed") throw new Error("Expected one claim");
				expect(first.claim).toEqual({ claimedAt: expect.any(Number), evidence: observed });
				expect(attempts).toContainEqual({ status: "already_claimed", claim: first.claim });
				const after = await stub.moveDigest();
				expect(after.review_receipts).not.toBe(before.review_receipts);
				expect(after).toEqual({ ...before, review_receipts: after.review_receipts });
				expect(await stub.listRuns()).toHaveLength(1);
				expect(await stub.startedTurns()).toEqual([]);
				expect(await stub.startedReviews()).toEqual([]);
				expect(await stub.maintenanceAlarmAt()).toBe(alarm);
				expect(await stub.pullsRead()).toEqual([]);
				expect(fetch).not.toHaveBeenCalled();
			} finally {
				fetch.mockRestore();
			}
		});

		it.each([
			["branch", "UPDATE runs SET pull_request = json_set(pull_request, '$.branch', 'fix/new')"],
			[
				"head",
				"UPDATE runs SET pull_request = json_set(pull_request, '$.head', lower(hex(zeroblob(20))))",
			],
			["owning run", "UPDATE runs SET id = 'newer-run'"],
			["receipt row", "UPDATE review_receipts SET id = 'replacement-receipt'"],
			["receipt time", "UPDATE review_receipts SET received_at = received_at + 1"],
			["missing intake provenance", "UPDATE review_receipts SET evidence_epoch = NULL"],
		])("refuses the first claim after a change to %s", async (_name, mutation) => {
			const { stub, observed } = await admittedFixture();
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec(mutation);
			});
			await expectUnchangedRefusal(stub, observed);
		});

		it("refuses a replaced policy revision even when the reviewer and receipt still qualify", async () => {
			const { stub, consent, read, observed } = await admittedFixture();
			expect(await consent(["4182", "8"])).toBe(true);
			const current = snapshot(await read());
			expect(current.consentedAt).toBe(observed.consentedAt);
			expect(current.policyRevision).not.toBe(observed.policyRevision);
			await expectUnchangedRefusal(stub, observed);
			expect(await stub.claimReviewContinuation(current)).toMatchObject({ status: "claimed" });
		});

		it("claims distinct receipts independently and refuses when a snapshot names two receipts", async () => {
			const { stub, observed } = await admittedFixture();
			const other = { ...evidenceInput, reviewId: "9002" };
			expect(await record(stub, other)).toBe(true);
			const second = snapshot(await stub.reviewContinuationEvidence(other));
			await expectUnchangedRefusal(stub, { ...observed, expected: second.expected });
			expect(await stub.claimReviewContinuation(observed)).toMatchObject({
				status: "claimed",
				claim: { evidence: observed },
			});
			expect(await stub.claimReviewContinuation(second)).toMatchObject({
				status: "claimed",
				claim: { evidence: second },
			});
		});

		it("returns the original history after a branch edit and a revoke and regrant", async () => {
			const { stub, observed, consent, read } = await admittedFixture();
			const first = await stub.claimReviewContinuation(observed);
			if (first.status !== "claimed") throw new Error("Expected a claim");
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec(
					"UPDATE runs SET pull_request = json_set(pull_request, '$.branch', 'fix/new')",
				);
			});
			const newer = snapshot(await read());
			expect(newer.expected.branchRef).toBe("fix/new");
			expect(await stub.claimReviewContinuation(newer)).toEqual({
				status: "already_claimed",
				claim: first.claim,
			});
			expect(await consent([], receivedAt + 100)).toBe(true);
			expect(await consent(["4182"], receivedAt + 200)).toBe(true);
			const digest = await stub.moveDigest();
			expect(await stub.claimReviewContinuation(observed)).toEqual({
				status: "already_claimed",
				claim: first.claim,
			});
			expect(await read()).toEqual({ eligible: false, reason: "submission_time" });
			expect(await stub.moveDigest()).toEqual(digest);
		});

		it("copies claim history with its receipt through the existing registry move", async () => {
			const { stub: source, observed } = await admittedFixture();
			const first = await source.claimReviewContinuation(observed);
			if (first.status !== "claimed") throw new Error("Expected a claim");
			const other = { ...evidenceInput, reviewId: "9002" };
			expect(await record(source, other)).toBe(true);
			const unclaimed = snapshot(await source.reviewContinuationEvidence(other));
			const target = registry();
			const token = crypto.randomUUID();
			const out = await source.moveOut(token, "eu");
			if (!("frozen" in out) || !out.frozen) throw new Error("Expected a frozen registry");
			await expectUnchangedRefusal(source, unclaimed);
			await target.moveIn(token, out.manifest);
			const page = await source.moveRead(token, { table: 0, after: null });
			expect(page.next).toBeNull();
			await target.moveWrite(token, page.tables);
			const keys: MoveKeys = await source.moveReadKeys(token, null);
			expect(keys.next).toBeNull();
			await target.moveWriteKeys(token, keys.entries);
			expect(await target.claimReviewContinuation(observed)).toEqual(refused);
			await target.moveCheck(token, out.manifest);
			expect(await target.moveDigest()).toEqual(await source.moveDigest());
			await source.moveSeal(token, "eu");
			await target.moveStart("");
			expect(await source.claimReviewContinuation(observed)).toEqual(refused);
			expect(await source.reviewContinuationClaimEvidence(evidenceInput)).not.toMatchObject({
				eligible: true,
			});
			expect(await target.reviewContinuationEvidence(evidenceInput)).toEqual({
				eligible: false,
				reason: "opt_in_missing",
			});
			expect(await target.reviewContinuationClaimEvidence(evidenceInput)).toEqual({
				eligible: false,
				reason: "opt_in_missing",
			});
			expect(await target.claimReviewContinuation(observed)).toEqual({
				status: "already_claimed",
				claim: first.claim,
			});
			expect(await target.claimReviewContinuation(unclaimed)).toEqual(refused);
		});

		it("requires explicit consent even with a paused independent reviewer trigger", async () => {
			const { stub, binding, agent, conversation, runId, read, consent } = await fixture();
			const made = await stub.createTrigger(
				{
					name: "Independent reviewer",
					prompt: "Review",
					target: { kind: "agent", agentId: agent.id },
				},
				"Ada",
			);
			if ("status" in made) throw new Error(made.message);
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec(
					"UPDATE triggers SET pull_request = 1, active = 0 WHERE id = ?",
					made.trigger.id,
				);
			});
			expect(await consent(["4182", "10", "2", "4182"])).toBe(true);
			expect(await record(stub)).toBe(true);
			const storedPolicy = () =>
				runInDurableObject(stub, (_instance, { storage }) =>
					storage.kv.get(REVIEW_CONTINUATION_CONSENT + binding.repositoryId),
				);
			const before = await storedPolicy();
			expect(before).toMatchObject({ reviewers: ["2", "10", "4182"], by: "owner" });
			const digest = await stub.moveDigest();
			const eligible = await read();
			expect(eligible).toEqual({
				eligible: true,
				receiptId: expect.any(String),
				installationId: "100",
				expected: {
					owner: "acme",
					repo: "site",
					repositoryId: "7",
					pullNumber: 12,
					commitSha: COMMIT,
					branchRef: "feature/fix",
					reviewId: "9001",
					reviewerId: "4182",
				},
				conversationId: conversation.id,
				runId,
				provenance: {
					connection: "nonce-1",
					repositoryId: binding.repositoryId,
					epoch: "",
					submittedAt,
					receivedAt,
				},
				policyRevision: expect.any(String),
				consentedAt,
			});
			expect(await storedPolicy()).toEqual(before);
			expect(await stub.moveDigest()).toEqual(digest);

			expect(await consent(["2", "4182", "10"], receivedAt + 100)).toBe(true);
			expect(await read()).toEqual(eligible);
			const wrongReviewer = { ...evidenceInput, reviewId: "9002", reviewerId: "4183" };
			expect(await record(stub, wrongReviewer)).toBe(true);
			expect(await stub.reviewContinuationEvidence(wrongReviewer)).toEqual({
				eligible: false,
				reason: "reviewer_not_allowed",
			});
			expect(await read()).toEqual(eligible);
			expect(await record(stub, evidenceInput, submittedAt + 1, receivedAt + 1000)).toBe(false);
			expect(await read()).toEqual(eligible);
		});

		it("requires a new review after revocation and regrant to the same reviewer", async () => {
			const { stub, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			const original = await read();
			expect(original).toMatchObject({ eligible: true });
			expect(await consent([], receivedAt + 100)).toBe(true);
			expect(await read()).toEqual({ eligible: false, reason: "opt_in_missing" });
			expect(await consent(["4182"], receivedAt + 200)).toBe(true);
			expect(await read()).toEqual({ eligible: false, reason: "submission_time" });
			await expectUnchangedRefusal(stub, snapshot(original));

			const later = receivedAt + 500;
			expect(await record(stub, evidenceInput, later, later)).toBe(false);
			expect(await read()).toEqual({ eligible: false, reason: "submission_time" });
			const fresh = { ...evidenceInput, reviewId: "9002" };
			expect(await record(stub, fresh, later, later)).toBe(true);
			const renewed = await stub.reviewContinuationEvidence(fresh);
			expect(renewed).toMatchObject({
				eligible: true,
				consentedAt: receivedAt + 200,
				provenance: { submittedAt: later, receivedAt: later },
			});
			if (!original.eligible || !renewed.eligible) throw new Error("Expected eligible evidence");
			expect(renewed.policyRevision).not.toBe(original.policyRevision);
		});

		it.each([
			["missing", null],
			["before consent", consentedAt - 1],
			["equal to consent", consentedAt],
			["in consent's second at GitHub precision", consentedAt - 250],
			["after first receipt", receivedAt + 1],
		] as const)("refuses a submission time that is %s", async (_name, time) => {
			const { stub, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub, evidenceInput, time)).toBe(true);
			expect(await read()).toEqual({ eligible: false, reason: "submission_time" });
			expect(await record(stub, evidenceInput, submittedAt, receivedAt + 1000)).toBe(false);
			expect(await read()).toEqual({ eligible: false, reason: "submission_time" });
		});

		it("fails closed on malformed stored submission time", async () => {
			const { stub, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec("UPDATE review_receipts SET submitted_at = 'invalid'");
			});
			expect(await read()).toEqual({ eligible: false, reason: "submission_time" });
		});

		it("refuses a malformed review identifier", async () => {
			const { stub, consent } = await fixture();
			expect(await consent()).toBe(true);
			const malformed = { ...evidenceInput, reviewId: "09001" };
			expect(await record(stub, malformed)).toBe(false);
			expect(await stub.reviewContinuationEvidence(malformed)).toEqual({
				eligible: false,
				reason: "invalid_input",
			});
		});

		it("refuses legacy provenance even after an owner grants consent", async () => {
			const { stub, consent, read } = await fixture();
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.kv.delete("check-evidence-connection:100");
			});
			expect(await record(stub)).toBe(true);
			await seedLiveScope(stub, "100", "nonce-1");
			expect(await consent()).toBe(true);
			expect(await read()).toEqual({ eligible: false, reason: "provenance_unknown" });
		});

		it("keeps a revocation when a previously observed grant arrives later", async () => {
			const { stub, binding, consent, read } = await fixture();
			expect(await consent([])).toBe(true);
			expect(await stub.setReviewContinuationConsent(binding, ["4182"], "owner")).toBe(false);
			expect(await record(stub)).toBe(true);
			expect(await read()).toEqual({ eligible: false, reason: "opt_in_missing" });
			expect(await consent(["4182"], receivedAt + 1)).toBe(true);
			expect(await read()).toEqual({ eligible: false, reason: "submission_time" });
		});

		it("refuses a malformed saved policy and lets the owner replace it", async () => {
			const { stub, binding, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			await runInDurableObject(stub, (_instance, { storage }) => {
				const key = REVIEW_CONTINUATION_CONSENT + binding.repositoryId;
				const policy = storage.kv.get<Record<string, unknown>>(key);
				storage.kv.put(key, { ...policy, reviewers: "4182" });
			});
			expect(await read()).toEqual({ eligible: false, reason: "opt_in_missing" });
			expect(await consent(["4182"], receivedAt + 1)).toBe(true);
			expect(await read()).toEqual({ eligible: false, reason: "submission_time" });
		});

		it.each([
			["installation_retired", "check-evidence-retired:100:nonce-1", true],
			[
				"installation_removed",
				"check-evidence-connection:100",
				{ token: "nonce-1", removed: true },
			],
			[
				"installation_replaced",
				"check-evidence-connection:100",
				{ token: "nonce-2", removed: false },
			],
			["lifetime_changed", "check-evidence-installation:100", "inst-2"],
			["workspace_moving", "move.freeze", { token: "t", until: Date.now() + 60_000 }],
		] as const)("refuses stale writes and evidence for %s", async (reason, key, value) => {
			const { stub, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			const observed = snapshot(await read());
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.kv.put(key, value);
			});
			expect(await consent(["8"])).toBe(false);
			expect(await consent([])).toBe(false);
			expect(await read()).toEqual({ eligible: false, reason });
			await expectUnchangedRefusal(stub, observed);
		});

		it("refuses writes and evidence from a deleted registry", async () => {
			const { stub, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			const observed = snapshot(await read());
			await stub.markWorkspaceDeleted();
			expect(await consent()).toBe(false);
			expect(await read()).toEqual({ eligible: false, reason: "workspace_deleted" });
			await expectUnchangedRefusal(stub, observed);
		});

		it("refuses writes and evidence while the live installation is disconnecting", async () => {
			const { stub, binding, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			expect(await read()).toMatchObject({ eligible: true });
			await runInDurableObject(stub, async (instance) => {
				const removal = instance.removeInstallation("100", "nonce-1");
				try {
					expect(instance.setReviewContinuationConsent(binding, ["4182"], "owner")).toBe(false);
					expect(instance.reviewContinuationEvidence(evidenceInput)).toEqual({
						eligible: false,
						reason: "installation_reconnecting",
					});
				} finally {
					await removal;
				}
			});
			expect(await consent()).toBe(false);
		});

		it("refuses stale receipts and grants after repository removal and reappearance", async () => {
			const { stub, binding, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			const observed = snapshot(await read());
			await stub.reconcileInstallation("100", [], "nonce-1");
			expect(await consent()).toBe(false);
			expect(await read()).toEqual({ eligible: false, reason: "repository_missing" });
			await stub.reconcileInstallation("100", [github("7", "site")], "nonce-1");
			expect(await consent()).toBe(false);
			expect(await read()).toEqual({ eligible: false, reason: "lifetime_changed" });
			await expectUnchangedRefusal(stub, observed);

			const fresh = { ...evidenceInput, reviewId: "9002" };
			expect(await record(stub, fresh)).toBe(true);
			expect(await stub.reviewContinuationEvidence(fresh)).toEqual({
				eligible: false,
				reason: "opt_in_missing",
			});
			const live = await stub.reviewContinuationRepository(binding.repositoryId);
			if (!live) throw new Error("Expected a renewed repository binding");
			const clock = vi.spyOn(Date, "now").mockReturnValue(receivedAt + 100);
			try {
				expect(await stub.setReviewContinuationConsent(live, ["4182"], "owner")).toBe(true);
			} finally {
				clock.mockRestore();
			}
			expect(await stub.reviewContinuationEvidence(fresh)).toEqual({
				eligible: false,
				reason: "submission_time",
			});
			const afterGrant = { ...fresh, reviewId: "9003" };
			expect(await record(stub, afterGrant, receivedAt + 200, receivedAt + 200)).toBe(true);
			expect(await stub.reviewContinuationEvidence(afterGrant)).toMatchObject({ eligible: true });
			expect(await read()).toEqual({ eligible: false, reason: "lifetime_changed" });
		});

		it("refuses a binding after a direct transfer away and back between live installations", async () => {
			const { stub, binding, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			expect(await read()).toMatchObject({ eligible: true });
			await stub.reconcileInstallation(
				"200",
				[{ ...github("7", "site"), installationId: "200" }],
				"nonce-2",
			);
			expect(await consent()).toBe(false);
			await stub.reconcileInstallation("100", [github("7", "site")], "nonce-1");
			const live = await stub.reviewContinuationRepository(binding.repositoryId);
			expect(live).toMatchObject({ installationId: "100", connection: "nonce-1" });
			expect(live?.epoch).not.toEqual(binding.epoch);
			expect(await consent()).toBe(false);
			expect(await read()).toEqual({ eligible: false, reason: "lifetime_changed" });
			const fresh = { ...evidenceInput, reviewId: "9002" };
			expect(await record(stub, fresh)).toBe(true);
			expect(await stub.reviewContinuationEvidence(fresh)).toEqual({
				eligible: false,
				reason: "opt_in_missing",
			});
		});

		it("refuses a receipt recorded under another internal repository ID", async () => {
			const { stub, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec("UPDATE review_receipts SET repository_id = ?", crypto.randomUUID());
			});
			expect(await read()).toEqual({ eligible: false, reason: "repository_changed" });
		});

		it("fails closed without a repository, receipt, or recorded branch", async () => {
			expect(await registry().reviewContinuationEvidence(evidenceInput)).toEqual({
				eligible: false,
				reason: "repository_missing",
			});
			const { stub, consent, read } = await fixture(null);
			expect(await consent()).toBe(true);
			expect(await read()).toEqual({ eligible: false, reason: "missing_receipt" });
			expect(await record(stub)).toBe(true);
			expect(await read()).toEqual({ eligible: false, reason: "ownership_incomplete" });
		});

		it("can display a legacy run but cannot use it as proof", async () => {
			const { stub, runId, consent, read } = await fixture("feature/fix", null);
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			expect((await stub.getRun(runId))?.pullRequest).toEqual({
				repository: "acme/site",
				number: 12,
				url: "https://github.com/acme/site/pull/12",
				head: COMMIT,
				branch: "feature/fix",
			});
			expect(await read()).toEqual({ eligible: false, reason: "ownership_missing" });
		});

		it("uses the current name of the repository with the same immutable id", async () => {
			const { stub, runId, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			await stub.syncRepositories([github("7", "new-name"), github("8", "site")]);
			expect(await read()).toMatchObject({
				eligible: true,
				expected: { repo: "new-name", repositoryId: "7", commitSha: COMMIT },
			});
			expect((await stub.getRun(runId))?.pullRequest).toMatchObject({ repository: "acme/site" });
		});

		it("refuses both a binding change and a receipt for a different repository with the same name", async () => {
			const { stub, agent, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			expect(await read()).toMatchObject({ eligible: true });

			const [repositoryId = ""] = await stub.syncRepositories([github("8", "site")]);
			await saveAgent(stub, agent.id, { ...builder, repositoryId });
			expect(await read()).toEqual({ eligible: false, reason: "conversation_ineligible" });

			const binding = await stub.reviewContinuationRepository(repositoryId);
			if (!binding) throw new Error("Expected a live repository binding");
			const clock = vi.spyOn(Date, "now").mockReturnValue(consentedAt);
			try {
				expect(await stub.setReviewContinuationConsent(binding, ["4182"], "owner")).toBe(true);
			} finally {
				clock.mockRestore();
			}
			expect(await record(stub, evidenceInput, submittedAt, receivedAt, "8")).toBe(true);
			expect(
				await stub.reviewContinuationEvidence({ ...evidenceInput, repositoryExternalId: "8" }),
			).toEqual({ eligible: false, reason: "ownership_missing" });
		});

		it("refuses otherwise matching evidence with two owning conversations", async () => {
			const { stub, agent, runId, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			expect(await read()).toMatchObject({ eligible: true });
			const other = await stub.startConversation(agent.id, "Ada");
			if (!other) throw new Error("Expected a second conversation");
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec(
					"INSERT INTO runs (id, agent_id, conversation_id, started_by, provider, model, status, started_at, ended_at, pull_request) SELECT ?, agent_id, ?, started_by, provider, model, status, started_at, ended_at, pull_request FROM runs WHERE id = ?",
					crypto.randomUUID(),
					other.id,
					runId,
				);
			});
			expect(await read()).toEqual({ eligible: false, reason: "ownership_ambiguous" });
		});

		it.each([
			["child conversation", "UPDATE conversations SET root_id = 'root'"],
			["replay conversation", "UPDATE conversations SET replay_of = 'original'"],
			["child run", "UPDATE runs SET parent_run_id = 'parent'"],
			["replay run", "UPDATE runs SET replay_of = 'original'"],
			["stopped run", "UPDATE runs SET status = 'stopped'"],
			["deleted owning trigger", "UPDATE conversations SET trigger_id = 'gone'"],
		])("excludes a %s even with consent", async (_why, mutation) => {
			const { stub, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			expect(await read()).toMatchObject({ eligible: true });
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec(mutation);
			});
			expect(await read()).toEqual({ eligible: false, reason: "conversation_ineligible" });
		});

		it("respects the owning agent's pause", async () => {
			const { stub, agent, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			const observed = snapshot(await read());
			expect(await stub.pauseAgent(agent.id, "owner")).toBeTruthy();
			expect(await read()).toEqual({ eligible: false, reason: "conversation_ineligible" });
			await expectUnchangedRefusal(stub, observed);
		});

		it("refuses a run whose owning agent was removed after consent", async () => {
			const { stub, agent, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			expect(await read()).toMatchObject({ eligible: true });
			expect(await stub.removeAgent(agent.id)).toBe(true);
			expect(await read()).toEqual({ eligible: false, reason: "conversation_ineligible" });
		});

		it("refuses a recorded run after the conversation's team changes its responder", async () => {
			const { stub, agent, conversation, consent, read } = await fixture();
			const team = await stub.createTeam({ name: "Builders", description: null, lead: agent.id });
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec(
					"UPDATE conversations SET team_id = ? WHERE id = ?",
					team.id,
					conversation.id,
				);
			});
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			expect(await read()).toMatchObject({ eligible: true });
			const successor = await stub.createAgent({
				name: "Successor",
				description: null,
				provider: "anthropic",
				model: "claude-sonnet-5-5",
				instructions: null,
			});
			await stub.setTeamGraph(team.id, {
				lead: successor.id,
				members: [
					{ kind: "agent", id: agent.id },
					{ kind: "agent", id: successor.id },
				],
				edges: [],
			});
			expect(await read()).toEqual({ eligible: false, reason: "conversation_ineligible" });
		});

		it("excludes an independent review and respects the owning trigger's pause", async () => {
			const { stub, binding, agent, conversation, runId, consent, read } = await fixture();
			expect(await consent()).toBe(true);
			expect(await record(stub)).toBe(true);
			const made = await stub.createTrigger(
				{ name: "Origin", prompt: "Build", target: { kind: "agent", agentId: agent.id } },
				"Ada",
			);
			if ("status" in made) throw new Error(made.message);
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec(
					"UPDATE conversations SET trigger_id = ? WHERE id = ?",
					made.trigger.id,
					conversation.id,
				);
			});
			expect(await read()).toMatchObject({ eligible: true });
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec("UPDATE triggers SET active = 0 WHERE id = ?", made.trigger.id);
			});
			expect(await read()).toEqual({ eligible: false, reason: "conversation_ineligible" });
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec(
					"UPDATE triggers SET active = 1, pull_request = 1 WHERE id = ?",
					made.trigger.id,
				);
			});
			expect(await read()).toEqual({ eligible: false, reason: "conversation_ineligible" });
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec("UPDATE conversations SET trigger_id = NULL");
				storage.sql.exec(
					"INSERT INTO pull_request_reviews (id, repository_id, repository, number, head, source_run_id, conversation_id, status, created_at, updated_at) VALUES ('review', ?, 'acme/site', 12, ?, ?, ?, 'posted', 1, 2)",
					binding.repositoryId,
					COMMIT,
					runId,
					conversation.id,
				);
			});
			expect(await read()).toEqual({ eligible: false, reason: "conversation_ineligible" });
		});
	});
});
