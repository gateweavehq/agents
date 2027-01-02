import { FLOW_FORMAT } from "@gateweave/agents-model";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { callServerFn } from "./server-fn";

// The Flows pages and their server functions: who sees what, who may do what, and that nothing of
// it exists on a deployment that has flows turned off.

const origin = "https://agents.test";
const RESULT = "the-draft-only-some-may-read";
const INPUT = "the-input-nobody-is-shown";

let on: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	on = await startAgents(origin, { settings: { FLOWS: "1" } });
});

afterAll(async () => {
	await on?.dispose();
});

type Agents = typeof on;
type Person = Awaited<ReturnType<typeof signUp>>;

async function page(agents: Agents, path: string, { headers }: Person) {
	const response = await agents.fetch(`${origin}${path}`, { headers: { cookie: headers.cookie } });
	return (await response.text()).replaceAll("<!-- -->", "").replaceAll("&#x27;", "'");
}

function call(agents: Agents, name: string, who: Person, data: unknown, method?: "GET") {
	return callServerFn(agents, origin, name, {
		data,
		cookie: who.headers.cookie,
		client: who.headers["cf-connecting-ip"],
		method,
	});
}

const definition = (approver: "admin" | "member" = "admin") => ({
	format: FLOW_FORMAT as 1,
	name: "Announce",
	trigger: { kind: "webhook" as const },
	steps: [
		{ id: "first", kind: "wait" as const, seconds: 1 },
		{ id: "ask", kind: "approval" as const, message: "Send it?", approver },
		{ id: "last", kind: "wait" as const, seconds: 60 },
	],
});

/** A workspace with an owner, a member and a flow that is on; someone outside it too. */
async function setUp(agents: Agents, slug: string, approver?: "admin" | "member") {
	const owner = await signUp(agents, origin, `owner-${slug}`);
	const member = await signUp(agents, origin, `member-${slug}`);
	const outsider = await signUp(agents, origin, `outsider-${slug}`);
	const workspaceId = await createWorkspace(agents, origin, owner.headers, slug);
	await agents.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
		)
		.bind(crypto.randomUUID(), workspaceId, member.userId, Date.now())
		.run();
	const registry = await agents.registry(workspaceId);
	const flow = await registry.saveFlow({ definition: definition(approver) }, owner.userId);
	return { slug, owner, member, outsider, workspaceId, registry, flow };
}

/** A run that did its first step and waits for an answer, without the workflow that walks it. */
async function waitingRun({ registry, flow, owner }: Awaited<ReturnType<typeof setUp>>) {
	await registry.setFlowEnabled(flow.id, true);
	const run = await registry.startFlowRun(flow.id, { startedBy: owner.userId, input: INPUT });
	await registry.beginFlowStep(run.id, "first");
	await registry.endFlowStep(run.id, "first", {
		state: "succeeded",
		result: JSON.stringify({ text: RESULT }),
	});
	await registry.beginFlowStep(run.id, "ask");
	// biome-ignore lint/suspicious/noThenProperty: the engine names it so, and it is only ever JSON
	const action = JSON.stringify({ message: "Send the draft?", then: [definition().steps[2]] });
	const asked = await registry.requestFlowApproval(run.id, "ask", action);
	if (!asked) throw new Error("Nothing was asked");
	return { run, asked };
}

it("lets owners and admins make, change, turn on and start a flow, and members only look", async () => {
	const made = await setUp(on, "flows-roles");
	const { slug, owner, member, registry, flow, workspaceId } = made;
	const edited = { ...definition(), name: "Announced" };
	const writes: [string, unknown][] = [
		["saveFlow", { slug, flow: { definition: edited } }],
		["switchFlow", { slug, flowId: flow.id, enabled: true }],
		["startFlow", { slug, flowId: flow.id, pressKey: "one" }],
		["replaceFlowSecret", { slug, flowId: flow.id }],
		["deleteFlow", { slug, flowId: flow.id }],
	];
	for (const [name, data] of writes) {
		const refused = await call(on, name, member, data);
		expect(refused.failed, name).toBe(true);
		expect(refused.text, name).toContain("Only owners and admins can do this");
	}
	expect((await registry.getFlow(flow.id))?.enabled).toBe(false);
	expect((await call(on, "getFlowChoices", member, slug, "GET")).text).not.toContain("agents");
	const seen = await page(on, `/${slug}/flows/${flow.id}`, member);
	expect(seen).toContain("Wait for approval");
	expect(seen).not.toContain("/api/triggers/");
	expect(seen).not.toContain("Turn on");
	expect(seen).not.toContain("Delete");

	for (const [name, data] of writes.filter(([name]) => name !== "deleteFlow")) {
		const done = await call(on, name, owner, data);
		expect(done.failed, `${name}: ${done.text}`).toBe(false);
	}
	expect(await page(on, `/${slug}/flows/${flow.id}`, owner)).toContain(
		`/api/triggers/${workspaceId}/${flow.id}`,
	);
	const { results } = await on.db
		.prepare("SELECT action FROM audit_event WHERE organization_id = ? AND action LIKE 'flow.%'")
		.bind(workspaceId)
		.all<{ action: string }>();
	expect(results.map(({ action }) => action).sort()).toEqual([
		"flow.created",
		"flow.secretReplaced",
		"flow.turnedOn",
	]);
});

