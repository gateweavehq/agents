import {
	type AgentDefinitionInput,
	agentDefinitionInput,
	EVALUATION_RUNNER_POLICY,
	EVALUATION_TOOL_POLICY,
} from "@gateweave/agents-model";
import * as v from "valibot";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { FakeGitHub } from "./fake-github";
import { FakeModels } from "./fake-models";
import { callServerFn } from "./server-fn";

const origin = "https://agents.test";
const KEY = "sk-ant-api03-correct-horse-battery";
const models = new FakeModels({
	[KEY]: { provider: "anthropic", models: ["claude-sonnet-5-5", "claude-opus-5-5"] },
});

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin, { models, github: new FakeGitHub(), withSandbox: true });
});

afterAll(async () => {
	await agents?.dispose();
});

it("lets only owners and admins run a saved case, and says which cases a new setup has not met", async () => {
	const slug = "cases";
	const owner = await signUp(agents, origin, "ada-cases");
	const workspaceId = await createWorkspace(agents, origin, owner.headers, slug);
	const member = await signUp(agents, origin, "member-cases");
	await agents.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
		)
		.bind(crypto.randomUUID(), workspaceId, member.userId, Date.now())
		.run();
	const registry = await agents.registry(workspaceId);
	const [repositoryId = null] = await registry.syncRepositories([
		{
			provider: "github",
			externalId: "7",
			installationId: "99",
			owner: "test-only",
			name: "checkout",
			defaultBranch: "main",
			private: true,
		},
	]);
	const input: AgentDefinitionInput = {
		name: "Builder",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: {
			assetId: await registry.createLibraryAsset({
				kind: "instructions",
				name: "Rules",
				text: "Keep it small.",
			}),
			version: 1,
		},
		sandbox: true,
		repositoryId,
	};
	const agent = await registry.createAgent(input);
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const conversation = await registry.startConversation(agent.id, owner.userId);
	const turn = await registry.beginTurn(conversation?.id ?? "", "The words of the first run");
	if ("status" in turn) throw new Error(turn.message);
	const caseId = turn.runId;
	await registry.recordRunStartingRevision(
		caseId,
		{ repositoryId: "7", commit: "7".repeat(40) },
		{ toolPolicy: EVALUATION_TOOL_POLICY, runnerPolicy: EVALUATION_RUNNER_POLICY },
	);
	await registry.finishRun(caseId, {
		status: "failed",
		error: null,
		steps: 1,
		inputTokens: 0,
		outputTokens: 0,
		cachedInputTokens: 0,
		cost: null,
		endedAt: Date.now(),
	});
	await registry.saveEvaluationDraft(caseId);

	const call = (person: typeof owner, name: string, data: unknown, method?: "GET" | "POST") =>
		callServerFn(agents, origin, name, {
			data,
			cookie: person.headers.cookie,
			client: person.headers["cf-connecting-ip"],
			method,
		});
	const run = (person = owner) => call(person, "runCaseAgain", { slug, runId: caseId });
	const write = (person: typeof owner, message: string) =>
		call(person, "setCaseMessage", { slug, runId: caseId, message });
	const page = async (path: string, person = owner) => {
		const response = await agents.fetch(`${origin}/${slug}/${path}`, {
			headers: { cookie: person.headers.cookie },
		});
		// React separates adjacent text nodes with comments.
		return (await response.text()).replaceAll("<!-- -->", "");
	};
	const NOT_RUN = "1 saved case has not been run with this setup";

	// Starts empty, and nothing runs without it.
	const empty = await page(`runs/${caseId}`);
	expect(empty).toContain("Run this case again");
	expect(empty).not.toContain("The words of the first run");
	expect(await run()).toMatchObject({
		failed: true,
		text: expect.stringContaining("Write the message to run this case with first"),
	});
	expect((await write(owner, "")).failed).toBe(true);

	for (const answer of [await write(member, "Run the case"), await run(member)]) {
		expect(answer).toMatchObject({
			failed: true,
			text: expect.stringContaining("Only an owner or admin can run a case"),
		});
	}
	expect(await page(`runs/${caseId}`, member)).not.toContain("Run this case again");
	expect((await write(owner, "Run the case")).failed).toBe(false);
	expect(await registry.listCaseRuns(caseId)).toEqual([]);

	// The run it was saved from had this setup.
	expect(await page(`agents/${agent.id}`)).not.toContain("not been run with this setup");
	await registry.updateAgent(
		agent.id,
		v.parse(agentDefinitionInput, { ...input, model: "claude-opus-5-5" }),
		agent.updatedAt,
	);
	const changed = await page(`agents/${agent.id}`);
	expect(changed).toContain(NOT_RUN);
	expect(changed).toContain(`/${slug}/runs/${caseId}`);
	expect(await page(`agents/${agent.id}`, member)).not.toContain("not been run with this setup");

	// A refusal comes in the registry's words.
	await registry.pauseAgent(agent.id, owner.userId);
	const refused = await run();
	expect(refused).toMatchObject({ failed: true, text: expect.stringMatching(/paused/i) });
	await registry.resumeAgent(agent.id);

	expect((await run()).failed).toBe(false);
	const [latest] = (await registry.listCaseRuns(caseId)).reverse();
	expect(latest?.runId).toEqual(expect.any(String));
	expect(await page(`agents/${agent.id}`)).not.toContain("not been run with this setup");
	const listed = await page(`runs/${caseId}`);
	expect(listed).toContain("Today&#x27;s setup");
	expect(listed).toContain(`/${slug}/runs/${latest?.runId}`);

	const current = (await registry.listAgents()).find((each) => each.id === agent.id);
	await registry.updateAgent(
		agent.id,
		v.parse(agentDefinitionInput, input),
		current?.updatedAt ?? 0,
	);
	// The first run had this setup again, so nothing is asked for.
	expect(await page(`agents/${agent.id}`)).not.toContain("not been run with this setup");
});
