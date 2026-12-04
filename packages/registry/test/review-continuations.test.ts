/**
 * The durable extraction receipts of signed pull_request_review deliveries: written once for
 * a repository of the workspace, never for another's, idempotent on duplicate delivery, and
 * admitting nothing.
 */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { RepositoryInput } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

async function pullTrigger(stub: ReturnType<typeof registry>, agentId: string) {
	const made = await stub.createTrigger(
		{ name: "Review pull requests", prompt: "Review it", target: { kind: "agent", agentId } },
		"Ada",
	);
	if ("status" in made) throw new Error(made.message);
	await runInDurableObject(stub, async (instance) => {
		const exposed = instance as unknown as {
			ctx: { storage: { sql: { exec(sql: string, ...args: unknown[]): void } } };
		};
		exposed.ctx.storage.sql.exec(
			"UPDATE triggers SET pull_request = 1 WHERE id = ?",
			made.trigger.id,
		);
	});
}

const COMMIT = "c".repeat(40);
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

	it("carries the connection lifetime, the repository and the signed submission time", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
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
					"SELECT installation_connection, repository_id, submitted_at, received_at FROM review_receipts",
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
		expect(row.submitted_at).toBe(submitted);
		expect(row.received_at).toBeGreaterThan(0);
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
		// Retire the lifetime the first receipt was written under, as a relink does.
		await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
			};
			exposed.ctx.storage.kv.put("check-evidence-retired:100:nonce-1", true);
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
		// And the first receipt is untouched: it still blocks its exact duplicate.
		const rows = await runInDurableObject(stub, async (instance) => {
			const exposed = instance as unknown as {
				ctx: { storage: { sql: { exec(sql: string): { toArray(): unknown[] } } } };
			};
			return exposed.ctx.storage.sql
				.exec("SELECT installation_connection FROM review_receipts")
				.toArray() as { installation_connection: string }[];
		});
		expect(rows).toHaveLength(1);
		expect(rows[0]?.installation_connection).toBe("nonce-1");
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
				.exec(
					"SELECT installation_connection, submitted_at FROM review_receipts ORDER BY received_at",
				)
				.toArray() as { installation_connection: string | null; submitted_at: number | null }[];
		});
		expect(rows).toHaveLength(2);
		expect(rows[0]?.installation_connection).toBeNull();
		expect(rows[0]?.submitted_at).toBeNull();
	});

	describe("local review-continuation evidence", () => {
		const PULL = {
			repository: "acme/site",
			number: 12,
			url: "https://github.com/acme/site/pull/12",
		};

		async function owningRun(stub: ReturnType<typeof registry>, branch = "feature/fix") {
			await stub.saveProviderKey({ provider: "anthropic", key: "sk-ant-api03-abcdefgh" }, "Ada");
			await stub.syncRepositories([github("7", "site")]);
			const agent = await stub.createAgent({
				name: "Builder",
				description: null,
				provider: "anthropic",
				model: "claude-sonnet-5-5",
				instructions: null,
				sandbox: false,
			});
			await pullTrigger(stub, agent.id);
			const conversation = (await stub.startConversation(agent.id, "Ada"))?.id ?? "";
			const begun = await stub.beginTurn(conversation, "Build it");
			if ("status" in begun) throw new Error(begun.message);
			await stub.recordRunPullRequest(begun.runId, {
				...PULL,
				head: COMMIT,
				branch,
			});
			return { begun, conversation };
		}

		const evidenceInput = {
			provider: "github",
			repositoryExternalId: "7",
			installationId: "100",
			pullNumber: 12,
			reviewCommit: COMMIT,
			reviewId: "9001",
			reviewerId: "4182",
		} as const;

		it("returns exact bounded coordinates for one recorded owning conversation", async () => {
			const stub = registry();
			const { begun, conversation } = await owningRun(stub);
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
			expect(await stub.reviewContinuationEvidence(evidenceInput)).toEqual({
				eligible: true,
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
				conversationId: conversation,
				runId: begun.runId,
			});
		});

		it("fails closed without a receipt, trigger, branch, or unambiguous owner", async () => {
			const missing = registry();
			expect(await missing.reviewContinuationEvidence(evidenceInput)).toEqual({
				eligible: false,
				reason: "repository_missing",
			});

			const noReceipt = registry();
			await owningRun(noReceipt);
			expect(await noReceipt.reviewContinuationEvidence(evidenceInput)).toEqual({
				eligible: false,
				reason: "missing_receipt",
			});

			const noTrigger = registry();
			await noTrigger.saveProviderKey(
				{ provider: "anthropic", key: "sk-ant-api03-abcdefgh" },
				"Ada",
			);
			await noTrigger.syncRepositories([github("7", "site")]);
			const agent = await noTrigger.createAgent({
				name: "Builder",
				description: null,
				provider: "anthropic",
				model: "claude-sonnet-5-5",
				instructions: null,
				sandbox: false,
			});
			const conversation = (await noTrigger.startConversation(agent.id, "Ada"))?.id ?? "";
			const begun = await noTrigger.beginTurn(conversation, "Build it");
			if ("status" in begun) throw new Error(begun.message);
			await noTrigger.recordRunPullRequest(begun.runId, {
				...PULL,
				head: COMMIT,
				branch: "feature/fix",
			});
			await noTrigger.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			);
			expect(await noTrigger.reviewContinuationEvidence(evidenceInput)).toEqual({
				eligible: false,
				reason: "opt_in_missing",
			});

			const incomplete = registry();
			await incomplete.saveProviderKey(
				{ provider: "anthropic", key: "sk-ant-api03-abcdefgh" },
				"Ada",
			);
			await incomplete.syncRepositories([github("7", "site")]);
			const incompleteAgent = await incomplete.createAgent({
				name: "Builder",
				description: null,
				provider: "anthropic",
				model: "claude-sonnet-5-5",
				instructions: null,
				sandbox: false,
			});
			await pullTrigger(incomplete, incompleteAgent.id);
			const oldConversation =
				(await incomplete.startConversation(incompleteAgent.id, "Ada"))?.id ?? "";
			const oldBegun = await incomplete.beginTurn(oldConversation, "Build it");
			if ("status" in oldBegun) throw new Error(oldBegun.message);
			await incomplete.recordRunPullRequest(oldBegun.runId, { ...PULL, head: COMMIT });
			await incomplete.recordPullRequestReview(
				"github",
				"7",
				"100",
				12,
				COMMIT,
				"9001",
				"4182",
				"nonce-1",
				null,
			);
			expect(await incomplete.reviewContinuationEvidence(evidenceInput)).toEqual({
				eligible: false,
				reason: "ownership_incomplete",
			});
		});
	});
});
