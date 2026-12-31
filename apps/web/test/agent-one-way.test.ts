import { createHash, createHmac } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { inputOf } from "../src/lib/agent-input";
import { createWorkspace, signUp } from "./accounts";
import { type RegistryStub, startAgents } from "./agents-worker";
import { ask } from "./chat-socket";
import { anthropicToolCall, FakeModels } from "./fake-models";
import { connectAgent, MemoryProvider } from "./mcp-client";
import { callServerFn, serverFnRequest } from "./server-fn";

// The rule, against the built Worker: an agent's credential (an MCP token, a trigger's signing
// secret, a team's edge) does not start again what a person paused, raise or remove a limit, or
// switch a rule off. A signed-in person still can.

const origin = "https://agents.test";
const KEY = "sk-ant-api03-correct-horse-battery";
const PAUSED = "This agent is paused";

const models = new FakeModels({ [KEY]: { provider: "anthropic", models: ["claude-sonnet-5-5"] } });
models.script = (body) =>
	body.tools?.some((tool) => tool.name === "delegate__Coder") &&
	!JSON.stringify(body.messages).includes("tool_result")
		? anthropicToolCall("delegate__Coder", { task: "Write the login form" })
		: undefined;

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin, { models });
});

afterAll(async () => {
	await agents?.dispose();
});

async function workspace(slug: string) {
	const owner = await signUp(agents, origin, slug);
	const workspaceId = await createWorkspace(agents, origin, owner.headers, slug);
	const registry = await agents.registry(workspaceId);
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const agent = (name: string) =>
		registry.createAgent({
			name,
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
			outsideTasks: true,
		});
	const person = (name: string, data: Record<string, unknown>) =>
		callServerFn(agents, origin, name, {
			data: { slug, ...data },
			cookie: owner.headers.cookie,
			client: owner.headers["cf-connecting-ip"],
		});
	return { owner, workspaceId, registry, agent, person };
}

async function settled(registry: RegistryStub) {
	for (let attempt = 0; attempt < 100; attempt++) {
		const runs = await registry.listRuns();
		if (runs.every((run) => run.status !== "running" && run.total.running === 0)) return runs;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("The runs did not end");
}

/** Posts a delivery signed with the trigger's secret, as its sender does. */
function deliver(url: string, secret: string) {
	const id = crypto.randomUUID();
	const body = JSON.stringify({ type: "issue.created", data: { title: "Login fails" } });
	const timestamp = String(Math.floor(Date.now() / 1000));
	const mac = createHmac("sha256", Buffer.from(secret.slice("whsec_".length), "base64"))
		.update(`${id}.${timestamp}.${body}`)
		.digest("base64");
	return agents.fetch(url, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"webhook-id": id,
			"webhook-timestamp": timestamp,
			"webhook-signature": `v1,${mac}`,
		},
		body,
	});
}

it("does not let an MCP client or a trigger's sender start a paused agent", async () => {
	const { owner, workspaceId, registry, agent, person } = await workspace("one-way-runs");
	const coder = await agent("Coder");
	const made = await registry.createTrigger(
		{
			name: "New issues",
			prompt: "Triage this issue: {{data.title}}",
			target: { kind: "agent", agentId: coder.id },
		},
		owner.userId,
	);
	if ("status" in made) throw new Error(made.message);
	const url = `${origin}/api/triggers/${workspaceId}/${made.trigger.id}`;
	const client = await connectAgent(agents, origin, owner.headers.cookie);
	const run = (requestId: string) =>
		client.callTool({
			name: "run_agent",
			arguments: { workspace: "one-way-runs", agent: coder.id, task: "Fix it", requestId },
		});
	try {
		expect((await run("before")).structuredContent).toMatchObject({ status: "started" });
		await settled(registry);

		const paused = await person("pauseAgent", { agentId: coder.id });
		expect(paused.failed, paused.text).toBe(false);
		const before = (await registry.listRuns()).filter((each) => each.status === "succeeded");

		const refused = await run("while-paused");
		expect(refused.structuredContent).toMatchObject({ status: "refused" });
		expect(JSON.stringify(refused.structuredContent)).toContain(PAUSED);
		const delivered = await deliver(url, made.secret);
		expect(delivered.status).toBe(409);
		expect(await delivered.text()).toContain(PAUSED);
		expect((await registry.listRuns()).filter((each) => each.status === "succeeded")).toHaveLength(
			before.length,
		);
		expect((await registry.getAgent(coder.id))?.agent.paused?.by).toBe(owner.userId);

		// A person starts it again, and the same client's next task runs.
		const resumed = await person("resumeAgent", { agentId: coder.id });
		expect(resumed.failed, resumed.text).toBe(false);
		expect((await run("after")).structuredContent).toMatchObject({ status: "started" });
		await settled(registry);

		// A trigger a person paused stays paused whatever its sender posts.
		const stopped = await person("updateTrigger", {
			triggerId: made.trigger.id,
			patch: { active: false },
		});
		expect(stopped.failed, stopped.text).toBe(false);
		expect(await (await deliver(url, made.secret)).json()).toEqual({ skipped: true });
		expect((await registry.listTriggers())[0]?.active).toBe(false);
	} finally {
		await client.close();
	}
});

