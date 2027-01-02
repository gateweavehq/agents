import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { FLOW_LIMITS, type FlowDefinitionInput } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());
type Stub = ReturnType<typeof registry>;

const ADA = "user-ada";

const definition = (prompt = "Draft a note about {{input.title}}"): FlowDefinitionInput => ({
	format: 1,
	name: "Release note",
	trigger: { kind: "manual" },
	steps: [
		{ id: "draft", kind: "agent", agentId: "agent-1", prompt },
		{ id: "check", kind: "approval", message: "Send {{steps.draft.text}}?" },
	],
});

async function made(stub: Stub) {
	const flow = await stub.saveFlow({ definition: definition() }, ADA);
	if ("status" in flow) throw new Error(flow.message);
	return flow;
}

async function switchedOn(stub: Stub) {
	const flow = await made(stub);
	await stub.setFlowEnabled(flow.id, true);
	return flow;
}

async function started(stub: Stub, flowId: string, key?: string) {
	const run = await stub.startFlowRun(flowId, { startedBy: ADA, input: { title: "1.0" }, key });
	if ("status" in run) throw new Error(run.message);
	return run;
}

describe("flows", () => {
	it("are listed with their latest run, and say what starts them without the secret", async () => {
		const stub = registry();
		const flow = await switchedOn(stub);
		expect(await stub.listFlowEntries()).toMatchObject([{ id: flow.id, lastRun: null }]);
		expect(await stub.flowStarts(flow.id)).toEqual({ nextRunAt: null, hasSecret: false });
		await started(stub, flow.id);
		const last = await started(stub, flow.id);
		await stub.endFlowRun(last.id, "failed");
		expect(await stub.listFlowEntries()).toMatchObject([
			{ lastRun: { id: last.id, state: "failed" } },
		]);
		expect(await stub.flowStarts(crypto.randomUUID())).toBeNull();
		const hooked = await stub.saveFlow(
			{ definition: { ...definition(), trigger: { kind: "webhook" } } },
			ADA,
		);
		if ("status" in hooked) throw new Error(hooked.message);
		await stub.setFlowWebhook(hooked.id);
		expect(await stub.flowStarts(hooked.id)).toEqual({ nextRunAt: null, hasSecret: true });
	});

	it("say that a run waits while it is in a wait, and runs again after it", async () => {
		const stub = registry();
		const steps: FlowDefinitionInput["steps"] = [
			{ id: "pause", kind: "wait", seconds: 60 },
			...definition("Draft").steps,
		];
		const flow = await stub.saveFlow({ definition: { ...definition(), steps } }, ADA);
		if ("status" in flow) throw new Error(flow.message);
		await stub.setFlowEnabled(flow.id, true);
		const run = await started(stub, flow.id);
		await stub.beginFlowStep(run.id, "pause");
		const waits = await stub.getFlowRun(run.id);
		expect([waits?.state, waits?.steps[0]?.state]).toEqual(["waiting", "waiting"]);
		await stub.endFlowStep(run.id, "pause", { state: "succeeded", result: "{}" });
		await stub.beginFlowStep(run.id, "draft");
		const goes = await stub.getFlowRun(run.id);
		expect([goes?.state, goes?.steps[0]?.state]).toEqual(["running", "succeeded"]);
	});

	it("are off when new, and start nothing while off", async () => {
		const stub = registry();
		const flow = await made(stub);
		expect(flow).toMatchObject({ enabled: false, version: 1, name: "Release note" });
		expect(await stub.startFlowRun(flow.id, { startedBy: ADA })).toMatchObject({
			status: "refused",
		});
		expect(await stub.listFlowRuns(flow.id)).toEqual([]);
	});

	it("make a workspace one in use, so no export is imported into it", async () => {
		const stub = registry();
		expect(await stub.emptyForImport()).toBe(true);
		await made(stub);
		expect(await stub.emptyForImport()).toBe(false);
	});

	it("record a run with its steps pending, and keep the version it began with", async () => {
		const stub = registry();
		const flow = await switchedOn(stub);
		const run = await started(stub, flow.id);
		expect(run).toMatchObject({ state: "queued", version: 1, input: '{"title":"1.0"}' });
		expect(run.steps.map(({ stepId, state }) => [stepId, state])).toEqual([
			["draft", "pending"],
			["check", "pending"],
		]);

		const next = await stub.saveFlow(
			{ id: flow.id, baseVersion: 1, definition: definition("Another prompt") },
			ADA,
		);
		expect(next).toMatchObject({ version: 2, enabled: true });
		const kept = await stub.getFlowRun(run.id);
		expect(kept?.version).toBe(1);
		expect(kept?.definition.steps[0]).toMatchObject({
			prompt: "Draft a note about {{input.title}}",
		});
		expect((await started(stub, flow.id)).version).toBe(2);
	});

	it("never change a saved version", async () => {
		const stub = registry();
		await made(stub);
		await expect(
			runInDurableObject(stub, (_, state) => {
				state.storage.sql.exec("UPDATE flow_versions SET definition = '{}'");
			}),
		).rejects.toThrow("never changes");
	});

	it("make no version for an unchanged save, and refuse one made on an older version", async () => {
		const stub = registry();
		const flow = await made(stub);
		const same = await stub.saveFlow(
			{ id: flow.id, baseVersion: 1, definition: definition() },
			ADA,
		);
		expect(same).toMatchObject({ version: 1 });
		await stub.saveFlow({ id: flow.id, baseVersion: 1, definition: definition("Two") }, ADA);
		expect(
			await stub.saveFlow({ id: flow.id, baseVersion: 1, definition: definition("Three") }, ADA),
		).toMatchObject({ status: "refused" });
		expect(await stub.getFlow(flow.id)).toMatchObject({ version: 2 });
	});

	it("start one run for one key", async () => {
		const stub = registry();
		const flow = await switchedOn(stub);
		const first = await started(stub, flow.id, "delivery-1");
		expect((await started(stub, flow.id, "delivery-1")).id).toBe(first.id);
		expect(await stub.listFlowRuns(flow.id)).toHaveLength(1);
	});

	it("refuse an input over the limit, and a flow over the workspace's number", async () => {
		const stub = registry();
		const flow = await switchedOn(stub);
		expect(
			await stub.startFlowRun(flow.id, { startedBy: ADA, input: "x".repeat(FLOW_LIMITS.input) }),
		).toMatchObject({ status: "refused" });
		for (let n = 1; n < FLOW_LIMITS.perWorkspace; n++) await made(stub);
		expect(await stub.saveFlow({ definition: definition() }, ADA)).toMatchObject({
			status: "refused",
		});
	});

	it("are closed when the server's switch is not on", async () => {
		const stub = registry();
		const flow = await switchedOn(stub);
		const run = await started(stub, flow.id);
		await runInDurableObject(stub, async (instance) => {
			const on = Reflect.get(instance, "env") as object;
			Reflect.set(instance, "env", { ...on, FLOWS: undefined });
			try {
				expect(instance.listFlows()).toEqual([]);
				expect(instance.getFlow(flow.id)).toBeNull();
				expect(instance.getFlowRun(run.id)).toBeNull();
				expect(instance.listFlowRuns(flow.id)).toEqual([]);
				expect(await instance.setFlowEnabled(flow.id, false)).toBeNull();
				expect(await instance.saveFlow({ definition: definition() }, ADA)).toMatchObject({
					status: "refused",
				});
				expect(await instance.startFlowRun(flow.id, { startedBy: ADA })).toMatchObject({
					status: "refused",
				});
			} finally {
				Reflect.set(instance, "env", on);
			}
		});
		expect(await stub.listFlows()).toHaveLength(1);
		expect(await stub.listFlowRuns(flow.id)).toHaveLength(1);
	});
});

