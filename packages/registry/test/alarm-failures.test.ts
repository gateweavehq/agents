import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";
import type { RegistryDO } from "../src";
import * as schema from "../src/db/schema";
import { ALARM_STEP_RETRY_MS, ALARM_STEPS, type AlarmStep } from "../src/registry-do";
import {
	queueTrackReport,
	settleTrackReport,
	takeDueTrackReports,
	undeliveredTrackReports,
} from "../src/track-report-outbox";
import type { TrackReport } from "../src/track-reports";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());
type Stub = ReturnType<typeof registry>;
const ADA = "user-ada";
const DAY = 24 * 60 * 60_000;

async function scheduled(stub: Stub, name: string) {
	const agent = await stub.createAgent({
		name: `${name} agent`,
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
	});
	const made = await stub.createScheduledTrigger(
		{
			name,
			target: { kind: "agent", agentId: agent.id },
			prompt: "Look at the queue",
			schedule: { cron: "0 9 * * *", timeZone: "UTC" },
		},
		ADA,
	);
	if ("status" in made) throw new Error(made.message);
	return made.trigger;
}

/** Runs the alarm with one step failing, and says which steps it began. */
async function alarmFailing(stub: Stub, failing: AlarmStep | null) {
	return runInDurableObject(stub, async (instance: RegistryDO, state) => {
		const begun: AlarmStep[] = [];
		(instance as unknown as { beforeAlarmStep(step: AlarmStep): Promise<void> }).beforeAlarmStep =
			async (step) => {
				begun.push(step);
				if (step === failing) throw new Error(`${step} is broken`);
			};
		await state.storage.deleteAlarm();
		const at = Date.now();
		await instance.alarm();
		return { at, begun, alarm: await state.storage.getAlarm() };
	});
}

describe("a step of the registry's alarm that fails", () => {
	it.each([...ALARM_STEPS])("%s holds up no other, and the alarm is set", async (step) => {
		const { at, begun, alarm } = await alarmFailing(registry(), step);
		expect([...begun].sort()).toEqual([...ALARM_STEPS].sort());
		// Set, and not at once: a step that always fails must not loop.
		expect(alarm).toBeGreaterThanOrEqual(at + ALARM_STEP_RETRY_MS);
		expect(alarm).toBeLessThan(at + ALARM_STEP_RETRY_MS + 60_000);
	});

	it("waits no longer once it works again", async () => {
		const stub = registry();
		await alarmFailing(stub, "scans");
		expect((await alarmFailing(stub, null)).alarm).toBeNull();
	});

	it("still sweeps old deliveries when the check receipts cannot be read", async () => {
		const stub = registry();
		const trigger = await scheduled(stub, "Nightly");
		await runInDurableObject(stub, async (instance: RegistryDO, state) => {
			state.storage.sql.exec(
				"INSERT INTO trigger_deliveries (trigger_id, id, status, received_at) VALUES (?, 'old', 'skipped', 0)",
				trigger.id,
			);
			state.storage.sql.exec("DROP TABLE check_receipts");
			await instance.alarm();
			expect(state.storage.sql.exec("SELECT id FROM trigger_deliveries").toArray()).toEqual([]);
			expect(await state.storage.getAlarm()).toBeGreaterThan(Date.now());
		});
	});
});

describe("a schedule that cannot be admitted", () => {
	it("is marked, waits for its next time and holds up no other, and a missed one runs once", async () => {
		const stub = registry();
		const broken = await scheduled(stub, "Broken");
		const fine = await scheduled(stub, "Fine");
		await runInDurableObject(stub, async (instance: RegistryDO, state) => {
			state.storage.sql.exec(
				`CREATE TRIGGER refuse BEFORE INSERT ON trigger_deliveries WHEN new.trigger_id = '${broken.id}' BEGIN SELECT RAISE(ABORT, 'broken'); END`,
			);
			state.storage.sql.exec("UPDATE triggers SET next_run_at = ?", Date.now() - 30 * DAY);
			await instance.alarm();
			await instance.alarm();
		});
		const [failed, ran] = await Promise.all(
			[broken, fine].map(async ({ id }) =>
				(await stub.listTriggers()).find((trigger) => trigger.id === id),
			),
		);
		expect(ran?.deliveries).toHaveLength(1);
		expect(ran?.scheduleError).toBeNull();
		expect(failed?.deliveries).toEqual([]);
		expect(failed?.scheduleError).toContain("could not be admitted");
		expect(failed?.nextRunAt).toBeGreaterThan(Date.now());
	});
});

describe("a report Track never got", () => {
	const report = (key: string, sentAt: number): TrackReport => ({
		key,
		sentAt,
		phase: { state: "queued" },
		target: {
			destinationId: "destination",
			sourceId: "source",
			origin: "https://track.example",
			workspaceId: "workspace",
			teamId: "team",
			issue: "ENG-1",
			issueId: "issue",
			agent: "Triager",
			runsPage: null,
		},
	});

	it("stays as failed, is not sent again, and goes once a later one is delivered", async () => {
		await runInDurableObject(registry(), (_instance: RegistryDO, state) => {
			const db = drizzle(state.storage, { schema });
			db.insert(schema.trackSourceDestinations)
				.values({
					id: "destination",
					sourceId: "source",
					trackOrigin: "https://track.example",
					workspaceId: "workspace",
					teamId: "team",
					teamKey: "ENG",
					workspaceSlug: "acme",
					workspaceName: "Acme",
					teamName: "Engineering",
					sourceName: "Agents",
					sourceProduct: "agents",
					sealedKey: "sealed",
				})
				.run();
			const now = Date.now();
			const refused = queueTrackReport(db, report("refused", now), now);
			const late = queueTrackReport(db, report("late", now), now);
			if (!refused || !late) throw new Error("The reports were not queued");
			settleTrackReport(db, refused, "undelivered", now);
			expect(takeDueTrackReports(db, now + 2 * DAY, 10)).toEqual([]);
			expect(undeliveredTrackReports(db, ["refused", "late", "other"])).toEqual(
				new Set(["refused", "late"]),
			);
			const next = queueTrackReport(db, report("refused", now + 1), now);
			if (!next) throw new Error("The report was not queued");
			settleTrackReport(db, next, null, now);
			expect(undeliveredTrackReports(db, ["refused", "late"])).toEqual(new Set(["late"]));
		});
	});
});
