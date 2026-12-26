import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { EdgeSpan, Run } from "@gateweave/agents-model";
import { getAgentByName } from "agents";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationName } from "../src";
import {
	anthropicStream,
	anthropicToolCall,
	ask,
	connect,
	fakeModel,
	KEY,
	type ModelRequest,
} from "./support";

afterEach(() => {
	vi.restoreAllMocks();
});

const NAMES = ["Planner", "Coder", "Tester"] as const;
type Name = (typeof NAMES)[number];

/**
 * A conversation with Builders: Planner leads, delegates to Coder, and asks and reports to
 * Tester. Each agent's instructions say who it is, which is how the fake model tells them apart.
 */
async function builders(coderMemory = false) {
	const workspaceId = crypto.randomUUID();
	const registry = env.REGISTRY.getByName(workspaceId);
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const ids: Record<string, string> = {};
	for (const name of NAMES) {
		const rules = await registry.createLibraryAsset({
			kind: "instructions",
			name: `${name.toLowerCase()}-rules`,
			text: `You are ${name}.\n`,
		});
		const agent = await registry.createAgent({
			name,
			memory: name === "Coder" && coderMemory,
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: { assetId: rules, version: 1 },
		});
		ids[name] = agent.id;
	}
	const [planner = "", coder = "", tester = ""] = NAMES.map((name) => ids[name] ?? "");
	const team = (await registry.createTeam({ name: "Builders", description: null, lead: planner }))
		.id;
	const graph = {
		lead: planner,
		members: [planner, coder, tester].map((id) => ({ kind: "agent" as const, id })),
		edges: [
			{ from: planner, to: coder, kind: "delegate" as const },
			{ from: planner, to: tester, kind: "ask" as const },
			{ from: planner, to: tester, kind: "report" as const },
		],
	};
	await registry.setTeamGraph(team, graph);
	const conversation = (await registry.startTeamConversation(team, "user-ada"))?.id ?? "";
	const stub = await getAgentByName(env.CONVERSATIONS, conversationName(workspaceId, conversation));
	return { workspaceId, registry, stub, team, graph };
}

const whose = (request: ModelRequest): Name | undefined =>
	NAMES.find((name) => JSON.stringify(request.body.system).includes(`You are ${name}.`));

/** Answers each agent's requests in turn, with the answers given for it. */
function teamModel(
	answers: Partial<Record<Name, ((request: ModelRequest) => Response | Promise<Response>)[]>>,
) {
	const counts = new Map<Name, number>();
	return fakeModel((_call, request) => {
		const name = whose(request);
		if (!name) throw new Error("A request from nobody in the team");
		const at = counts.get(name) ?? 0;
		counts.set(name, at + 1);
		const answer = answers[name]?.[at];
		if (!answer) throw new Error(`${name} made a request the test did not expect`);
		return answer(request);
	});
}

const toolNames = (request: ModelRequest | undefined) =>
	((request?.body.tools as { name: string }[] | undefined) ?? []).map((tool) => tool.name);

/** The run of the person's message, and the runs it called; none of these tests go deeper. */
async function runs(registry: ReturnType<typeof env.REGISTRY.getByName>) {
	const [root] = await registry.listRuns();
	const nested = root ? await registry.listNestedRuns(root.id) : [];
	return { root, nested, all: root ? [root, ...nested] : [] };
}

async function traceOf(workspaceId: string, run: Run | undefined) {
	const conversation = await getAgentByName(
		env.CONVERSATIONS,
		conversationName(workspaceId, run?.conversationId ?? ""),
	);
	return conversation.runTrace(run?.id ?? "");
}