describe("a run's approval and limits", () => {
	async function asking() {
		const stub = registry();
		const flow = await switchedOn(stub);
		const run = await started(stub, flow.id);
		expect(await stub.beginFlowStep(run.id, "check")).toBe(true);
		const asked = await stub.requestFlowApproval(run.id, "check", "send A");
		if (!asked) throw new Error("Nothing was asked");
		return { stub, run, asked };
	}
	const yes = (digest: string, role: "admin" | "member" = "admin") => ({
		digest,
		approve: true,
		by: ADA,
		role,
	});

	it("is answered once, by a role that may, about what was shown", async () => {
		const { stub, run, asked } = await asking();
		const refused = { status: "refused" };
		expect(
			await stub.decideFlowApproval(run.id, "check", yes(asked.digest, "member")),
		).toMatchObject(refused);
		const changed = await stub.requestFlowApproval(run.id, "check", "send B");
		expect(await stub.decideFlowApproval(run.id, "check", yes(asked.digest))).toMatchObject(
			refused,
		);
		expect(
			await stub.decideFlowApproval(run.id, "check", yes(changed?.digest ?? "")),
		).toMatchObject({ state: "approved" });
		expect(
			await stub.decideFlowApproval(run.id, "check", yes(changed?.digest ?? "")),
		).toMatchObject(refused);
		expect(await stub.closeFlowApproval(run.id, "check")).toMatchObject({ state: "approved" });
	});

	it("takes no late answer, and none from another workspace", async () => {
		const { stub, run, asked } = await asking();
		expect(await registry().decideFlowApproval(run.id, "check", yes(asked.digest))).toMatchObject({
			status: "refused",
		});
		await runInDurableObject(stub, (_, state) => {
			state.storage.sql.exec("UPDATE flow_approvals SET expires_at = 1");
		});
		expect(await stub.decideFlowApproval(run.id, "check", yes(asked.digest))).toMatchObject({
			status: "refused",
		});
		expect(await stub.closeFlowApproval(run.id, "check")).toMatchObject({ state: "expired" });
	});

	it("allows five runs that have not ended", async () => {
		const stub = registry();
		const flow = await switchedOn(stub);
		const runs = [];
		for (let n = 0; n < FLOW_LIMITS.running; n++) runs.push(await started(stub, flow.id));
		expect(await stub.startFlowRun(flow.id, { startedBy: ADA })).toMatchObject({
			status: "refused",
		});
		await stub.endFlowRun(runs[0]?.id ?? "", "failed");
		await started(stub, flow.id);
		const ended = await stub.getFlowRun(runs[0]?.id ?? "");
		expect(ended?.steps.map(({ state }) => state)).toEqual(["skipped", "skipped"]);
		expect(await stub.beginFlowStep(runs[0]?.id ?? "", "draft")).toBe(false);
	});

	it("sends a secret to one origin only", async () => {
		const stub = registry();
		const envSetId = await stub.createEnvSet({ name: "Keys", variables: {}, secrets: ["KEY"] });
		await stub.setEnvSecret({ assetId: envSetId, name: "KEY", value: "v" }, "Ada");
		const ref = { envSetId, name: "KEY" };
		expect(await stub.flowSecret(ref, "https://a.example.com")).toEqual({ value: "v" });
		expect(await stub.flowSecret(ref, "https://b.example.com")).toMatchObject({
			status: "refused",
		});
	});
});

