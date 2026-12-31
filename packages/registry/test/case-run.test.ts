import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
	type AgentDefinitionInput,
	agentDefinitionInput,
	EVALUATION_RUNNER_POLICY,
	EVALUATION_TOOL_POLICY,
} from "@gateweave/agents-model";
import * as v from "valibot";
import { expect, it } from "vitest";
import type { RegistryDO } from "../src";

const member = "user-ada";
const revision = { repositoryId: "7", commit: "b".repeat(40) };
const runtimePolicy = {
	toolPolicy: EVALUATION_TOOL_POLICY,
	runnerPolicy: EVALUATION_RUNNER_POLICY,
};
const registry = () => env.REGISTRY.getByName(crypto.randomUUID());
type Stub = ReturnType<typeof registry>;

function settings(instance: RegistryDO): Record<string, unknown> {
	return (instance as unknown as { env: Record<string, unknown> }).env;
}

/** Begins a turn where the server offers sandboxes, so a refusal is about the case. */
function attempt(stub: Stub, conversation: string) {
	return runInDurableObject(stub, async (instance) => {
		const bindings = settings(instance);
		const original = { ...bindings };
		Object.assign(bindings, {
			SANDBOX: {},
			GITHUB_APP_ID: "9",
			GITHUB_APP_PRIVATE_KEY: "test-only",
		});
		try {
			return await instance.beginTurn(conversation, "Private user message");
		} finally {
			for (const key of ["SANDBOX", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY"]) {
				if (key in original) bindings[key] = original[key];
				else delete bindings[key];
			}
		}
	});
}

async function begin(stub: Stub, conversation: string) {
	const turn = await attempt(stub, conversation);
	if ("status" in turn) throw new Error(turn.message);
	return turn;
}

async function definition(stub: Stub) {
	const [repositoryId = ""] = await stub.syncRepositories([
		{
			provider: "github",
			externalId: revision.repositoryId,
			installationId: "99",
			owner: "acme",
			name: "evaluation-site",
			defaultBranch: "main",
			private: true,
		},
	]);
	const assetId = await stub.createLibraryAsset({
		kind: "instructions",
		name: "rules",
		text: "Private instruction text",
	});
	await stub.saveProviderKey(
		{ provider: "anthropic", key: "sk-ant-api03-test-evaluation-key" },
		"Ada",
	);
	return {
		name: "Builder",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: { assetId, version: 1 },
		sandbox: true,
		repositoryId,
	} as const;
}

async function prepare(stub: Stub, input: AgentDefinitionInput) {
	const agent = await stub.createAgent(input);
	const conversation = await stub.startConversation(agent.id, member);
	if (!conversation) throw new Error("No conversation");
	return { agent, conversation: conversation.id };
}

async function save(stub: Stub, runId: string) {
	expect(
		await stub.finishRun(runId, {
			status: "failed",
			error: null,
			steps: 0,
			inputTokens: 0,
			outputTokens: 0,
			cachedInputTokens: 0,
			cost: null,
			endedAt: Date.now(),
		}),
	).toBe(true);
	expect(await stub.getEvaluationSetup(runId)).toBeNull();
	expect(await stub.saveEvaluationDraft(runId)).toEqual({ runId, createdAt: expect.any(Number) });
	return stub.getEvaluationSetup(runId);
}

async function savedCase(stub: Stub, patch: Record<string, unknown> = {}) {
	const input = { ...(await definition(stub)), ...patch };
	const { agent, conversation } = await prepare(stub, input);
	const { runId } = await begin(stub, conversation);
	await stub.recordRunStartingRevision(runId, revision, runtimePolicy);
	expect(await save(stub, runId)).toMatchObject({ status: "pinnable" });
	return { agent, input, runId };
}

async function started(stub: Stub, runId: string): Promise<string> {
	const made = await stub.startCaseRun(runId, member, true);
	if ("status" in made) throw new Error(made.message);
	return made.conversationId;
}

it("starts a case only for an owner or admin", async () => {
	const stub = registry();
	const { runId } = await savedCase(stub);
	expect(await stub.startCaseRun(runId, member, false)).toMatchObject({ status: "refused" });
	expect(await stub.startCaseRun("no-such-run", member, true)).toMatchObject({ status: "refused" });
	expect(await started(stub, runId)).toEqual(expect.any(String));
});

it("runs a case at its pinned commit, with its setup stored and nothing that writes outside", async () => {
	const stub = registry();
	const { runId } = await savedCase(stub);
	expect(await stub.listCaseRuns(runId)).toEqual([]);
	const conversation = await started(stub, runId);
	const turn = await begin(stub, conversation);
	expect(turn).toMatchObject({
		caseRun: { commit: revision.commit },
		sandbox: true,
		memory: false,
		mcpServers: [],
		edges: [],
	});
	const preview = await stub.getEvaluationSetup(runId);
	if (preview?.status !== "pinnable") throw new Error("Expected a pinnable case");
	expect(await stub.listCaseRuns(runId)).toEqual([
		{
			runId: turn.runId,
			status: "running",
			setupDigest: preview.manifest.digest,
			startedAt: expect.any(Number),
		},
	]);
});

it("takes one message, and is not replayed as an ordinary run", async () => {
	const stub = registry();
	const { runId } = await savedCase(stub);
	const conversation = await started(stub, runId);
	const turn = await begin(stub, conversation);
	await stub.finishRun(turn.runId, {
		status: "succeeded",
		error: null,
		steps: 1,
		inputTokens: 0,
		outputTokens: 0,
		cachedInputTokens: 0,
		cost: null,
		endedAt: Date.now(),
	});
	expect(await attempt(stub, conversation)).toMatchObject({
		status: "refused",
		message: expect.stringContaining("it takes one message"),
	});
	expect(await stub.replayRun(turn.runId, 0, member, true)).toMatchObject({ status: "refused" });
});

it("refuses a case whose agent may now write outside the sandbox", async () => {
	const stub = registry();
	const { runId, agent, input } = await savedCase(stub);
	await stub.updateAgent(
		agent.id,
		v.parse(agentDefinitionInput, { ...input, memory: true }),
		agent.updatedAt,
	);
	const conversation = await started(stub, runId);
	expect(await attempt(stub, conversation)).toMatchObject({
		status: "refused",
		message: expect.stringContaining("This case cannot be run: the agent's setup gives"),
	});
	expect(await stub.listCaseRuns(runId)).toEqual([]);
});

it("refuses a case run over the workspace's budget", async () => {
	const stub = registry();
	const { runId } = await savedCase(stub);
	const conversation = await started(stub, runId);
	await stub.setModelKeyCaps({ daily: "0", monthly: "" });
	expect(await attempt(stub, conversation)).toMatchObject({
		status: "refused",
		message: expect.stringMatching(/budget|limit|cap/i),
	});
});
