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
			await stub.recordPullRequestReview("github", "7", "100", 12, COMMIT, "9001", "4182"),
		).toBe(true);
		// A duplicate delivery of the same review changes nothing.
		expect(
			await stub.recordPullRequestReview("github", "7", "100", 12, COMMIT, "9001", "4182"),
		).toBe(false);
		// A different review, or the same review on another commit, is its own receipt.
		expect(
			await stub.recordPullRequestReview("github", "7", "100", 12, COMMIT, "9002", "4182"),
		).toBe(true);
		expect(
			await stub.recordPullRequestReview("github", "7", "100", 12, "d".repeat(40), "9001", "4182"),
		).toBe(true);
	});

	it("is refused before insertion for an id that is no canonical positive decimal", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		for (const bad of ["0", "007", "abc", "x!"]) {
			expect(
				await stub.recordPullRequestReview("github", "7", "100", 12, COMMIT, bad, "4182"),
			).toBe(false);
			expect(
				await stub.recordPullRequestReview("github", "7", "100", 12, COMMIT, "9001", bad),
			).toBe(false);
		}
		// Nothing of the malformed deliveries was inserted: the well-formed one is still new.
		expect(
			await stub.recordPullRequestReview("github", "7", "100", 12, COMMIT, "9001", "4182"),
		).toBe(true);
	});

	it("is refused when the repository belongs to another installation, even of this workspace", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		expect(
			await stub.recordPullRequestReview("github", "7", "999", 12, COMMIT, "9001", "4182"),
		).toBe(false);
		expect(
			await stub.recordPullRequestReview("github", "7", "100", 12, COMMIT, "9001", "4182"),
		).toBe(true);
	});

	it("is refused for a repository the workspace does not have", async () => {
		const stub = registry();
		await stub.syncRepositories([github("7", "site")]);
		expect(
			await stub.recordPullRequestReview("github", "8", "100", 12, COMMIT, "9001", "4182"),
		).toBe(false);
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
				await stub.recordPullRequestReview("github", "7", "100", 12, COMMIT, "9001", "4182"),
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
			await noTrigger.recordPullRequestReview("github", "7", "100", 12, COMMIT, "9001", "4182");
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
			await incomplete.recordPullRequestReview("github", "7", "100", 12, COMMIT, "9001", "4182");
			expect(await incomplete.reviewContinuationEvidence(evidenceInput)).toEqual({
				eligible: false,
				reason: "ownership_incomplete",
			});
		});
	});
});