describe("the run of a flow's agent step", () => {
	async function underWay(agentOf?: Stub) {
		const stub = registry();
		const agent = await (agentOf ?? stub).createAgent({
			name: "Writer",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
		});
		const steps = [{ id: "draft", kind: "agent" as const, agentId: agent.id, prompt: "Draft" }];
		const flow = await stub.saveFlow({ definition: { ...definition(), steps } }, ADA);
		if ("status" in flow) throw new Error(flow.message);
		await stub.setFlowEnabled(flow.id, true);
		const run = await started(stub, flow.id);
		return { stub, agent, flow, run };
	}

	it("is one, however often the step asks", async () => {
		const { stub, flow, run } = await underWay();
		// Not before its turn comes.
		expect(await stub.admitFlowTask(run.id, "draft", "Draft")).toMatchObject({ status: "refused" });
		await stub.beginFlowStep(run.id, "draft");
		const first = await stub.admitFlowTask(run.id, "draft", "Draft");
		expect(first.status).toBe("start");
		expect(await stub.admitFlowTask(run.id, "draft", "Draft")).toMatchObject({
			status: "starting",
		});
		await runInDurableObject(stub, (_, state) => {
			state.storage.sql.exec("UPDATE outside_tasks SET status = 'started', run_id = 'agent-run'");
		});
		expect(await stub.admitFlowTask(run.id, "draft", "Draft")).toEqual({
			status: "duplicate",
			runId: "agent-run",
		});
		// Another run of the same flow is another task.
		const other = await started(stub, flow.id);
		await stub.beginFlowStep(other.id, "draft");
		expect((await stub.admitFlowTask(other.id, "draft", "Draft")).status).toBe("start");
	});

	it("is refused for an agent that was removed, or is another workspace's", async () => {
		const gone = {
			status: "refused",
			message: "That agent was removed or is not run by Gateweave",
		};
		const own = await underWay();
		await own.stub.removeAgent(own.agent.id);
		await own.stub.beginFlowStep(own.run.id, "draft");
		expect(await own.stub.admitFlowTask(own.run.id, "draft", "Draft")).toEqual(gone);

		const foreign = await underWay(registry());
		await foreign.stub.beginFlowStep(foreign.run.id, "draft");
		expect(await foreign.stub.admitFlowTask(foreign.run.id, "draft", "Draft")).toEqual(gone);
	});

	it("counts on its agent's tasks a minute, and none begins once the run has ended", async () => {
		const { stub, agent, run } = await underWay();
		await stub.beginFlowStep(run.id, "draft");
		await runInDurableObject(stub, (_, state) => {
			for (let n = 0; n < 10; n++) {
				state.storage.sql.exec(
					"INSERT INTO outside_tasks (agent_id, request_id, status, asked_by, asked_via, created_at) VALUES (?, ?, 'started', 'user-1', 'client-1', ?)",
					agent.id,
					`r${n}`,
					Date.now(),
				);
			}
		});
		expect(await stub.admitFlowTask(run.id, "draft", "Draft")).toMatchObject({ status: "limited" });
		await stub.endFlowRun(run.id, "failed");
		expect(await stub.admitFlowTask(run.id, "draft", "Draft")).toMatchObject({
			status: "refused",
			message: "This step is not under way",
		});
	});
});

