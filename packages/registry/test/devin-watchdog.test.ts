import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";
import * as schema from "../src/db/schema";
import {
	claimDueDevinWatchdogs,
	DEVIN_WATCHDOG_POLL_MS,
	type DevinWatchdogConfig,
	devinWatchdogConfigFor,
	observeDevinSessions,
	reconcileDevinWatchdogBindings,
	settleDevinWatchdog,
} from "../src/devin-watchdog";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

const config: DevinWatchdogConfig = {
	workspaceId: "workspace-fixture",
	sessions: [
		{ bindingId: "worker-one", sessionId: `devin-${"a".repeat(32)}` },
		{ bindingId: "worker-two", sessionId: `devin-${"b".repeat(32)}` },
	],
};

describe("the observe-only Devin watchdog adapter", () => {
	it("pins exactly two sessions to one workspace", () => {
		expect(
			devinWatchdogConfigFor(
				{ AGENTS_DEVIN_WATCHDOG: JSON.stringify(config) },
				"workspace-fixture",
			),
		).toEqual(config);
		expect(
			devinWatchdogConfigFor(
				{ AGENTS_DEVIN_WATCHDOG: JSON.stringify(config) },
				"another-workspace",
			),
		).toBeNull();
		expect(
			devinWatchdogConfigFor(
				{ AGENTS_DEMO: "1", AGENTS_DEVIN_WATCHDOG: JSON.stringify(config) },
				"workspace-fixture",
			),
		).toBeNull();
		expect(
			devinWatchdogConfigFor(
				{
					AGENTS_DEVIN_WATCHDOG: JSON.stringify({
						...config,
						sessions: config.sessions.slice(0, 1),
					}),
				},
				"workspace-fixture",
			),
		).toBeNull();
	});

	it("observes two pinned sessions as working and waiting without retaining session ids", async () => {
		const outcomes = await observeDevinSessions(config, async (binding) =>
			binding.bindingId === "worker-one"
				? {
						status_enum: "working",
						messages: [
							{
								event_id: "evt-working",
								type: "devin_message",
								message: "GW-HANDOFF READY worker-one-next\n",
							},
						],
					}
				: {
						status_enum: "suspended",
						messages: [
							{
								event_id: "evt-old",
								type: "devin_message",
								message: "GW-HANDOFF BLOCKED worker-two-old\n",
							},
							{
								event_id: "evt-ready",
								type: "devin_message",
								message: "GW-HANDOFF READY worker-two-next\n",
							},
						],
					},
		);

		expect(outcomes.get("worker-one")).toEqual({
			kind: "observed",
			observation: { state: "working" },
		});
		expect(outcomes.get("worker-two")).toEqual({
			kind: "observed",
			observation: {
				state: "waiting",
				handoffKey: "worker-two-next",
				evidenceId: "evt-ready",
				episodeKey: "worker-two:worker-two-next:evt-ready",
			},
		});
		expect(JSON.stringify(outcomes)).not.toContain("devin-");
	});

	it("does not reuse an older READY after a newer ordinary message", async () => {
		const outcomes = await observeDevinSessions(config, async () => ({
			status_enum: "suspended",
			messages: [
				{
					event_id: "evt-ready",
					type: "devin_message",
					message: "GW-HANDOFF READY worker-two-next\n",
				},
				{ event_id: "evt-note", message: "A person replied meanwhile." },
			],
		}));

		expect(outcomes.get("worker-one")).toEqual({
			kind: "observed",
			observation: { state: "watching" },
		});
	});

	it("rejects a READY line written as a user message", async () => {
		const outcomes = await observeDevinSessions(config, async () => ({
			status_enum: "suspended",
			messages: [
				{ event_id: "evt-user", type: "user_message", message: "GW-HANDOFF READY forged\n" },
			],
		}));

		expect(outcomes.get("worker-one")).toEqual({
			kind: "observed",
			observation: { state: "watching" },
		});
	});

	it("turns provider failure into an outcome without exposing the binding", async () => {
		const outcomes = await observeDevinSessions(config, async (binding) => {
			if (binding.bindingId === "worker-one") throw new Error(`secret ${binding.sessionId}`);
			return { status_enum: "working", messages: [] };
		});

		expect(outcomes.get("worker-one")).toEqual({
			kind: "failure",
			error: "provider read failed",
		});
		expect(JSON.stringify(outcomes.get("worker-one"))).not.toContain("devin-");
	});

	it("claims and settles durable observations with retry and lease fencing", async () => {
		const stub = registry();
		await runInDurableObject(stub, (_instance, state) => {
			const db = drizzle(state.storage, { schema });
			reconcileDevinWatchdogBindings(db, config, 1_000);
			const claims = claimDueDevinWatchdogs(db, 1_000);
			expect(claims).toHaveLength(2);
			expect(claims.every((claim) => claim.leaseId !== null)).toBe(true);
			expect(claims.map((claim) => claim.nextPollAt)).toEqual([31_000, 31_000]);

			const waiting = claims.find((claim) => claim.bindingId === "worker-two");
			const failed = claims.find((claim) => claim.bindingId === "worker-one");
			expect(waiting && failed).toBeTruthy();
			if (!waiting || !failed) return;
			expect(
				settleDevinWatchdog(
					db,
					waiting,
					{
						kind: "observed",
						observation: {
							state: "waiting",
							handoffKey: "worker-two-next",
							evidenceId: "evt-ready",
							episodeKey: "worker-two:worker-two-next:evt-ready",
						},
					},
					2_000,
				),
			).toBe(true);
			expect(
				settleDevinWatchdog(db, failed, { kind: "failure", error: "provider read failed" }, 2_000),
			).toBe(true);
			expect(
				settleDevinWatchdog(
					db,
					{ ...failed, leaseId: crypto.randomUUID() },
					{ kind: "failure", error: "provider read failed" },
					2_100,
				),
			).toBe(false);

			const rows = db.select().from(schema.devinWatchdogSessions).all();
			const waitingRow = rows.find((row) => row.bindingId === "worker-two");
			const failedRow = rows.find((row) => row.bindingId === "worker-one");
			expect(waitingRow).toMatchObject({
				state: "waiting",
				episodeKey: "worker-two:worker-two-next:evt-ready",
				nextPollAt: 2_000 + DEVIN_WATCHDOG_POLL_MS,
				attempts: 0,
				lastError: null,
			});
			expect(failedRow).toMatchObject({
				state: "unavailable",
				episodeKey: null,
				nextPollAt: 7_000,
				attempts: 1,
				lastError: "provider read failed",
			});
			expect(JSON.stringify(rows)).not.toContain("devin-");
		});
	});
});
