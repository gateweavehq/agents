import { env } from "cloudflare:workers";
import { getAgentByName } from "agents";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationName } from "../src";
import { anthropicStream, fakeModel, KEY } from "./support";

afterEach(() => {
	vi.restoreAllMocks();
});

const MESSAGE = "Write a note about [data: input.title]";

/** A flow's run at its agent step, and the conversation the registry opened for it. */
async function atAgentStep() {
	const workspaceId = crypto.randomUUID();
	const registry = env.REGISTRY.getByName(workspaceId);
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const agent = await registry.createAgent({
		name: "Writer",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
	});
	const prompt = "Write a note about {{input.title}}";
	const flow = await registry.saveFlow(
		{
			definition: {
				format: 1,
				name: "Release note",
				trigger: { kind: "manual" },
				steps: [{ id: "draft", kind: "agent", agentId: agent.id, prompt }],
			},
		},
		"user-ada",
	);
	if ("status" in flow) throw new Error(flow.message);
	await registry.setFlowEnabled(flow.id, true);
	const run = await registry.startFlowRun(flow.id, { startedBy: "user-ada" });
	if ("status" in run) throw new Error(run.message);
	await registry.beginFlowStep(run.id, "draft");
	const admitted = await registry.admitFlowTask(run.id, "draft", MESSAGE);
	if (admitted.status !== "start") throw new Error(admitted.status);
	const conversation = await getAgentByName(
		env.CONVERSATIONS,
		conversationName(workspaceId, admitted.conversationId),
	);
	return { registry, agent, flow, run, conversation, prompt, ...admitted };
}

describe("a flow's agent step", () => {
	it("is an ordinary run of the agent, the flow's own, whose answer can be read", async () => {
		const { registry, agent, flow, run, conversation } = await atAgentStep();
		const requests = fakeModel(() => anthropicStream("A short note."));
		const { runId } = await conversation.outsideTurn(MESSAGE);
		if (runId === null) throw new Error("No run began");
		await vi.waitFor(async () =>
			expect(await registry.getRun(runId)).toMatchObject({ status: "succeeded" }),
		);
		expect(await registry.getRun(runId)).toMatchObject({
			agentId: agent.id,
			triggerId: flow.id,
			flowName: "Release note",
			startedBy: `trigger:${flow.id}`,
		});
		await vi.waitFor(async () => expect(await conversation.runAnswer(runId)).toBe("A short note."));
		expect(JSON.stringify(requests[0]?.body.messages)).toContain("[data: input.title]");

		// Begun again it has the run it had, and the conversation takes no second one.
		expect(await registry.admitFlowTask(run.id, "draft", MESSAGE)).toEqual({
			status: "duplicate",
			runId,
		});
		expect((await conversation.outsideTurn(MESSAGE)).runId).toBeNull();
		expect(await registry.listRuns()).toHaveLength(1);
	});

	it("carries its author's prompt as trusted words, and the rest as from outside", async () => {
		const { registry, conversationId, prompt } = await atAgentStep();
		expect(await registry.beginOutsideTurn(conversationId, MESSAGE)).toMatchObject({
			origin: "trigger",
			triggerPrompt: prompt,
		});
	});

	it("begins no run over the workspace's budget, and says so", async () => {
		const { registry, run, conversation } = await atAgentStep();
		await registry.setModelKeyCaps({ daily: "0", monthly: "" });
		const outcome = await conversation.outsideTurn(MESSAGE);
		expect(outcome).toMatchObject({ runId: null, error: expect.stringMatching(/\w+ \w+/) });
		expect((await registry.listRuns()).filter(({ status }) => status !== "refused")).toEqual([]);
		expect(await registry.admitFlowTask(run.id, "draft", MESSAGE)).toMatchObject({
			status: "refused",
			message: outcome.runId === null ? outcome.error : "",
		});
	});

	it("is stopped with the flow's run, and the agent's own run says so", async () => {
		const { registry, run, conversation } = await atAgentStep();
		const requests = fakeModel(() => anthropicStream("Thinking", { end: false }));
		const { runId } = await conversation.outsideTurn(MESSAGE);
		if (runId === null) throw new Error("No run began");
		await vi.waitFor(() => expect(requests).toHaveLength(1));
		const stopped = await registry.stopFlowRun(run.id);
		if ("status" in stopped) throw new Error(stopped.message);
		expect(stopped.conversations).toHaveLength(1);
		await conversation.stopNestedTurn();
		await vi.waitFor(async () =>
			expect(await registry.getRun(runId)).toMatchObject({ status: "stopped" }),
		);
		expect(requests[0]?.signal?.aborted).toBe(true);
	});

	it("is stopped too when its run began that moment", async () => {
		const { registry, conversation } = await atAgentStep();
		const requests = fakeModel(() => anthropicStream("Too late"));
		const [{ runId }] = await Promise.all([
			conversation.outsideTurn(MESSAGE),
			conversation.stopNestedTurn(),
		]);
		if (runId === null) throw new Error("No run began");
		await vi.waitFor(async () =>
			expect(await registry.getRun(runId)).toMatchObject({ status: "stopped" }),
		);
		expect(requests).toHaveLength(0);
	});

	it("begins no run of an agent that is paused", async () => {
		const { registry, agent, conversation } = await atAgentStep();
		await registry.pauseAgent(agent.id, "admin");
		expect(await conversation.outsideTurn(MESSAGE)).toMatchObject({
			runId: null,
			error: expect.stringContaining("paused"),
		});
		expect(await registry.listRuns()).toEqual([]);
	});
});