describe("a run a person stops", () => {
	it("ends where it is, goes no further and takes no answer", async () => {
		const stub = registry();
		const flow = await switchedOn(stub);
		const run = await started(stub, flow.id);
		await stub.beginFlowStep(run.id, "draft");
		await stub.endFlowStep(run.id, "draft", { state: "succeeded", result: '{"text":"Hi"}' });
		await stub.beginFlowStep(run.id, "check");
		const asked = await stub.requestFlowApproval(run.id, "check", '{"message":"Send Hi?"}');
		const stopped = await stub.stopFlowRun(run.id);
		if ("status" in stopped) throw new Error(stopped.message);
		expect(stopped.conversations).toEqual([]);
		expect(stopped.run).toMatchObject({ state: "stopped", endedAt: expect.any(Number) });
		expect(stopped.run.steps).toMatchObject([
			{ stepId: "draft", state: "succeeded", result: '{"text":"Hi"}' },
			{ stepId: "check", state: "stopped", error: "The run was stopped here" },
		]);
		expect(await stub.getFlowApproval(run.id, "check")).toMatchObject({ state: "expired" });
		expect(
			await stub.decideFlowApproval(run.id, "check", {
				digest: asked?.digest ?? "",
				approve: true,
				by: ADA,
				role: "owner",
			}),
		).toMatchObject({ status: "refused" });
		// What the step under way still reports changes nothing.
		await stub.endFlowStep(run.id, "check", { state: "succeeded", result: "{}" });
		expect(await stub.beginFlowStep(run.id, "check")).toBe(false);
		expect((await stub.getFlowRun(run.id))?.steps[1]?.state).toBe("stopped");
		expect(await stub.stopFlowRun(run.id)).toMatchObject({
			status: "refused",
			message: "The run has ended already",
		});
		expect(await stub.stopFlowRun(crypto.randomUUID())).toMatchObject({ code: "missing" });
	});

	it("names the agent still at work, and begins none that had not", async () => {
		const stub = registry();
		const agent = await stub.createAgent({
			name: "Writer",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
		});
		const steps = [{ id: "draft", kind: "agent" as const, agentId: agent.id, prompt: "Draft" }];
		const flow = await stub.saveFlow({ definition: { ...definition(), steps } }, ADA);
		if ("status" in flow) throw new Error(flow.message);
		await stub.setFlowEnabled(flow.id, true);
		const admitted = async () => {
			const run = await started(stub, flow.id);
			await stub.beginFlowStep(run.id, "draft");
			const task = await stub.admitFlowTask(run.id, "draft", "Draft");
			if (task.status !== "start") throw new Error(task.status);
			return { run, conversationId: task.conversationId };
		};

		const early = await admitted();
		expect(await stub.stopFlowRun(early.run.id)).toMatchObject({ conversations: [] });
		expect(await stub.beginOutsideTurn(early.conversationId, "Draft")).toMatchObject({
			status: "refused",
			message: "This task has had its run already",
		});

		const late = await admitted();
		await runInDurableObject(stub, (_, state) => {
			state.storage.sql.exec(
				"UPDATE outside_tasks SET status = 'started', run_id = 'r' WHERE conversation_id = ?",
				late.conversationId,
			);
		});
		expect(await stub.stopFlowRun(late.run.id)).toMatchObject({
			conversations: [late.conversationId],
		});
	});
});

