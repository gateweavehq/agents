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
		const PULL = {
			repository: "acme/site",
			number: 12,
			url: "https://github.com/acme/site/pull/12",
		};

		async function owningRun(stub: ReturnType<typeof registry>, branch = "feature/fix") {
			await stub.saveProviderKey({ provider: "anthropic", key: "sk-ant-api03-abcdefgh" }, "Ada");
			await stub.syncRepositories([github("7", "site")]);
			await seedLiveScope(stub, "100", "nonce-1");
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
				provenance: {
					connection: "nonce-1",
					repositoryId: expect.any(String),
					epoch: "",
					submittedAt: null,
				},
			});
		});

		it("refuses a receipt whose provenance was never confirmed, as dedup-only evidence", async () => {
			const stub = registry();
			const { begun, conversation } = await owningRun(stub);
			void begun;
			void conversation;
			// No live scope: the receipt records, but its provenance stays unknown.
			await runInDurableObject(stub, async (instance) => {
				const exposed = instance as unknown as {
					ctx: { storage: { kv: { delete(key: string): void } } };
				};
				exposed.ctx.storage.kv.delete("check-evidence-connection:100");
			});
			// owningRun seeded a live scope; delete it and re-record without confirmation.
			await runInDurableObject(stub, async (instance) => {
				const exposed = instance as unknown as {
					ctx: { storage: { sql: { exec(sql: string): void } } };
				};
				exposed.ctx.storage.sql.exec("DELETE FROM review_receipts");
			});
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
			);
			expect(await stub.reviewContinuationEvidence(evidenceInput)).toEqual({
				eligible: false,
				reason: "provenance_unknown",
			});
		});

		it("refuses retired, removed, replaced, epoch-shifted and moving provenance", async () => {
			const input = evidenceInput;
			// Retired: the receipt's own connection lifetime was retired by a relink.
			const retired = registry();
			await owningRun(retired);
			await retired.recordPullRequestReview(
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
			await runInDurableObject(retired, async (instance) => {
				const exposed = instance as unknown as {
					ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
				};
				exposed.ctx.storage.kv.put("check-evidence-retired:100:nonce-1", true);
			});
			expect((await retired.reviewContinuationEvidence(input)).eligible).toBe(false);
			expect(await retired.reviewContinuationEvidence(input)).toMatchObject({
				reason: "installation_retired",
			});

			// Removed: the live scope records this very token's removal.
			const removed = registry();
			await owningRun(removed);
			await removed.recordPullRequestReview(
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
			await runInDurableObject(removed, async (instance) => {
				const exposed = instance as unknown as {
					ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
				};
				exposed.ctx.storage.kv.put("check-evidence-connection:100", {
					token: "nonce-1",
					removed: true,
				});
			});
			expect(await removed.reviewContinuationEvidence(input)).toMatchObject({
				eligible: false,
				reason: "installation_removed",
			});

			// Replaced: a relinked live scope names a different token.
			const replaced = registry();
			await owningRun(replaced);
			await replaced.recordPullRequestReview(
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
			await runInDurableObject(replaced, async (instance) => {
				const exposed = instance as unknown as {
					ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
				};
				exposed.ctx.storage.kv.put("check-evidence-connection:100", {
					token: "nonce-2",
					removed: false,
				});
			});
			expect(await replaced.reviewContinuationEvidence(input)).toMatchObject({
				eligible: false,
				reason: "installation_replaced",
			});

			// Lifetime changed: same connection, but the repository's reachability epoch turned.
			const shifted = registry();
			await owningRun(shifted);
			await shifted.recordPullRequestReview(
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
			await runInDurableObject(shifted, async (instance) => {
				const exposed = instance as unknown as {
					ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
				};
				exposed.ctx.storage.kv.put("check-evidence-installation:100", "inst-2");
			});
			expect(await shifted.reviewContinuationEvidence(input)).toMatchObject({
				eligible: false,
				reason: "lifetime_changed",
			});

			// Repository changed: scope and epoch are plausibly live, but the receipt was
			// recorded under another internal repository row than the signed identity resolves to.
			const rebound = registry();
			await owningRun(rebound);
			await rebound.recordPullRequestReview(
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
			await runInDurableObject(rebound, async (instance) => {
				const exposed = instance as unknown as {
					ctx: { storage: { sql: { exec(sql: string, ...args: unknown[]): void } } };
				};
				exposed.ctx.storage.sql.exec(
					"UPDATE review_receipts SET repository_id = ? WHERE review_id = '9001'",
					crypto.randomUUID(),
				);
			});
			expect(await rebound.reviewContinuationEvidence(input)).toMatchObject({
				eligible: false,
				reason: "repository_changed",
			});

			// Moving: the workspace freeze refuses the read entirely.
			const moving = registry();
			await owningRun(moving);
			await moving.recordPullRequestReview(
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
			await runInDurableObject(moving, async (instance) => {
				const exposed = instance as unknown as {
					ctx: { storage: { kv: { put(key: string, value: unknown): void } } };
				};
				exposed.ctx.storage.kv.put("move.freeze", { token: "t", until: Date.now() + 60000 });
			});
			expect(await moving.reviewContinuationEvidence(input)).toMatchObject({
				eligible: false,
				reason: "workspace_moving",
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
			await seedLiveScope(noTrigger, "100", "nonce-1");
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
			await seedLiveScope(incomplete, "100", "nonce-1");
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
