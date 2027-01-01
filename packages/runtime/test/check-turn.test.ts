/**
 * The turn a failed check takes in a conversation (AGT-221): it answers the registry's message as
 * an event in the conversation that owns the pull request, once, with nobody waiting.
 */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { conversationBranch } from "@gateweave/agents-model";
import { getAgentByName } from "agents";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationName } from "../src";
import { anthropicStream, fakeModel, KEY } from "./support";

afterEach(() => {
	vi.restoreAllMocks();
});

const HEAD = "a".repeat(40);
const TEXT = "A check failed on your pull request #12 in acme/site.";

/** A person's conversation whose run left a pull request, and a receipt a fresh read cleared. */
async function cleared() {
	const workspaceId = crypto.randomUUID();
	const registry = env.REGISTRY.getByName(workspaceId);
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const [repositoryId = ""] = await registry.syncRepositories([
		{
			provider: "github",
			externalId: "7",
			installationId: "100",
			owner: "acme",
			name: "site",
			defaultBranch: "main",
			private: true,
		},
	]);
	const agent = await registry.createAgent({
		name: "Builder",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
	});
	await runInDurableObject(registry, async (_, state) => {
		state.storage.kv.put("check-evidence-connection:100", { token: "nonce-1", removed: false });
		state.storage.sql.exec(
			"UPDATE agent_definitions SET repository_id = ? WHERE agent_id = ?",
			repositoryId,
			agent.id,
		);
	});
	const conversation = (await registry.startConversation(agent.id, "user-ada"))?.id ?? "";
	const begun = await registry.beginTurn(conversation, "Build it");
	if ("status" in begun) throw new Error(begun.message);
	await registry.recordRunPullRequest(begun.runId, {
		repository: "acme/site",
		number: 12,
		url: "https://github.com/acme/site/pull/12",
		repositoryExternalId: "7",
		head: HEAD,
		branch: conversationBranch(conversation),
		oracle: "clean",
	});
	await registry.finishRun(begun.runId, {
		status: "succeeded",
		error: null,
		steps: 1,
		inputTokens: 1,
		outputTokens: 1,
		cachedInputTokens: 0,
		cost: null,
		endedAt: Date.now(),
	});
	const observed = await registry.checkContinuationRepository(repositoryId);
	if (!observed) throw new Error("no connection");
	const { settings: _, ...binding } = observed;
	await registry.setCheckContinuation(
		binding,
		{ enabled: true, checks: [{ appId: 15368, name: "test" }], maxTurnsPerPr: 3 },
		"user-ada",
	);
	await registry.recordCheckSuite({
		externalId: "7",
		installationId: "100",
		connection: "nonce-1",
		checkSuiteId: "900",
		headSha: HEAD,
		deliveryId: null,
	});
	const [receipt] = await registry.listCheckReceipts();
	if (!receipt) throw new Error("no receipt");
	const attemptId = crypto.randomUUID();
	await runInDurableObject(registry, async (instance, state) => {
		state.storage.sql.exec(
			"UPDATE check_receipts SET attempt_id = ?, cleared_at = ?, next_attempt_at = ?",
			attemptId,
			Date.now(),
			Date.now() + 3_600_000,
		);
		(instance as unknown as { env: Record<string, unknown> }).env.CHECK_CONTINUATION = "on";
	});
	const stub = await getAgentByName(env.CONVERSATIONS, conversationName(workspaceId, conversation));
	return { registry, stub, receiptId: receipt.id, attemptId };
}

describe("a failed check's turn", () => {
	it("answers the message as an event, once", async () => {
		const { registry, stub, receiptId, attemptId } = await cleared();
		const requests = fakeModel(() => anthropicStream("Fixed."));

		const outcome = await stub.checkTurn(receiptId, attemptId, TEXT);
		if (outcome.runId === null) throw new Error(outcome.error);
		await vi.waitFor(async () =>
			expect(await registry.getRun(outcome.runId)).toMatchObject({ status: "succeeded" }),
		);
		expect(requests).toHaveLength(1);
		expect(JSON.stringify(requests[0]?.body.messages)).toContain(TEXT);
		const transcript = JSON.parse(await stub.transcript()) as {
			role: string;
			metadata?: unknown;
		}[];
		expect(transcript.map((message) => message.role)).toEqual(["user", "assistant"]);
		// Shown as an event, and read by the rules on targets as text from outside.
		expect(transcript[0]?.metadata).toEqual({ source: "trigger" });

		expect(await stub.checkTurn(receiptId, attemptId, TEXT)).toEqual({
			runId: null,
			error: "This failed check has no turn to take",
		});
		expect(requests).toHaveLength(1);
	});
});