describe("a deleted flow", () => {
	it("is not deleted while a run of it has not ended", async () => {
		const stub = registry();
		const flow = await switchedOn(stub);
		const run = await started(stub, flow.id);
		expect(await stub.deleteFlow(flow.id)).toMatchObject({
			status: "refused",
			code: "open",
			message: "A run of this flow has not ended. Stop it first",
			runs: [run.id],
		});
		expect(await stub.getFlow(flow.id)).not.toBeNull();
		await stub.stopFlowRun(run.id);
		expect(await stub.deleteFlow(flow.id)).toMatchObject({ id: flow.id, name: "Release note" });
	});

	it("is gone from everywhere but its runs, which keep its name", async () => {
		const stub = registry();
		const flow = await switchedOn(stub);
		const run = await started(stub, flow.id);
		await stub.endFlowRun(run.id, "succeeded");
		const unused = await made(stub);
		await stub.deleteFlow(unused.id);
		expect(await stub.getDeletedFlow(flow.id)).toBeNull();
		expect(await stub.listDeletedFlows()).toEqual([]);
		await stub.deleteFlow(flow.id);
		// One that never ran has nothing left to read.
		expect(await stub.listDeletedFlows()).toMatchObject([{ id: flow.id, name: "Release note" }]);

		expect(await stub.listFlows()).toEqual([]);
		expect(await stub.listFlowEntries()).toEqual([]);
		expect(await stub.getFlow(flow.id)).toBeNull();
		expect(await stub.flowStarts(flow.id)).toBeNull();
		expect(await stub.setFlowEnabled(flow.id, true)).toBeNull();
		expect(await stub.startFlowRun(flow.id, { startedBy: ADA })).toMatchObject({
			code: "missing",
		});
		expect(
			await stub.saveFlow({ id: flow.id, baseVersion: 1, definition: definition("New") }, ADA),
		).toMatchObject({ status: "refused" });
		expect(await stub.deleteFlow(flow.id)).toMatchObject({ code: "missing", runs: [] });

		expect(await stub.getDeletedFlow(flow.id)).toMatchObject({ name: "Release note" });
		expect(await stub.listFlowRuns(flow.id)).toMatchObject([{ id: run.id, state: "succeeded" }]);
		expect((await stub.getFlowRun(run.id))?.definition.name).toBe("Release note");
	});

	it("makes room for another one", async () => {
		const stub = registry();
		const flow = await made(stub);
		await runInDurableObject(stub, (_, state) => {
			for (let n = 1; n < FLOW_LIMITS.perWorkspace; n++) {
				state.storage.sql.exec(
					"INSERT INTO flows (id, name, version, created_by, created_at, updated_at) VALUES (?, 'x', 1, 'a', 1, 1)",
					`f${n}`,
				);
			}
		});
		expect(await stub.saveFlow({ definition: definition() }, ADA)).toMatchObject({
			status: "refused",
		});
		await stub.deleteFlow(flow.id);
		expect(await stub.saveFlow({ definition: definition() }, ADA)).toMatchObject({ version: 1 });
	});

	it("takes no webhook delivery, and its secret is removed", async () => {
		const stub = registry();
		const flow = await triggered(stub, { kind: "webhook" });
		const held = await stub.setFlowWebhook(flow.id);
		if ("status" in held) throw new Error(held.message);
		await stub.deleteFlow(flow.id);
		const headers = await signed(held.secret, "d-1", "{}");
		expect(await stub.receiveFlowDelivery(flow.id, headers, "{}")).toEqual({
			status: "not_found",
		});
		expect(await stub.setFlowWebhook(flow.id)).toMatchObject({ status: "refused" });
		await runInDurableObject(stub, (_, state) => {
			const row = state.storage.sql.exec("SELECT webhook_sealed AS sealed FROM flows").one();
			expect(row.sealed).toBeNull();
		});
	});

	it("is started by its schedule no more", async () => {
		const stub = registry();
		const flow = await triggered(stub, {
			kind: "schedule",
			schedule: { cron: "0 9 * * *", timeZone: "UTC" },
		});
		expect((await stub.flowStarts(flow.id))?.nextRunAt).toEqual(expect.any(Number));
		await stub.deleteFlow(flow.id);
		await runInDurableObject(stub, (_, state) => {
			const row = state.storage.sql.exec("SELECT next_run_at AS at FROM flows").one();
			expect(row.at).toBeNull();
		});
	});
});