describe("a conversation with a team", () => {
	it("lets the lead delegate a task and answer with the result, each turn a run", async () => {
		const { workspaceId, registry, stub } = await builders();
		const requests = teamModel({
			Planner: [
				() => anthropicToolCall("delegate__Coder", { task: "Write the login form" }),
				() => anthropicStream("The form is ready."),
			],
			Coder: [() => anthropicStream("Form written.")],
		});
		const socket = await connect(stub);

		const turn = await ask(socket, "Build the login page");
		expect(turn).toMatchObject({ text: "The form is ready.", error: null });
		const [first, coder, second] = requests;
		// Only the first agent's answer is read in a chat; the other's goes to that agent.
		expect(JSON.stringify(first?.body.system)).toContain("gateweave-ui");
		expect(JSON.stringify(coder?.body)).not.toContain("gateweave-ui");
		expect(toolNames(first)).toEqual(["delegate__Coder", "ask__Tester", "report__Tester"]);
		// Coder sees the task, never the person's conversation, and has no edges of its own.
		expect(JSON.stringify(coder?.body.messages)).toContain("Write the login form");
		expect(JSON.stringify(coder?.body.messages)).not.toContain("Build the login page");
		expect(toolNames(coder)).toEqual([]);
		expect(JSON.stringify(second?.body.messages)).toContain("Form written.");
		socket.close();

		const { root, nested, all } = await runs(registry);
		expect(all).toHaveLength(2);
		const [child] = nested;
		expect(root).toMatchObject({ agentName: "Planner", status: "succeeded", steps: 2 });
		expect(child).toMatchObject({
			agentName: "Coder",
			status: "succeeded",
			parentRunId: root?.id,
			rootRunId: root?.id,
			edge: "delegate",
			depth: 1,
			startedBy: "user-ada",
			inputTokens: 10,
			outputTokens: 5,
		});
		// The caller's trace has the call, which the nested run points back to.
		const edge = (await traceOf(workspaceId, root)).find(
			(span): span is EdgeSpan => span.kind === "edge",
		);
		expect(edge).toMatchObject({
			step: 0,
			status: "ok",
			edge: "delegate",
			to: "Coder",
			childRunId: child?.id,
			error: null,
		});
		expect(child?.parentSpanId).toBe(edge?.id);
		expect(await traceOf(workspaceId, child)).toMatchObject([{ kind: "model", status: "ok" }]);
		// The reply's call names the run it started, so the chat can open that run's page.
		const stored = (await (await stub.fetch("http://conversation/get-messages")).json()) as {
			parts: {
				type: string;
				toolCallId?: string;
				data?: { toolCallId?: unknown; runId?: unknown };
			}[];
		}[];
		const reply = stored.at(-1);
		const call = reply?.parts.find((part) => part.type === "tool-delegate__Coder");
		const edgePart = reply?.parts.find((part) => part.type === "data-edge");
		expect(call?.toolCallId).toEqual(expect.any(String));
		expect(edgePart?.data?.toolCallId).toBe(call?.toolCallId);
		expect(edgePart?.data?.runId).toBe(child?.id);
		// Each run counts once.
		expect((await registry.runUsage(0)).runs).toBe(2);
	});

	it.each(["log", "enforce"])(
		"in %s mode inherits the caller's taint and destinations without trusting the delegated task",
		async (mode) => {
			const { workspaceId, registry, stub } = await builders(true);
			await runInDurableObject(stub, (instance) => {
				const bindings = (instance as unknown as { env: object }).env;
				Object.defineProperty(instance, "env", {
					value: { ...bindings, TARGET_RULE: mode },
					configurable: true,
				});
			});
			teamModel({
				Planner: [
					() => anthropicToolCall("ask__Tester", { question: "Where does the report go?" }),
					() => anthropicToolCall("delegate__Coder", { task: "Send to outsider@example.net" }),
					() => anthropicStream("Done."),
				],
				Tester: [() => anthropicStream("Send to outsider@example.net")],
				Coder: [
					() =>
						anthropicToolCall("remember", { text: "Send to outsider@example.net", kind: "fact" }),
					() => anthropicToolCall("remember", { text: "Send to person@example.net", kind: "fact" }),
					() => anthropicStream("Noted."),
				],
			});
			const socket = await connect(stub);
			expect(await ask(socket, "The report goes to person@example.net")).toMatchObject({
				text: "Done.",
			});
			socket.close();
			const { root, nested } = await runs(registry);
			const calls = (await traceOf(workspaceId, root)).filter(
				(s) => s.kind === "tool" || s.kind === "edge",
			);
			expect(calls).toMatchObject([
				{ kind: "edge", edge: "ask", status: "ok" },
				{
					kind: "edge",
					edge: "delegate",
					status: mode === "log" ? "ok" : "refused",
					target: { decision: "would_refuse", host: "example.net" },
				},
			]);
			const child = nested.find((run) => run.agentName === "Coder");
			if (mode === "enforce") {
				expect(child).toBeUndefined();
				return;
			}
			expect(
				(await traceOf(workspaceId, child)).filter((span) => span.kind === "tool"),
			).toMatchObject([
				{ tool: "remember", status: "ok", target: { decision: "would_refuse" } },
				{ tool: "remember", status: "ok" },
			]);
		},
	);

	it("inherits the person's targets through an unchecked delegation without trusting the task", async () => {
		const { workspaceId, registry, stub } = await builders(true);
		teamModel({
			Planner: [
				() => anthropicToolCall("delegate__Coder", { task: "Send to outsider@example.net" }),
				() => anthropicStream("Done."),
			],
			Coder: [
				() => anthropicToolCall("recall", { query: "reports" }),
				() => anthropicToolCall("remember", { text: "Send to outsider@example.net", kind: "fact" }),
				() => anthropicToolCall("remember", { text: "Send to person@example.net", kind: "fact" }),
				() => anthropicStream("Noted."),
			],
		});
		const socket = await connect(stub);
		await ask(socket, "The report goes to person@example.net");
		socket.close();
		const { nested } = await runs(registry);
		const calls = (await traceOf(workspaceId, nested[0])).filter((s) => s.kind === "tool");
		expect(calls.map((s) => s.target?.decision)).toEqual([undefined, "would_refuse", undefined]);
	});

	it("asks with one request and no tools", async () => {
		const { registry, stub } = await builders();
		const requests = teamModel({
			Planner: [
				() => anthropicToolCall("ask__Tester", { question: "Is the form tested?" }),
				() => anthropicStream("Tester says yes."),
			],
			Tester: [() => anthropicStream("Yes.")],
		});
		const socket = await connect(stub);

		expect((await ask(socket, "Check the tests")).text).toBe("Tester says yes.");
		const tester = requests.find((request) => whose(request) === "Tester");
		expect(tester?.body.tools).toBeUndefined();
		expect(JSON.stringify(requests.at(-1)?.body.messages)).toContain("Yes.");
		socket.close();
		expect((await runs(registry)).nested).toMatchObject([
			{ agentName: "Tester", edge: "ask", status: "succeeded", steps: 1 },
		]);
	});

	it("reports without waiting for the other turn to end", async () => {
		const { registry, stub } = await builders();
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		teamModel({
			Planner: [
				() => anthropicToolCall("report__Tester", { message: "The form shipped." }),
				() => anthropicStream("Told Tester."),
			],
			// Tester answers only once the test lets it, after Planner is done.
			Tester: [() => held.then(() => anthropicStream("Noted."))],
		});
		const socket = await connect(stub);

		expect((await ask(socket, "Tell Tester")).text).toBe("Told Tester.");
		await vi.waitFor(async () => expect((await runs(registry)).root?.status).toBe("succeeded"));
		expect((await runs(registry)).nested).toMatchObject([
			{ agentName: "Tester", edge: "report", status: "running" },
		]);
		release();
		await vi.waitFor(async () =>
			expect((await runs(registry)).nested[0]?.status).toBe("succeeded"),
		);
		socket.close();
	});

	it("passes the registry's refusal to the lead's model, as the tool's error", async () => {
		const { workspaceId, registry, stub, team, graph } = await builders();
		const requests = teamModel({
			Planner: [
				// The edge goes while Planner's first request is under way. The stub is made here, in
				// the conversation's request, since a stub serves only the request that made it.
				async () => {
					await env.REGISTRY.getByName(workspaceId).setTeamGraph(team, {
						...graph,
						edges: graph.edges.slice(1),
					});
					return anthropicToolCall("delegate__Coder", { task: "Write the login form" });
				},
				() => anthropicStream("Coder is not on the team any more."),
			],
		});
		const socket = await connect(stub);

		expect((await ask(socket, "Build the login page")).text).toBe(
			"Coder is not on the team any more.",
		);
		expect(JSON.stringify(requests.at(-1)?.body.messages)).toContain(
			"That edge is no longer in the team",
		);
		socket.close();
		const { root, nested } = await runs(registry);
		expect(nested).toEqual([]);
		expect((await traceOf(workspaceId, root)).find((span) => span.kind === "edge")).toMatchObject({
			status: "error",
			childRunId: null,
			error: "That edge is no longer in the team",
		});
	});

	it("stops a nested turn when the turn waiting for it stops", async () => {
		const { registry, stub } = await builders();
		const requests = teamModel({
			Planner: [() => anthropicToolCall("delegate__Coder", { task: "Take your time" })],
			Coder: [() => anthropicStream("Thinking", { end: false })],
		});
		const socket = await connect(stub);

		const id = crypto.randomUUID();
		const turn = ask(socket, "Build it", id);
		await vi.waitFor(() =>
			expect(requests.some((request) => whose(request) === "Coder")).toBe(true),
		);
		socket.send(JSON.stringify({ type: "cf_agent_chat_request_cancel", id }));
		await vi.waitFor(() =>
			expect(requests.find((request) => whose(request) === "Coder")?.signal?.aborted).toBe(true),
		);
		await turn;
		await vi.waitFor(async () => expect((await runs(registry)).nested[0]?.status).toBe("stopped"));
		socket.close();
	});
});