it("deletes a flow once its runs have ended, and keeps them readable under its name", async () => {
	const made = await setUp(on, "flows-delete");
	const { slug, owner, member, registry, flow, workspaceId } = made;
	const { run } = await waitingRun(made);
	const data = { slug, flowId: flow.id };
	const early = await call(on, "deleteFlow", owner, data);
	expect(early.failed, early.text).toBe(false);
	expect(early.text).toContain(run.id);
	expect(await registry.getFlow(flow.id)).not.toBeNull();

	expect((await call(on, "stopFlowRun", owner, { slug, runId: run.id })).failed).toBe(false);
	expect((await call(on, "deleteFlow", owner, data)).failed).toBe(false);
	expect(await registry.getFlow(flow.id)).toBeNull();
	const list = await page(on, `/${slug}/flows`, member);
	expect(list).toContain("Runs of deleted flows");
	expect(list).toContain(`/${slug}/flows/${flow.id}`);
	const left = await page(on, `/${slug}/flows/${flow.id}`, member);
	expect(left).toContain("Nothing starts it any more");
	expect(left).toContain(`/${slug}/flows/${flow.id}/runs/${run.id}`);
	const old = await page(on, `/${slug}/flows/${flow.id}/runs/${run.id}`, member);
	expect(old).toContain("Announce");
	expect(old).toContain("The run was stopped here");
	const { results } = await on.db
		.prepare("SELECT action FROM audit_event WHERE organization_id = ? AND action LIKE 'flow.%'")
		.bind(workspaceId)
		.all<{ action: string }>();
	expect(results.map(({ action }) => action).sort()).toEqual(["flow.deleted", "flow.runStopped"]);
});

it("lets owners, admins and whoever started a run stop it, and nobody else", async () => {
	const made = await setUp(on, "flows-stop");
	const { slug, owner, member, registry, flow } = made;
	const { run } = await waitingRun(made);
	const path = (id: string) => `/${slug}/flows/${flow.id}/runs/${id}`;
	const stops = { slug, runId: run.id };
	const refused = await call(on, "stopFlowRun", member, stops);
	expect(refused.text).toContain("Only owners, admins and whoever started the run can stop it");
	expect((await registry.getFlowRun(run.id))?.state).toBe("waiting");
	// The button itself, not the word: a stopped run says "Stopped".
	expect(await page(on, path(run.id), member)).not.toContain("lucide-square");
	expect(await page(on, path(run.id), owner)).toContain("lucide-square");

	const own = await registry.startFlowRun(flow.id, { startedBy: member.userId });
	expect(await page(on, path(own.id), member)).toContain("lucide-square");
	expect((await call(on, "stopFlowRun", member, { slug, runId: own.id })).failed).toBe(false);
	expect((await registry.getFlowRun(own.id))?.state).toBe("stopped");
	expect(await page(on, path(own.id), member)).not.toContain("lucide-square");

	expect((await call(on, "stopFlowRun", owner, stops)).failed).toBe(false);
	expect((await registry.getFlowRun(run.id))?.state).toBe("stopped");
});

it("shows what the steps gave to admins and whoever started the run, and the input to nobody", async () => {
	const made = await setUp(on, "flows-results");
	const { run } = await waitingRun(made);
	const path = `/${made.slug}/flows/${made.flow.id}/runs/${run.id}`;
	const asOwner = await page(on, path, made.owner);
	expect(asOwner).toContain(RESULT);
	expect(asOwner).toContain("Send the draft?");
	const asMember = await page(on, path, made.member);
	expect(asMember).toContain("Waits for an owner or admin to answer");
	expect(asMember).not.toContain(RESULT);
	expect(asMember).not.toContain("Send the draft?");
	for (const seen of [asOwner, asMember]) expect(seen).not.toContain(INPUT);
	// Under another flow's address the run is not there.
	const other = await made.registry.saveFlow({ definition: definition() }, made.owner.userId);
	const elsewhere = `/${made.slug}/flows/${other.id}/runs/${run.id}`;
	expect(await page(on, elsewhere, made.owner)).toContain("Run not found");
});

