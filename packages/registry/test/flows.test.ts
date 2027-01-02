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
