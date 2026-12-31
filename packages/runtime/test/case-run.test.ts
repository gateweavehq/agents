import { env } from "cloudflare:workers";
import {
	CHANGES_PART,
	EVALUATION_RUNNER_POLICY,
	EVALUATION_TOOL_POLICY,
} from "@gateweave/agents-model";
import { getAgentByName } from "agents";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationName } from "../src";
import { type FakeSandbox, goneHeads } from "./fake-sandbox";
import { anthropicStream, ask, connect, fakeModel, KEY } from "./support";

afterEach(() => {
	vi.restoreAllMocks();
	goneHeads.clear();
});

const COMMIT = "b".repeat(40);
const SITE = {
	provider: "github",
	externalId: "7",
	installationId: "99",
	owner: "acme",
	name: "site",
	defaultBranch: "main",
	private: true,
} as const;

/** A saved case of a run, and the conversation an admin started to run it again. */
async function startedCase() {
	const workspaceId = crypto.randomUUID();
	const registry = env.REGISTRY.getByName(workspaceId);
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const [repositoryId = ""] = await registry.syncRepositories([SITE]);
	const assetId = await registry.createLibraryAsset({
		kind: "instructions",
		name: "rules",
		text: "Keep it small.",
	});
	const agent = await registry.createAgent({
		name: "Builder",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: { assetId, version: 1 },
		sandbox: true,
		repositoryId,
	});
	const original = (await registry.startConversation(agent.id, "user-ada"))?.id ?? "";
	const begun = await registry.beginTurn(original, "The words of the first run");
	if ("status" in begun) throw new Error(begun.message);
	await registry.recordRunStartingRevision(
		begun.runId,
		{ repositoryId: SITE.externalId, commit: COMMIT },
		{ toolPolicy: EVALUATION_TOOL_POLICY, runnerPolicy: EVALUATION_RUNNER_POLICY },
	);
	await registry.finishRun(begun.runId, {
		status: "failed",
		error: null,
		steps: 1,
		inputTokens: 1,
		outputTokens: 1,
		cachedInputTokens: 0,
		cost: null,
		endedAt: Date.now(),
	});
	await registry.saveEvaluationDraft(begun.runId);
	const made = await registry.startCaseRun(begun.runId, "user-ada", true);
	if ("status" in made) throw new Error(made.message);
	const name = conversationName(workspaceId, made.conversationId);
	return {
		registry,
		caseId: begun.runId,
		stub: await getAgentByName(env.CONVERSATIONS, name),
		machine: (env.SANDBOX as unknown as DurableObjectNamespace<FakeSandbox>).getByName(name),
	};
}

describe("a case run", () => {
	it("checks out the case's commit and offers only the sandbox's tools", async () => {
		const { registry, caseId, stub, machine } = await startedCase();
		const requests = fakeModel(() => anthropicStream("Done."));
		const socket = await connect(stub);
		await ask(socket, "Run the case");
		await vi.waitFor(async () =>
			expect((await registry.listCaseRuns(caseId))[0]).toMatchObject({ status: "succeeded" }),
		);
		expect(await machine.pinnedCommit()).toBe(COMMIT);
		const body = JSON.stringify(requests[0]?.body);
		const tools = ((requests[0]?.body.tools ?? []) as { name: string }[]).map((tool) => tool.name);
		expect(tools).toContain("run_command");
		expect(tools).not.toContain("open_pull_request");
		expect(
			tools.filter(
				(name) => !/^(run_command|read_file|write_file|edit_file|find_files|search)$/.test(name),
			),
		).toEqual([]);
		expect(body).toContain(COMMIT);
		expect(body).not.toContain("The words of the first run");
		const [run] = await registry.listCaseRuns(caseId);
		expect(await registry.getRunStartingRevision(run?.runId ?? "")).toEqual({
			repositoryId: SITE.externalId,
			commit: COMMIT,
		});
		expect(run?.setupDigest).toMatch(/^[0-9a-f]{64}$/);
	});

	it("shows what it changed, though nothing is pushed", async () => {
		const { stub, machine } = await startedCase();
		const changes = {
			files: [
				{ path: "seen-in-the-summary.ts", status: "added" as const, additions: 1, deletions: 0 },
			],
			truncated: false,
		};
		await machine.answerTurnChanges(["c".repeat(40)], [changes]);
		fakeModel(() => anthropicStream("Done."));
		const socket = await connect(stub);
		let sent = "";
		socket.addEventListener("message", ({ data }) => {
			sent += String(data);
		});
		await ask(socket, "Run the case");
		await vi.waitFor(() => expect(sent).toContain("seen-in-the-summary.ts"));
		expect(sent).toContain(CHANGES_PART);
	});

	it("stops, without a failed case, when the commit is gone", async () => {
		const { registry, caseId, stub } = await startedCase();
		const requests = fakeModel(() => anthropicStream("Never asked."));
		goneHeads.add(COMMIT);
		const socket = await connect(stub);
		await ask(socket, "Run the case");
		await vi.waitFor(async () =>
			expect((await registry.listCaseRuns(caseId))[0]).toMatchObject({ status: "stopped" }),
		);
		const [run] = await registry.listCaseRuns(caseId);
		expect(await registry.getRun(run?.runId ?? "")).toMatchObject({
			error: "The case's commit is no longer on GitHub, so the case did not run.",
		});
		expect(requests).toEqual([]);
	});
});