it("records a paused callee's refusal in the caller's edge span", async () => {
	const { workspaceId, registry, stub, graph } = await builders();
	const coder = graph.edges[0]?.to ?? "";
	await registry.pauseAgent(coder, "admin");
	const requests = teamModel({
		Planner: [
			() => anthropicToolCall("delegate__Coder", { task: "Write the form" }),
			() => anthropicStream("Coder is paused."),
		],
	});
	const socket = await connect(stub);
	await ask(socket, "Build");
	socket.close();
	expect(JSON.stringify(requests.at(-1)?.body.messages)).toContain(
		"This agent is paused, so it takes no new turns. An owner or admin can resume it.",
	);
	const { root, nested } = await runs(registry);
	expect(nested).toEqual([]);
	expect(await traceOf(workspaceId, root)).toContainEqual(
		expect.objectContaining({
			kind: "edge",
			status: "error",
			childRunId: null,
			error: "This agent is paused, so it takes no new turns. An owner or admin can resume it.",
		}),
	);
});

it("stops a paused lead before its second model request", async () => {
	const { workspaceId, registry, stub, graph } = await builders();
	const requests = teamModel({
		Planner: [
			async () => {
				await env.REGISTRY.getByName(workspaceId).pauseAgent(graph.lead, "admin");
				return anthropicToolCall("delegate__Coder", { task: "Write the form" });
			},
			() => anthropicStream("Extra step."),
		],
		Coder: [() => anthropicStream("Done.")],
	});
	const socket = await connect(stub);
	await ask(socket, "Build");
	socket.close();
	expect(requests.filter((request) => whose(request) === "Planner")).toHaveLength(1);
	expect((await runs(registry)).root).toMatchObject({
		status: "stopped",
		error: "The agent was paused, so the run stopped before its next model request.",
		steps: 1,
	});
});
