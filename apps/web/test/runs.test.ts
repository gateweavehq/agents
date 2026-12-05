import { EVALUATION_RUNNER_POLICY, EVALUATION_TOOL_POLICY } from "@gateweave/agents-model";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { type RegistryStub, startAgents } from "./agents-worker";
import { ask } from "./chat-socket";
import { FakeGitHub } from "./fake-github";
import { FakeModels } from "./fake-models";
import { callServerFn, decodeServerFn, serverFnRequest } from "./server-fn";

const origin = "https://agents.test";
const KEY = "sk-ant-api03-correct-horse-battery";

const models = new FakeModels({ [KEY]: { provider: "anthropic", models: ["claude-sonnet-5-5"] } });

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin, {
		models,
		github: new FakeGitHub(),
		withSandbox: true,
		isolates: 2,
		isolateSettings: [{}, { AGENTS_DEMO: "1" }],
	});
});

afterAll(async () => {
	await agents?.dispose();
});

/** A workspace with an agent, Reviewer, and a key for its provider. */
async function workspace(slug: string, sandbox = false) {
	const owner = await signUp(agents, origin, `ada-${slug}`);
	const workspaceId = await createWorkspace(agents, origin, owner.headers, slug);
	const registry = await agents.registry(workspaceId);
	const [repositoryId = null] = sandbox
		? await registry.syncRepositories([
				{
					provider: "github",
					externalId: "7",
					installationId: "99",
					owner: "test-only",
					name: "private-checkout",
					defaultBranch: "main",
					private: true,
				},
			])
		: [];
	const instructions = sandbox
		? {
				assetId: await registry.createLibraryAsset({
					kind: "instructions",
					name: "Review rules",
					text: "Private instruction text",
				}),
				version: 1,
			}
		: null;
	const agent = await registry.createAgent({
		name: "Reviewer",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions,
		sandbox,
		repositoryId,
	});
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	return { owner, workspaceId, registry, agentId: agent.id };
}

async function page(path: string, cookie: string) {
	const response = await agents.fetch(`${origin}${path}`, { headers: { cookie } });
	expect(response.status).toBe(200);
	// React separates adjacent text nodes with comments.
	return (await response.text()).replaceAll("<!-- -->", "");
}

