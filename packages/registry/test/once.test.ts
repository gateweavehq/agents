import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { TRIGGER_LIMITS, type TriggerInput } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";

// One press or one filled form sent twice, at once or after a lost answer, makes one thing.

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());
type Stub = ReturnType<typeof registry>;

const ADA = "user-ada";
const GRACE = "user-grace";

async function withAgent(stub: Stub) {
	await stub.saveProviderKey({ provider: "anthropic", key: "sk-ant-api03-abcdefgh" }, "Ada");
	return stub.createAgent({
		name: "Triager",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
	});
}

const form = (agentId: string, patch: Partial<TriggerInput> = {}): TriggerInput => ({
	name: "Nightly",
	prompt: "Look for new failures.",
	target: { kind: "agent", agentId },
	perDay: 5,
	...patch,
});

const schedule = { cron: "0 9 * * *", timeZone: "Europe/Istanbul" };

/** Each kind of trigger's form, sent with a key. */
const KINDS = {
	webhook: (stub: Stub, agentId: string, key?: string) =>
		stub.createTrigger(form(agentId), ADA, undefined, key),
	schedule: (stub: Stub, agentId: string, key?: string) =>
		stub.createScheduledTrigger(form(agentId, { schedule }), ADA, key),
};

describe.each(Object.entries(KINDS))("a %s trigger's form", (_, send) => {
	it("makes one trigger however often it is sent with its key", async () => {
		const stub = registry();
		const agent = await withAgent(stub);
		for (let round = 0; round < 3; round++) {
			const key = crypto.randomUUID();
			const both = await Promise.all([send(stub, agent.id, key), send(stub, agent.id, key)]);
			const ids = both.map((made) => ("status" in made ? made.message : made.trigger.id));
			expect(new Set(ids).size).toBe(1);
			expect(both.filter((made) => "repeated" in made)).toHaveLength(1);
			expect(await stub.listTriggers()).toHaveLength(round + 1);
		}
		// Another key, or none, is another trigger.
		await send(stub, agent.id, crypto.randomUUID());
		await send(stub, agent.id);
		await send(stub, agent.id);
		expect(await stub.listTriggers()).toHaveLength(6);
	});
});

it("shows a webhook's secret in the first answer only", async () => {
	const stub = registry();
	const agent = await withAgent(stub);
	const key = crypto.randomUUID();
	const first = await KINDS.webhook(stub, agent.id, key);
	const again = await KINDS.webhook(stub, agent.id, key);
	if ("status" in first || "status" in again) throw new Error("refused");
	expect("secret" in first && first.secret).toBeTruthy();
	expect(again).toMatchObject({ repeated: true, secret: "", trigger: { id: first.trigger.id } });
	expect(JSON.stringify(again)).not.toContain(key);
});

it("answers the repeat of the form that filled the last place", async () => {
	const stub = registry();
	const agent = await withAgent(stub);
	for (let n = 1; n < TRIGGER_LIMITS.perWorkspace; n++) await KINDS.schedule(stub, agent.id);
	const key = crypto.randomUUID();
	const last = await KINDS.schedule(stub, agent.id, key);
	expect(await KINDS.schedule(stub, agent.id, key)).toMatchObject({ repeated: true });
	expect("status" in last).toBe(false);
});

it("lets a refused form be sent again, and frees the key of a deleted trigger", async () => {
	const stub = registry();
	const agent = await withAgent(stub);
	const key = crypto.randomUUID();
	const refused = await stub.createReviewTrigger(form(agent.id), ADA, key);
	expect(refused).toMatchObject({ status: "refused" });
	const made = await KINDS.schedule(stub, agent.id, key);
	if ("status" in made) throw new Error(made.message);
	await stub.deleteTrigger(made.trigger.id);
	expect(await KINDS.schedule(stub, agent.id, key)).not.toHaveProperty("repeated");
});

const ended = {
	status: "succeeded",
	error: null,
	steps: 1,
	inputTokens: 1,
	outputTokens: 1,
	cachedInputTokens: 0,
	cost: null,
} as const;

/** A run that has ended, to replay. */
async function endedRun(stub: Stub, member = ADA) {
	const agent = await withAgent(stub);
	const conversation = await stub.startConversation(agent.id, member);
	if (!conversation) throw new Error("No conversation");
	const turn = await stub.beginTurn(conversation.id, "Hello");
	if ("status" in turn) throw new Error(turn.message);
	await stub.finishRun(turn.runId, { ...ended, endedAt: Date.now() });
	return turn.runId;
}

describe("a press of Replay", () => {
	it("starts one run for one key", async () => {
		const stub = registry();
		const runId = await endedRun(stub);
		const key = crypto.randomUUID();
		const press = () => stub.replayRun(runId, 0, ADA, false, key);

		const both = await Promise.all([press(), press()]);
		const opened = both.flatMap((each) => ("status" in each ? [] : [each.conversationId]));
		expect(opened).toHaveLength(1);
		expect(both.find((each) => "status" in each)).toMatchObject({
			message: "That run is still starting. Try again in a moment.",
		});
		const [conversationId = ""] = opened;
		const turn = await stub.beginTurn(conversationId, "Hello");
		if ("status" in turn) throw new Error(turn.message);

		// The answer was lost: the same press finds the run it started.
		expect(await press()).toEqual({ conversationId, runId: turn.runId });
		// A run that began keeps its key.
		await stub.releasePress(conversationId, ADA);
		expect(await press()).toMatchObject({ runId: turn.runId });
		// Pressed again on purpose.
		const another = await stub.replayRun(runId, 0, ADA, false, crypto.randomUUID());
		expect(another).not.toHaveProperty("runId");
		expect(another).toHaveProperty("conversationId");
	});

	it("never finds another person's run by its key", async () => {
		const stub = registry();
		const key = crypto.randomUUID();
		const hers = await stub.replayRun(await endedRun(stub), 0, ADA, false, key);
		if ("status" in hers) throw new Error(hers.message);
		const turn = await stub.beginTurn(hers.conversationId, "Hello");
		if ("status" in turn) throw new Error(turn.message);

		const graces = await stub.replayRun(await endedRun(stub, GRACE), 0, GRACE, false, key);
		if ("status" in graces) throw new Error(graces.message);
		expect(graces).not.toHaveProperty("runId");
		expect(await stub.getConversation(graces.conversationId, GRACE)).not.toBeNull();
	});

	it("locks nobody out when its run could not begin", async () => {
		const stub = registry();
		const runId = await endedRun(stub);
		const key = crypto.randomUUID();
		const press = () => stub.replayRun(runId, 0, ADA, false, key);
		const first = await press();
		if ("status" in first) throw new Error(first.message);
		// Nobody else can free it.
		await stub.releasePress(first.conversationId, GRACE);
		expect(await press()).toMatchObject({ status: "refused" });
		await stub.releasePress(first.conversationId, ADA);
		const second = await press();
		if ("status" in second) throw new Error(second.message);
		expect(second.conversationId).not.toBe(first.conversationId);
		// Nobody freed this one, as when the request died: a minute later the key is free.
		await runInDurableObject(stub, (_, state) => {
			state.storage.sql.exec(
				"UPDATE conversations SET created_at = created_at - 61000 WHERE id = ?",
				second.conversationId,
			);
		});
		const third = await press();
		if ("status" in third) throw new Error(third.message);
		expect(third.conversationId).not.toBe(second.conversationId);
	});
});