it("takes an answer only from the role the step asks for, about the action that was shown", async () => {
	const strict = await setUp(on, "flows-answers");
	const { run, asked } = await waitingRun(strict);
	const answer = {
		slug: strict.slug,
		runId: run.id,
		stepId: "ask",
		digest: asked.digest,
		approve: true,
	};
	const refused = await call(on, "answerFlowApproval", strict.member, answer);
	expect(refused.text).toContain("An owner or admin answers this");
	const changed = await call(on, "answerFlowApproval", strict.owner, {
		...answer,
		digest: "0".repeat(64),
	});
	expect(changed.text).toContain("The action changed");
	expect((await strict.registry.getFlowApproval(run.id, "ask"))?.state).toBe("pending");
	// A role sent along is not one the schema knows, so nobody names their own.
	const claimed = await call(on, "answerFlowApproval", strict.member, { ...answer, role: "owner" });
	expect(claimed.failed).toBe(true);
	expect((await strict.registry.getFlowApproval(run.id, "ask"))?.state).toBe("pending");
	expect((await call(on, "answerFlowApproval", strict.owner, answer)).failed).toBe(false);
	expect(await strict.registry.getFlowApproval(run.id, "ask")).toMatchObject({
		state: "approved",
		decidedBy: strict.owner.userId,
	});

	const open = await setUp(on, "flows-open-answers", "member");
	const waits = await waitingRun(open);
	const path = `/${open.slug}/flows/${open.flow.id}/runs/${waits.run.id}`;
	expect(await page(on, path, open.member)).toContain("Send the draft?");
	const given = await call(on, "answerFlowApproval", open.member, {
		slug: open.slug,
		runId: waits.run.id,
		stepId: "ask",
		digest: waits.asked.digest,
		approve: false,
	});
	expect(given.failed).toBe(false);
	expect((await open.registry.getFlowApproval(waits.run.id, "ask"))?.state).toBe("rejected");
});

it("shows nothing to someone outside the workspace", async () => {
	// The approval is one any member may give, so nothing but membership stands in the way.
	const made = await setUp(on, "flows-outside", "member");
	const { slug, outsider, owner, flow, registry } = made;
	const { run, asked } = await waitingRun(made);
	const data = { slug, flowId: flow.id };
	const reads: [string, unknown][] = [
		["getFlows", slug],
		["getFlow", data],
		["getFlowRun", { ...data, runId: run.id }],
	];
	for (const [name, input] of reads) {
		expect((await call(on, name, owner, input, "GET")).text, name).toContain("Announce");
		expect((await call(on, name, outsider, input, "GET")).text, name).not.toContain("Announce");
	}
	const answer = { stepId: "ask", digest: asked.digest, approve: true };
	const writes: [string, unknown][] = [
		["saveFlow", { slug, flow: { definition: definition() } }],
		["switchFlow", { ...data, enabled: false }],
		["startFlow", { ...data, pressKey: "one" }],
		["replaceFlowSecret", data],
		["deleteFlow", data],
		["stopFlowRun", { slug, runId: run.id }],
		["answerFlowApproval", { slug, runId: run.id, ...answer }],
	];
	for (const [name, input] of writes) {
		const write = await call(on, name, outsider, input);
		expect(write.failed, name).toBe(true);
		expect(write.text, name).toContain("Workspace not found");
	}
	expect((await registry.getFlow(flow.id))?.enabled).toBe(true);
	expect((await registry.getFlowRun(run.id))?.state).toBe("waiting");
	expect((await registry.getFlowApproval(run.id, "ask"))?.state).toBe("pending");
});

it("has no flows where they are off", async () => {
	const off = await startAgents(origin);
	try {
		const owner = await signUp(off, origin, "owner-off");
		await createWorkspace(off, origin, owner.headers, "flows-off");
		const overview = await page(off, "/flows-off", owner);
		expect(overview).toContain('href="/flows-off/teams"');
		expect(overview).not.toContain("/flows-off/flows");
		for (const path of ["flows", "flows/new"]) {
			const shown = await page(off, `/flows-off/${path}`, owner);
			expect(shown).toContain("Page not found");
			expect(shown).not.toContain("Release announcement");
		}
		const made = await call(off, "saveFlow", owner, {
			slug: "flows-off",
			flow: { definition: definition() },
		});
		expect(made.failed).toBe(true);
		expect(made.text).toContain("Workspace not found");
	} finally {
		await off.dispose();
	}
});