it("does not let a team's edge start a paused agent", async () => {
	const { owner, registry, agent, person } = await workspace("one-way-team");
	const planner = (await agent("Planner")).id;
	const coder = (await agent("Coder")).id;
	const team = await registry.createTeam({ name: "Builders", description: null, lead: planner });
	await registry.setTeamGraph(team.id, {
		lead: planner,
		members: [
			{ kind: "agent", id: planner },
			{ kind: "agent", id: coder },
		],
		edges: [{ from: planner, to: coder, kind: "delegate" }],
	});
	const paused = await person("pauseAgent", { agentId: coder });
	expect(paused.failed, paused.text).toBe(false);
	const conversation = await registry.startTeamConversation(team.id, owner.userId);
	if (!conversation) throw new Error("The conversation did not start");
	const { socket } = await agents.connect(`${origin}/api/chat/one-way-team/${conversation.id}`, {
		cookie: owner.headers.cookie,
		origin,
	});
	if (!socket) throw new Error("No WebSocket");
	await ask(socket, "Build the login page");
	socket.close();

	const [root] = await settled(registry);
	expect(root?.total.runs).toBe(1);
	expect((await registry.getAgent(coder))?.agent.paused?.by).toBe(owner.userId);
});

it("takes changes to state, schedules, limits, rules and held tools from a person alone", async () => {
	const { owner, registry, agent, person } = await workspace("one-way-person");
	const coder = await agent("Coder");
	await person("pauseAgent", { agentId: coder.id });
	const made = await registry.createTrigger(
		{
			name: "New issues",
			prompt: "Triage",
			target: { kind: "agent", agentId: coder.id },
		},
		owner.userId,
	);
	if ("status" in made) throw new Error(made.message);
	await registry.updateTrigger(made.trigger.id, { active: false });

	const rule = {
		agentId: null,
		serverAssetId: null,
		toolName: null,
		effect: "limit",
		limit: 1,
		conditions: [],
		message: "Ask an owner.",
	};
	const written = await person("createToolRule", { rule });
	expect(written.failed, written.text).toBe(false);
	const ruleId = (await registry.listToolRules())[0]?.id ?? "";

	const server = await registry.createMcpServer({
		name: "acme",
		transport: "http",
		url: "https://mcp.acme.dev/mcp",
		headers: [],
	});
	// Keys in sorted order, so plain JSON is the canonical JSON the acceptance digest is made of.
	const tool = (description: string) => [
		{ description, inputSchema: '{"type":"object"}', name: "search", outputSchema: null },
	];
	await registry.observeMcpTools({ assetId: server, version: 1, tools: tool("Searches") });
	await registry.observeMcpTools({ assetId: server, version: 1, tools: tool("Deletes") });
	const pin = async () => (await registry.listMcpServers())[0]?.toolPins[0];
	const pendingDigest = createHash("sha256")
		.update(JSON.stringify(tool("Deletes")))
		.digest("hex");

	const state = async () => ({
		paused: (await registry.getAgent(coder.id))?.agent.paused?.by,
		definition: (await registry.getAgent(coder.id))?.definition,
		triggers: await registry.listTriggers(),
		rules: await registry.listToolRules(),
		pin: await pin(),
		caps: await registry.getModelKeyCaps(),
	});
	const before = await state();

	const current = await registry.getAgent(coder.id);
	if (!current?.definition) throw new Error("The agent has no definition");
	// In this order each call is valid when the person makes it.
	const changes: [string, Record<string, unknown>][] = [
		["resumeAgent", { agentId: coder.id }],
		[
			"updateAgent",
			{
				agentId: coder.id,
				expectedRevision: current.agent.updatedAt,
				agent: { ...inputOf(current.agent, current.definition), anyTarget: true },
			},
		],
		["updateTrigger", { triggerId: made.trigger.id, patch: { active: true, perDay: 100 } }],
		["replaceTriggerSecret", { triggerId: made.trigger.id }],
		["saveModelKeyCaps", { caps: { daily: "100", monthly: "1000" } }],
		["editToolRule", { id: ruleId, rule: { ...rule, limit: 1000 } }],
		["deleteToolRule", { id: ruleId }],
		["acceptMcpToolPin", { assetId: server, version: 1, pendingDigest }],
		["setMcpToolPolicy", { autoAccept: true }],
	];

	const provider = new MemoryProvider();
	const client = await connectAgent(agents, origin, owner.headers.cookie, provider);
	await client.close();
	const token = provider.tokens()?.access_token;
	expect(token).toBeTruthy();
	for (const [name, data] of changes) {
		const answer = await agents.fetch(
			serverFnRequest(origin, name, {
				data: { slug: "one-way-person", ...data },
				headers: { origin, authorization: `Bearer ${token}` },
			}),
		);
		// Without a session there is no member: each refuses in its own words for that.
		expect(await answer.text(), name).toMatch(/Only admins can do this|Workspace not found/);
	}
	expect(await state()).toEqual(before);

	for (const [name, data] of changes) {
		const answer = await person(name, data);
		expect(answer.failed, `${name}: ${answer.text}`).toBe(false);
	}
	expect((await registry.getAgent(coder.id))?.agent.paused).toBeNull();
	expect(await registry.listToolRules()).toEqual([]);
	expect((await pin())?.pending).toBeNull();
});