/** The run once the runtime has reported how it ended, which can come just after the reply. */
async function settled(registry: RegistryStub, runId: string) {
	for (let attempt = 0; attempt < 50; attempt++) {
		const run = await registry.getRun(runId);
		if (run && run.status !== "running") return run;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("The run did not end");
}

it("records each answer as a run, with its trace and estimated cost", async () => {
	const { owner, registry, agentId } = await workspace("runs-forge");
	const conversation = await registry.startConversation(agentId, owner.userId);
	if (!conversation) throw new Error("The conversation did not start");
	const cookie = owner.headers.cookie;
	const { socket } = await agents.connect(`${origin}/api/chat/runs-forge/${conversation.id}`, {
		cookie,
		origin,
	});
	if (!socket) throw new Error("No WebSocket");
	await ask(socket, "Review my change, please");
	socket.close();

	const [listed] = await registry.listRuns();
	if (!listed) throw new Error("No run was recorded");
	// The fake model reads 10 tokens and writes 5: $2 and $10 a million on Sonnet 5.5.
	expect(await settled(registry, listed.id)).toMatchObject({
		status: "succeeded",
		conversationId: conversation.id,
		startedBy: owner.userId,
		steps: 1,
		inputTokens: 10,
		outputTokens: 5,
		cost: 70,
	});

	const list = await page("/runs-forge/runs", cookie);
	expect(list).toContain("Reviewer");
	expect(list).toContain("Succeeded");
	expect(list).toContain("$0.00007");

	const run = await page(`/runs-forge/runs/${listed.id}`, cookie);
	expect(run).toContain("Model request 1");
	expect(run).toContain("Answered");
	expect(run).toContain("Open the conversation");
	expect(run).not.toContain("Save as evaluation draft");
	// A trace is timing and usage: the conversation's words and the key stay out of it.
	expect(run).not.toContain("Review my change");
	expect(run).not.toContain("correct-horse");

	const overview = await page("/runs-forge", cookie);
	expect(overview).toContain("Last 30 days");
	expect(overview).toContain("$0.00007");

	// Deleting the conversation takes its trace along, and the run stays counted.
	expect(await registry.removeConversation(conversation.id, owner.userId)).toEqual([
		conversation.id,
	]);
	const after = await page(`/runs-forge/runs/${listed.id}`, cookie);
	expect(after).toContain("was deleted, and its trace with it");
	expect(after).not.toContain("Open the conversation");
	expect((await registry.runUsage(0)).cost).toBe(70);
});

it("shows an unrounded average only for successes whose cost was reported", async () => {
	async function quickRun(
		registry: RegistryStub,
		agentId: string,
		startedBy: string,
		cost: number | null,
	) {
		const conversation = await registry.startConversation(agentId, startedBy);
		const turn = await registry.beginTurn(conversation?.id ?? "", "Hello");
		if ("status" in turn) throw new Error(turn.message);
		await registry.finishRun(turn.runId, {
			status: "succeeded",
			error: null,
			steps: 1,
			inputTokens: 1,
			outputTokens: 1,
			cachedInputTokens: 0,
			cost,
			endedAt: Date.now(),
		});
		return turn.runId;
	}

	const fractional = await workspace("runs-average");
	await quickRun(fractional.registry, fractional.agentId, fractional.owner.userId, 1);
	await quickRun(fractional.registry, fractional.agentId, fractional.owner.userId, 2);
	const averaged = await page("/runs-average", fractional.owner.headers.cookie);
	expect(averaged).toContain("Cost / priced success");
	expect(averaged).toContain("$0.0000015");
	expect(averaged).not.toContain("$0.000002</dd>");

	const fallbackOnly = await workspace("runs-unpriced");
	await quickRun(fallbackOnly.registry, fallbackOnly.agentId, fallbackOnly.owner.userId, null);
	const unpriced = await page("/runs-unpriced", fallbackOnly.owner.headers.cookie);
	expect(unpriced).toContain("Cost / priced success");
	expect(unpriced).toContain("—");
	expect((await fallbackOnly.registry.runUsage(0)).pricedSuccesses).toBe(0);
});

it("shows members their own runs, admins everyone's, and outsiders nothing", async () => {
	const { owner, workspaceId, registry, agentId } = await workspace("runs-guild");
	const grace = await signUp(agents, origin, "grace-runs");
	await agents.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
		)
		.bind(crypto.randomUUID(), workspaceId, grace.userId, Date.now())
		.run();

	/** A turn in a new conversation, which failed before it reached the model. */
	async function failedRun(startedBy: string) {
		const conversation = await registry.startConversation(agentId, startedBy);
		const turn = await registry.beginTurn(conversation?.id ?? "", "Hello");
		if ("status" in turn) throw new Error(turn.message);
		await registry.finishRun(turn.runId, {
			status: "failed",
			error: "Reviewer could not finish its answer.",
			steps: 0,
			inputTokens: 0,
			outputTokens: 0,
			cachedInputTokens: 0,
			cost: 0,
			endedAt: Date.now(),
		});
		return turn.runId;
	}
	const adas = await failedRun(owner.userId);
	const graces = await failedRun(grace.userId);

	// A member sees the runs they started, and nobody else's.
	const theirs = await page("/runs-guild/runs", grace.headers.cookie);
	expect(theirs).toContain(graces);
	expect(theirs).not.toContain(adas);
	expect(await page(`/runs-guild/runs/${adas}`, grace.headers.cookie)).toContain("Run not found");

	// The owner sees everyone's, with who started each, but not a way into others' conversations.
	const all = await page("/runs-guild/runs", owner.headers.cookie);
	expect(all).toContain(adas);
	expect(all).toContain(graces);
	expect(all).toContain("grace-runs");
	const hers = await page(`/runs-guild/runs/${graces}`, owner.headers.cookie);
	expect(hers).toContain("Reviewer could not finish its answer.");
	expect(hers).toContain("The run ended before it called the model.");
	expect(hers).not.toContain("Open the conversation");

	// Anyone else gets the answer a missing workspace gets.
	const eve = await signUp(agents, origin, "eve-runs");
	const outsider = await agents.fetch(`${origin}/runs-guild/runs`, {
		headers: { cookie: eve.headers.cookie },
	});
	expect(outsider.status).toBe(404);
	const body = await outsider.text();
	expect(body).not.toContain(adas);
	expect(body).not.toContain("Reviewer");
	const detail = await agents.fetch(`${origin}/runs-guild/runs/${graces}`, {
		headers: { cookie: eve.headers.cookie },
	});
	expect(detail.status).toBe(404);
});

