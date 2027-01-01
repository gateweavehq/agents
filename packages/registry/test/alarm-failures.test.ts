import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it, vi } from "vitest";
import type { RegistryDO } from "../src";
import * as schema from "../src/db/schema";
import { ALARM_STEP_RETRY_MS, ALARM_STEPS, type AlarmStep } from "../src/registry-do";
import {
	nextTrackReportAt,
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
/** Ahead of the real time, so that no alarm set for it fires by itself. */
const START = Date.UTC(2090, 0, 1);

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
		const { at } = await alarmFailing(stub, "scans");
		const clock = vi.spyOn(Date, "now").mockReturnValue(at + ALARM_STEP_RETRY_MS + 60_000);
		try {
			expect((await alarmFailing(stub, null)).alarm).toBeNull();
		} finally {
			clock.mockRestore();
		}
	});

	it("is left alone by an alarm that other work wakes, until its own time", async () => {
		const stub = registry();
		const clock = vi.spyOn(Date, "now").mockReturnValue(START);
		try {
			await runInDurableObject(stub, (_instance, state) => {
				// Due at once, which must not bring the alarm back before the step may run.
				state.storage.kv.put("sandbox-settlement:2030-05:closed", { month: { name: "2030-05" } });
			});
			expect((await alarmFailing(stub, "sandbox-settlements")).alarm).toBe(
				START + ALARM_STEP_RETRY_MS,
			);

			clock.mockReturnValue(START + 60_000);
			const early = await alarmFailing(stub, "sandbox-settlements");
			expect([...early.begun].sort()).toEqual(
				ALARM_STEPS.filter((step) => step !== "sandbox-settlements").sort(),
			);
			expect(early.alarm).toBe(START + ALARM_STEP_RETRY_MS);

			clock.mockReturnValue(START + ALARM_STEP_RETRY_MS);
			const again = await alarmFailing(stub, "sandbox-settlements");
			expect(again.begun).toContain("sandbox-settlements");
			expect(again.alarm).toBe(START + 2 * ALARM_STEP_RETRY_MS);

			// A clock that was set back does not hold it up.
			clock.mockReturnValue(START);
			expect((await alarmFailing(stub, null)).begun).toContain("sandbox-settlements");
		} finally {
			clock.mockRestore();
		}
	});

	it("runs again at its retry when its work is due much later", async () => {
		const stub = registry();
		await scheduled(stub, "Nightly");
		const clock = vi.spyOn(Date, "now").mockReturnValue(START);
		try {
			await runInDurableObject(stub, (_instance, state) => {
				state.storage.sql.exec("UPDATE triggers SET next_run_at = ?", START + 60 * 60_000);
			});
			expect((await alarmFailing(stub, "schedules")).alarm).toBe(START + ALARM_STEP_RETRY_MS);
			clock.mockReturnValue(START + ALARM_STEP_RETRY_MS);
			expect((await alarmFailing(stub, null)).alarm).toBe(START + 60 * 60_000);
		} finally {
			clock.mockRestore();
		}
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

describe("a step that goes on past what fails", () => {
	type Internals = {
		alarmStepFailed(step: AlarmStep): Promise<void>;
		refuseToDestroy(ids: string[]): void;
		env: Record<string, unknown>;
	};

	/** Runs the alarm, and says which steps told of a failure and when it is set for. */
	async function failedSteps(instance: RegistryDO, state: DurableObjectState) {
		const failed: AlarmStep[] = [];
		(instance as unknown as Internals).alarmStepFailed = async (step) => {
			failed.push(step);
		};
		const at = Date.now();
		await instance.alarm();
		return { failed, wait: ((await state.storage.getAlarm()) ?? 0) - at };
	}

	it("tells of a conversation that was not destroyed, once the others are", async () => {
		await runInDurableObject(registry(), async (instance: RegistryDO, state) => {
			state.storage.sql.exec(
				"INSERT INTO conversations_to_destroy (id, next_attempt_at, failures) VALUES ('stuck', 0, 0), ('fine', 0, 0)",
			);
			(instance as unknown as Internals).refuseToDestroy(["stuck"]);
			const { failed, wait } = await failedSteps(instance, state);
			expect(failed).toEqual(["conversation-deletion"]);
			expect(wait).toBeGreaterThanOrEqual(ALARM_STEP_RETRY_MS);
			expect(
				state.storage.sql.exec("SELECT id, failures FROM conversations_to_destroy").toArray(),
			).toEqual([{ id: "stuck", failures: 1 }]);
		});
	});

	it("tells of a sandbox meter that cannot be reached", async () => {
		await runInDurableObject(registry(), async (instance: RegistryDO, state) => {
			const { env: settings } = instance as unknown as Internals;
			const meter = settings.SANDBOX_METER;
			delete settings.SANDBOX_METER;
			try {
				state.storage.kv.put("sandbox-admission:lost", { month: "2030-05" });
				state.storage.kv.put("sandbox-settlement:2030-05:closed", { month: { name: "2030-05" } });
				const { failed, wait } = await failedSteps(instance, state);
				expect(failed).toEqual(["sandbox-admissions", "sandbox-settlements"]);
				expect(wait).toBeGreaterThanOrEqual(ALARM_STEP_RETRY_MS);
			} finally {
				settings.SANDBOX_METER = meter;
			}
		});
	});

	it("does not come straight back for work that failed before it was put off", async () => {
		const head = "a".repeat(40);
		const work = { installationId: "100", externalId: "7", attempts: 0, nextAt: 1 };
		const lifecycle = "pull-request-lifecycle-reconcile:100:7:5";
		await runInDurableObject(registry(), async (instance: RegistryDO, state) => {
			state.storage.kv.put(lifecycle, { ...work, number: 5, version: crypto.randomUUID() });
			state.storage.kv.put(
				`pull-request-lifecycle-reconcile-due:${"1".padStart(16, "0")}:100:7:5`,
				lifecycle,
			);
			state.storage.kv.put(`check-evidence-status-work:7:${head}`, {
				...work,
				head,
				repositoryId: "site",
				owner: "acme",
				name: "site",
				version: crypto.randomUUID(),
				hints: [],
				overflow: false,
			});
			state.storage.sql.exec("ALTER TABLE repositories RENAME TO repositories_away");
			const { failed, wait } = await failedSteps(instance, state);
			expect(failed).toContain("pull-request-reconciliation");
			expect(failed).toContain("check-evidence");
			expect(wait).toBeGreaterThanOrEqual(ALARM_STEP_RETRY_MS);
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

	/** A registry's database, with somewhere to report to. */
	function outboxOf(state: DurableObjectState) {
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
		return db;
	}

	function queued(db: ReturnType<typeof outboxOf>, key: string, sentAt: number, now: number) {
		const entry = queueTrackReport(db, report(key, sentAt), now);
		if (!entry) throw new Error("The report was not queued");
		return entry;
	}

	it("is cleaned up in time when nothing else is left to send", async () => {
		await runInDurableObject(registry(), async (instance: RegistryDO, state) => {
			const clock = vi.spyOn(Date, "now").mockReturnValue(START);
			try {
				const db = outboxOf(state);
				settleTrackReport(db, queued(db, "refused", START, START), "undelivered", START);
				await instance.alarm();
				const at = await state.storage.getAlarm();
				expect(at).toBe(START + 30 * DAY + 1);
				clock.mockReturnValue(START + 30 * DAY);
				takeDueTrackReports(db, START + 30 * DAY, 10);
				expect(nextTrackReportAt(db)).toBe(at);
				clock.mockReturnValue(START + 30 * DAY + 1);
				await instance.alarm();
				expect(nextTrackReportAt(db)).toBeNull();
				expect(await state.storage.getAlarm()).toBeNull();
			} finally {
				clock.mockRestore();
			}
		});
	});

	it("stays when it is newer than one that is delivered late", async () => {
		await runInDurableObject(registry(), (_instance: RegistryDO, state) => {
			const db = outboxOf(state);
			const now = Date.now();
			const oldest = queued(db, "run", now, now);
			const late = queued(db, "run", now + 1, now);
			const newest = queued(db, "run", now + 2, now);
			settleTrackReport(db, oldest, "undelivered", now);
			settleTrackReport(db, newest, "undelivered", now);
			settleTrackReport(db, late, null, now);
			expect(
				db.select({ id: schema.trackReportOutbox.id }).from(schema.trackReportOutbox).all(),
			).toEqual([{ id: newest.id }]);
			expect(undeliveredTrackReports(db, ["run"])).toEqual(new Set(["run"]));
		});
	});

	it("stays as failed, is not sent again, and goes once a later one is delivered", async () => {
		await runInDurableObject(registry(), (_instance: RegistryDO, state) => {
			const db = outboxOf(state);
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
