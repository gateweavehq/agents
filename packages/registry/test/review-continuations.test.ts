/**
 * The durable extraction receipts of signed pull_request_review deliveries: written once for
 * a repository of the workspace, never for another's, idempotent on duplicate delivery, and
 * admitting nothing.
 */
import { env } from "cloudflare:workers";
import type { RepositoryInput } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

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
});
