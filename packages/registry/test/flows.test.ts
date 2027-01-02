import { runInDurableObject } from "cloudflare:test";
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
				expect(instance.setFlowEnabled(flow.id, false)).toBeNull();
				expect(instance.saveFlow({ definition: definition() }, ADA)).toMatchObject({
					status: "refused",
				});
				expect(instance.startFlowRun(flow.id, { startedBy: ADA })).toMatchObject({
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