it("allows only current owners and admins to manage evaluation drafts from run detail", async () => {
	const slug = "runs-evaluation";
	const { owner, workspaceId, registry, agentId } = await workspace(slug, true);
	const addMember = async (role: "admin" | "member") => {
		const person = await signUp(agents, origin, `${role}-evaluation`);
		await agents.db
			.prepare(
				"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
			)
			.bind(crypto.randomUUID(), workspaceId, person.userId, role, Date.now())
			.run();
		return person;
	};
	const admin = await addMember("admin");
	const member = await addMember("member");
	const outsider = await signUp(agents, origin, "outsider-evaluation");
	await createWorkspace(agents, origin, outsider.headers, "runs-elsewhere");
	const conversation = await registry.startConversation(agentId, member.userId);
	const turn = await registry.beginTurn(conversation?.id ?? "", "A private task for the reviewer");
	if ("status" in turn) throw new Error(turn.message);
	const { runId } = turn;
	const commit = "7".repeat(40);
	// Only the runtime-side RPC can supply a receipt. The runtime fixture covers its source.
	await registry.recordRunStartingRevision(
		runId,
		{ repositoryId: "7", commit },
		{ toolPolicy: EVALUATION_TOOL_POLICY, runnerPolicy: EVALUATION_RUNNER_POLICY },
	);
	await registry.finishRun(runId, {
		status: "failed",
		error: null,
		steps: 0,
		inputTokens: 0,
		outputTokens: 0,
		cachedInputTokens: 0,
		cost: null,
		endedAt: Date.now(),
	});

	const action = "setRunEvaluationDraft";
	const path = `/${slug}/runs/${runId}`;
	const data = { slug, runId };
	const call = (
		person: typeof owner,
		name: string,
		input: Record<string, unknown>,
		method?: "GET" | "POST",
	) =>
		callServerFn(agents, origin, name, {
			data: input,
			cookie: person.headers.cookie,
			client: person.headers["cf-connecting-ip"],
			method,
		});
	const set = (person: typeof owner, saved: boolean) => call(person, action, { ...data, saved });

	const before = await page(path, owner.headers.cookie);
	const outbound = [...agents.outbound];
	expect(before).not.toContain("evaluationSetup");
	expect(before).toContain("Save as evaluation draft");
	expect(before).toContain("awaits a pinned input and a verifier");
	expect(before).not.toContain("Remove evaluation draft");
	expect((await set(member, true)).text).toContain("Only owners and admins");
	const anonymous = { ...owner, headers: { ...owner.headers, cookie: "" } };
	expect((await set(anonymous, true)).text).toContain("Workspace not found");
	expect((await set(outsider, true)).text).toContain("Workspace not found");
	expect(
		(await call(outsider, action, { ...data, slug: "runs-elsewhere", saved: true })).failed,
	).toBe(true);
	expect(
		(
			await call(member, action, {
				...data,
				saved: true,
				role: "owner",
				workspaceId,
				status: "failed",
			})
		).failed,
	).toBe(true);
	expect((await call(owner, action, { ...data, saved: true }, "GET")).response.status).toBe(405);
	expect(await registry.getEvaluationDraft(runId)).toBeNull();

	const saved = await set(admin, true);
	expect(saved.failed, saved.text).toBe(false);
	const draft = await registry.getEvaluationDraft(runId);
	expect(draft).toEqual({ runId, createdAt: expect.any(Number) });
	expect(decodeServerFn(JSON.parse(saved.text))).toEqual({ result: draft });
	expect(saved.text).not.toContain("A private task");

	const after = await page(path, owner.headers.cookie);
	expect(after).toContain("Evaluation draft saved");
	expect(after).toContain("Fixture and verifier pending");
	expect(after).toContain("Starting commit");
	expect(after).toContain(commit);
	expect(after).toContain("gateweave-coding-runner-v1");
	expect(after).not.toContain("Private instruction text");
	expect(after).not.toContain("private-checkout");
	expect(after).not.toContain("correct-horse");
	expect(after).toContain("Remove evaluation draft");
	for (const person of [owner, admin]) {
		const detail = await call(person, "getRun", data, "GET");
		expect(decodeServerFn(JSON.parse(detail.text))).toMatchObject({
			result: {
				evaluationSetup: {
					status: "pinnable",
					manifest: { digest: expect.stringMatching(/^[0-9a-f]{64}$/) },
				},
			},
		});
	}
	expect(await page(`/${slug}/runs`, owner.headers.cookie)).not.toContain("evaluationSetup");
	expect(after).not.toContain("Save as evaluation draft");
	const memberPage = await page(path, member.headers.cookie);
	expect(memberPage).not.toContain("evaluation draft");
	expect(memberPage).not.toContain("evaluationDraft");
	for (const person of [member, outsider, anonymous]) {
		const detail = await call(person, "getRun", data, "GET");
		expect(detail.text).not.toContain("evaluationDraft");
		expect(detail.text).not.toContain("evaluationSetup");
		expect(detail.text).not.toContain(commit);
	}
	expect((await set(member, false)).text).toContain("Only owners and admins");
	expect((await set(outsider, false)).text).toContain("Workspace not found");

	const demo = await agents.fetchIn(1, `${origin}${path}`, {
		headers: { cookie: owner.headers.cookie },
	});
	expect(demo.status).toBe(200);
	const demoPage = await demo.text();
	expect(demoPage).toContain("Reviewer");
	expect(demoPage).not.toContain("evaluationDraft");
	expect(demoPage).not.toContain("evaluationSetup");
	expect(demoPage).not.toContain(commit);
	expect(demoPage).not.toContain("Remove evaluation draft");
	for (const saved of [false, true]) {
		const response = await agents.fetchIn(
			1,
			serverFnRequest(origin, action, {
				data: { ...data, saved },
				headers: { ...owner.headers, origin: "https://agents-2.test" },
			}),
		);
		expect(await response.text()).toContain("This is off in the demo.");
	}

	await agents.db
		.prepare("UPDATE member SET role = 'member' WHERE organization_id = ? AND user_id = ?")
		.bind(workspaceId, admin.userId)
		.run();
	expect((await set(admin, false)).text).toContain("Only owners and admins");
	expect(await registry.getEvaluationDraft(runId)).toEqual(draft);
	expect((await set(owner, false)).failed).toBe(false);
	expect(await registry.getEvaluationDraft(runId)).toBeNull();
	expect(await page(path, owner.headers.cookie)).toContain("Save as evaluation draft");
	expect((await set(owner, true)).failed).toBe(false);
	expect((await registry.listRuns()).map((run) => run.id)).toEqual([runId]);
	expect(agents.outbound).toEqual(outbound);
});