/** A delivery signed as Standard Webhooks has it. */
async function signed(secret: string, id: string, body: string) {
	const timestamp = String(Math.floor(Date.now() / 1000));
	const raw = Uint8Array.from(atob(secret.slice("whsec_".length)), (c) => c.charCodeAt(0));
	const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [
		"sign",
	]);
	const bytes = new TextEncoder().encode(`${id}.${timestamp}.${body}`);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes));
	return { id, timestamp, signature: `v1,${btoa(String.fromCharCode(...mac))}` };
}

async function triggered(stub: Stub, trigger: FlowDefinitionInput["trigger"]) {
	const flow = await stub.saveFlow({ definition: { ...definition(), trigger } }, ADA);
	if ("status" in flow) throw new Error(flow.message);
	await stub.setFlowEnabled(flow.id, true);
	return flow;
}

describe("what else starts a run", () => {
	it("is a signed webhook delivery, once however often it arrives", async () => {
		const stub = registry();
		const flow = await triggered(stub, { kind: "webhook" });
		const made = await stub.setFlowWebhook(flow.id);
		if ("status" in made) throw new Error(made.message);
		const body = '{"title":"2.0"}';
		const headers = await signed(made.secret, "msg-1", body);
		const first = await stub.receiveFlowDelivery(flow.id, headers, body);
		expect(first).toMatchObject({ status: "run", run: { state: "queued" } });
		expect(await stub.receiveFlowDelivery(flow.id, headers, body)).toEqual(first);
		const [run, ...others] = await stub.listFlowRuns(flow.id);
		expect(others).toEqual([]);
		expect(await stub.getFlowRun(run?.id ?? "")).toMatchObject({
			startedBy: "webhook",
			input: body,
		});

		expect(await stub.receiveFlowDelivery(flow.id, headers, '{"title":"3.0"}')).toEqual({
			status: "unauthorized",
		});
		expect(await registry().receiveFlowDelivery(flow.id, headers, body)).toEqual({
			status: "not_found",
		});
		await stub.setFlowEnabled(flow.id, false);
		const later = await signed(made.secret, "msg-2", body);
		expect(await stub.receiveFlowDelivery(flow.id, later, body)).toEqual({ status: "skipped" });
		expect(JSON.stringify(await stub.getFlow(flow.id))).not.toContain("sealed");
	});

	it("is no delivery to a flow that takes none", async () => {
		const stub = registry();
		const flow = await switchedOn(stub);
		expect(await stub.setFlowWebhook(flow.id)).toMatchObject({ status: "refused" });
	});

	it("is its schedule, once for each time that is due", async () => {
		const stub = registry();
		const flow = await triggered(stub, {
			kind: "schedule",
			schedule: { cron: "0 9 * * *", timeZone: "UTC" },
		});
		await runInDurableObject(stub, (_, state) => {
			state.storage.sql.exec("UPDATE flows SET next_run_at = 1");
		});
		await runDurableObjectAlarm(stub);
		await runDurableObjectAlarm(stub);
		const runs = await stub.listFlowRuns(flow.id);
		expect(runs.map(({ startedBy }) => startedBy)).toEqual(["schedule"]);
		await runInDurableObject(stub, (_, state) => {
			const row = state.storage.sql.exec("SELECT next_run_at AS at FROM flows").one();
			expect(row.at).toBeGreaterThan(Date.now());
		});
	});

	it("ends a run whose instance is gone, so it no longer counts", async () => {
		const stub = registry();
		const flow = await switchedOn(stub);
		const run = await started(stub, flow.id);
		await runInDurableObject(stub, async (instance, state) => {
			state.storage.sql.exec("UPDATE flow_runs SET started_at = 1");
			// As if the last look were long ago.
			state.storage.kv.put("flows-looked", 0);
			Reflect.set(instance, "keepFlowRun", () => Promise.resolve("lost"));
			await instance.alarm();
		});
		expect(await stub.getFlowRun(run.id)).toMatchObject({ state: "failed" });
	});
});
