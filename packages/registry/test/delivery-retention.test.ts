import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it, vi } from "vitest";
import type { RegistryDO } from "../src";
import * as schema from "../src/db/schema";
import { DELIVERY_RETENTION, DELIVERY_SWEEP_BATCH } from "../src/triggers";

const ADA = "user-ada";
const DAY = 24 * 60 * 60 * 1000;

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());
type Stub = ReturnType<typeof registry>;

/** A trigger that receives nothing more once its deliveries are written. */
async function quietTrigger(stub: Stub) {
	const agent = await stub.createAgent({
		name: "Triager",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
	});
	const made = await stub.createTrigger(
		{ name: "Quiet", prompt: "Triage", target: { kind: "agent", agentId: agent.id } },
		ADA,
	);
	if ("status" in made) throw new Error(made.message);
	return made.trigger.id;
}

async function write(stub: Stub, triggerId: string, id: string, age: number) {
	await runInDurableObject(stub, (_instance: RegistryDO, state) => {
		drizzle(state.storage, { schema })
			.insert(schema.triggerDeliveries)
			.values({ triggerId, id, status: "skipped", receivedAt: Date.now() - age })
			.run();
	});
}

async function keepForRelease(stub: Stub, triggerId: string, deliveryId: string) {
	await runInDurableObject(stub, (_instance: RegistryDO, state) => {
		state.storage.sql.exec(
			`INSERT INTO release_receipts (repository, version, trigger_id, delivery_id, source_digest, flow_revision, text)
			 VALUES ('gateweave-fixture/mmo-71', 'v1', ?, ?, 'digest', 'revision', 'text')`,
			triggerId,
			deliveryId,
		);
	});
}

const stored = (stub: Stub) =>
	runInDurableObject(stub, (_instance: RegistryDO, state) =>
		state.storage.sql
			.exec("SELECT id FROM trigger_deliveries ORDER BY id")
			.toArray()
			.map((row) => row.id),
	);
const alarmAt = (stub: Stub) =>
	runInDurableObject(stub, (_instance, state) => state.storage.getAlarm());

/** Sets the alarm off now and waits for what it should leave behind. */
async function alarm(stub: Stub, left: string[]) {
	await runInDurableObject(stub, (_instance, state) => state.storage.setAlarm(Date.now()));
	await runDurableObjectAlarm(stub);
	await vi.waitFor(async () => expect(await stored(stub)).toEqual(left));
}

describe("the registry's alarm and old trigger deliveries", () => {
	it("deletes a quiet trigger's old delivery and keeps a young one and a release's", async () => {
		const stub = registry();
		const triggerId = await quietTrigger(stub);
		await write(stub, triggerId, "old", DELIVERY_RETENTION + DAY);
		await write(stub, triggerId, "release", DELIVERY_RETENTION + DAY);
		await write(stub, triggerId, "young", DAY);
		await keepForRelease(stub, triggerId, "release");

		await alarm(stub, ["release", "young"]);

		// It comes back when the young one is due, and not for the one that stays.
		await vi.waitFor(async () => {
			const at = (await alarmAt(stub)) ?? 0;
			expect(at).toBeGreaterThan(Date.now() + DELIVERY_RETENTION - 2 * DAY);
			expect(at).toBeLessThanOrEqual(Date.now() + DELIVERY_RETENTION - DAY + 1);
		});
	});

	it("sets no new alarm when nothing is left to delete", async () => {
		const stub = registry();
		const triggerId = await quietTrigger(stub);
		await write(stub, triggerId, "release", DELIVERY_RETENTION + DAY);
		await keepForRelease(stub, triggerId, "release");

		await alarm(stub, ["release"]);

		await vi.waitFor(async () => expect(await alarmAt(stub)).toBeNull());
	});

	it("works through more than one batch", async () => {
		const stub = registry();
		const triggerId = await quietTrigger(stub);
		for (let i = 0; i < DELIVERY_SWEEP_BATCH + 5; i++) {
			await write(stub, triggerId, `old-${i}`, DELIVERY_RETENTION + DAY);
		}

		await alarm(stub, []);
	});

	it("is set by a delivery to a paused trigger, so that it goes without another one", async () => {
		const stub = registry();
		const agent = await stub.createAgent({
			name: "Triager",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
		});
		const made = await stub.createTrigger(
			{ name: "Paused", prompt: "Triage", target: { kind: "agent", agentId: agent.id } },
			ADA,
		);
		if ("status" in made) throw new Error(made.message);
		await stub.updateTrigger(made.trigger.id, { active: false });
		await runInDurableObject(stub, (_instance, state) => state.storage.deleteAlarm());

		const id = crypto.randomUUID();
		const timestamp = String(Math.floor(Date.now() / 1000));
		const raw = Uint8Array.from(atob(made.secret.slice("whsec_".length)), (c) => c.charCodeAt(0));
		const key = await crypto.subtle.importKey(
			"raw",
			raw,
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["sign"],
		);
		const body = JSON.stringify({ type: "issue.created" });
		const mac = await crypto.subtle.sign(
			"HMAC",
			key,
			new TextEncoder().encode(`${id}.${timestamp}.${body}`),
		);
		const signature = `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
		expect(
			await stub.receiveTrigger(made.trigger.id, { id, timestamp, signature }, body, null),
		).toMatchObject({ status: "skipped" });

		expect(await alarmAt(stub)).toBeGreaterThan(Date.now());
	});
});
