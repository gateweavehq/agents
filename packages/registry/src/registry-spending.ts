/**
 * What a run costs the workspace and its deployment: the hold and settlement of sandbox time in the
 * deployment's meter, and the alerts for sandbox minutes and model-key caps. The hooks that tell
 * people stay on `RegistryDO`, which the app's Worker extends, and are handed in.
 */

import {
	type ModelKeyCapPassed,
	SANDBOX_BUDGET_ALERTS,
	type SandboxBudgetPassed,
	type SandboxMinutesPassed,
	type SandboxSettings,
	sandboxLimits,
} from "@gateweave/agents-model";
import { and, eq } from "drizzle-orm";
import type { RegistryBudget } from "./budget";
import * as schema from "./db/schema";
import { configuredJurisdiction, objectsIn } from "./jurisdiction";
import { modelKeyCap, modelKeyCapMicros, modelKeyCapsOf } from "./providers";
import { admissionKey } from "./registry-turns";
import { keyedProviderCost } from "./runs";
import {
	METER_NAME,
	type MeterReading,
	type SandboxMeterDO,
	sandboxMonthResetsOn,
	type UtcMonth,
	utcDay,
	utcMonth,
} from "./sandbox-meter";
import type { Db } from "./state";

export function settlementKey(month: string, runId: string): string {
	return `sandbox-settlement:${month}:${runId}`;
}

/** Time an admitted turn has to reach its synchronous run write before reconciliation may clean up. */
const SANDBOX_ADMISSION_WRITE_GRACE_MS = 30_000;
export const SANDBOX_SETTLEMENT_RETRY_MS = 60_000;

interface Host {
	db: Db;
	ctx: DurableObjectState;
	env: () => unknown;
	budget: RegistryBudget;
	scheduleAlarm: () => Promise<void>;
	sandboxBudgetPassed: (passed: SandboxBudgetPassed) => Promise<void>;
	sandboxMinutesPassed: (passed: SandboxMinutesPassed) => Promise<void>;
	modelKeyCapPassed: (passed: ModelKeyCapPassed) => Promise<void>;
}

export class RegistrySpending {
	readonly #db: Host["db"];
	readonly #budget: Host["budget"];
	readonly #scheduleAlarm: Host["scheduleAlarm"];
	private readonly ctx: DurableObjectState;
	readonly #env: () => unknown;
	private readonly sandboxBudgetPassed: Host["sandboxBudgetPassed"];
	private readonly sandboxMinutesPassed: Host["sandboxMinutesPassed"];
	private readonly modelKeyCapPassed: Host["modelKeyCapPassed"];
	/** Sandbox admissions whose meter RPC is in flight in this object. */
	readonly #sandboxAdmissionsInFlight = new Map<
		string,
		Promise<{ admitted: boolean; month: string }>
	>();
	readonly #sandboxReleasesInFlight = new Map<string, Promise<void>>();

	constructor(host: Host) {
		this.#db = host.db;
		this.#budget = host.budget;
		this.#scheduleAlarm = host.scheduleAlarm;
		this.ctx = host.ctx;
		this.#env = host.env;
		this.sandboxBudgetPassed = host.sandboxBudgetPassed;
		this.sandboxMinutesPassed = host.sandboxMinutesPassed;
		this.modelKeyCapPassed = host.modelKeyCapPassed;
	}

	private get env() {
		return this.#env();
	}

	/** Claims each model-key cap email in the same write that closes the run. */
	modelKeyCapAlerts(startedAt: number): ModelKeyCapPassed[] {
		const row = modelKeyCapsOf(this.#db);
		const now = Date.now();
		const today = utcDay(startedAt);
		const month = utcMonth(startedAt);
		const periods = [
			{
				kind: "day" as const,
				period: new Date(today.start).toISOString().slice(0, 10),
				cap: modelKeyCap(row.dailyCap),
				capMicros: modelKeyCapMicros(row.dailyCap),
				from: today.start,
				to: today.end,
				resetsOn: new Date(today.end).toISOString().slice(0, 10),
			},
			{
				kind: "month" as const,
				period: month.name,
				cap: modelKeyCap(row.monthlyCap),
				capMicros: modelKeyCapMicros(row.monthlyCap),
				from: month.start,
				to: month.end,
				resetsOn: sandboxMonthResetsOn(month),
			},
		];
		const passed: ModelKeyCapPassed[] = [];
		for (const period of periods) {
			if (period.cap === null || period.cap <= 0 || period.capMicros === null) continue;
			const spentMicros = keyedProviderCost(this.#db, period.from, period.to);
			// Turns are refused once less is left than one of them holds, and refused turns never close
			// a run, so that is the cap reached.
			const hold = this.#budget.turnReservation().costMicros ?? 0;
			const short = hold > 0 && spentMicros + hold > Math.round(period.cap * 1_000_000);
			const toldReached = this.#db
				.select({ share: schema.modelKeyCapAlerts.share })
				.from(schema.modelKeyCapAlerts)
				.where(
					and(
						eq(schema.modelKeyCapAlerts.kind, period.kind),
						eq(schema.modelKeyCapAlerts.period, period.period),
						eq(schema.modelKeyCapAlerts.share, 100),
					),
				)
				.get();
			for (const share of [80, 100] as const) {
				const threshold = period.capMicros.numerator * BigInt(share);
				const spent = BigInt(spentMicros) * 100n * period.capMicros.denominator;
				if (spent < threshold && !(share === 100 && short)) continue;
				const existing = this.#db
					.select({ share: schema.modelKeyCapAlerts.share })
					.from(schema.modelKeyCapAlerts)
					.where(
						and(
							eq(schema.modelKeyCapAlerts.kind, period.kind),
							eq(schema.modelKeyCapAlerts.period, period.period),
							eq(schema.modelKeyCapAlerts.share, share),
						),
					)
					.get();
				if (existing) continue;
				this.#db
					.insert(schema.modelKeyCapAlerts)
					.values({ kind: period.kind, period: period.period, share, createdAt: now })
					.run();
				// A warning says nothing new to someone already told that the cap is reached.
				if (share === 80 && toldReached) continue;
				passed.push({
					kind: period.kind,
					period: period.period,
					share,
					spent: spentMicros / 1_000_000,
					cap: period.cap,
					resetsOn: period.resetsOn,
				});
			}
		}
		return passed;
	}

	async notifyModelKeyCapPassed(passed: ModelKeyCapPassed[]): Promise<void> {
		for (const alert of passed) {
			await this.modelKeyCapPassed(alert).catch((error: unknown) => {
				console.error("registry: telling of a model-key cap failed", error);
				this.ctx.storage.transactionSync(() => {
					this.#db
						.delete(schema.modelKeyCapAlerts)
						.where(
							and(
								eq(schema.modelKeyCapAlerts.kind, alert.kind),
								eq(schema.modelKeyCapAlerts.period, alert.period),
								eq(schema.modelKeyCapAlerts.share, alert.share),
							),
						)
						.run();
				});
			});
		}
	}

	/** The months a closing run can still put over a threshold: its own, and the one that just ended. */
	sandboxUsageChecks(startedAt: number, now: number): { month: UtcMonth; now: number }[] {
		const current = utcMonth(now);
		if (startedAt >= current.start) return [{ month: current, now }];
		return [
			{ month: utcMonth(current.start - 1), now: current.start },
			{ month: current, now },
		];
	}

	/** Claims each alert in the same write that closes the run. */
	sandboxMinutesAlerts(cap: number, month: UtcMonth, now: number): SandboxMinutesPassed[] {
		const minutes = this.#budget.sandboxSecondsInMonth(month, now) / 60;
		const { kv } = this.ctx.storage;
		const passed: SandboxMinutesPassed[] = [];
		// As for the model-key caps: less than one turn holds is the allowance used up.
		const hold = this.#budget.turnReservation().seconds;
		const short = hold !== null && minutes + hold / 60 > cap;
		const toldReached = kv.get(`sandbox-minutes-alert:${month.name}:100`);
		for (const share of SANDBOX_BUDGET_ALERTS) {
			if (minutes < cap * (share / 100) && !(share === 100 && short)) continue;
			const key = `sandbox-minutes-alert:${month.name}:${share}`;
			if (kv.get(key)) continue;
			kv.put(key, true);
			if (share === 80 && toldReached) continue;
			passed.push({
				share,
				minutes,
				cap,
				month: month.name,
				resetsOn: sandboxMonthResetsOn(month),
			});
		}
		return passed;
	}

	async notifySandboxMinutes(passed: SandboxMinutesPassed[]): Promise<void> {
		for (const alert of passed) {
			await this.sandboxMinutesPassed(alert).catch((error: unknown) => {
				console.error("registry: telling of the workspace's sandbox minutes failed", error);
				this.ctx.storage.kv.delete(`sandbox-minutes-alert:${alert.month}:${alert.share}`);
			});
		}
	}

	/** The deployment's one sandbox meter, or null when the deployment binds none. */
	#sandboxMeterObject(): {
		object: DurableObjectStub<SandboxMeterDO>;
		workspace: string;
	} | null {
		const meter = (this.env as SandboxSettings).SANDBOX_METER as
			| DurableObjectNamespace<SandboxMeterDO>
			| undefined;
		if (!meter) return null;
		// Each registry is named for its workspace (`registryFor` in the app).
		const workspace = this.ctx.id.name ?? this.ctx.id.toString();
		// One meter for the deployment, kept where it keeps its workspaces.
		const jurisdiction = configuredJurisdiction(
			(this.env as { DURABLE_OBJECT_JURISDICTION?: string }).DURABLE_OBJECT_JURISDICTION,
		);
		return { object: objectsIn(meter, jurisdiction).getByName(METER_NAME), workspace };
	}

	/**
	 * Holds this turn's configured sandbox seconds in the deployment's meter. The meter decides from
	 * measured usage and every workspace's reservations in one transaction, so two workspaces cannot
	 * admit against the same last budget. A marker in this registry lets a later admission release
	 * the hold if the write that begins the run never happened.
	 */
	async admitSandbox(
		budget: number,
		key: string,
		reserveSeconds: number,
	): Promise<{ admitted: boolean; month: string } | null> {
		const release = this.#sandboxReleasesInFlight.get(key);
		if (release) await release;
		const active = this.#sandboxAdmissionsInFlight.get(key);
		if (active) return active;
		const meter = this.#sandboxMeterObject();
		if (!meter) return null;
		const now = Date.now();
		const month = utcMonth(now);
		const { seconds, measurement } = this.#budget.sandboxMeasurement(month, now);
		const place = admissionKey(key);
		this.ctx.storage.kv.put(place, { month: month.name, createdAt: now });
		const pending = meter.object
			.admit(month.name, meter.workspace, seconds, key, reserveSeconds, budget, measurement)
			.then((reading) => {
				if (!reading.admitted) this.ctx.storage.kv.delete(place);
				this.#tellSandboxBudget(meter.object, reading, budget, month.name);
				return { admitted: reading.admitted, month: month.name };
			});
		this.#sandboxAdmissionsInFlight.set(key, pending);
		this.ctx.waitUntil(this.#scheduleAlarm());
		try {
			return await pending;
		} finally {
			this.#sandboxAdmissionsInFlight.delete(key);
		}
	}

	/** Releases an admission known not to have begun, and forgets its marker only when the meter agrees. */
	async releaseSandboxAdmission(key: string, month: string): Promise<void> {
		const active = this.#sandboxReleasesInFlight.get(key);
		if (active) return active;
		const meter = this.#sandboxMeterObject();
		if (!meter) throw new Error("The deployment has no sandbox meter");
		const release = meter.object.release(month, meter.workspace, key).then(() => {
			this.ctx.storage.kv.delete(admissionKey(key));
		});
		this.#sandboxReleasesInFlight.set(key, release);
		try {
			await release;
		} finally {
			this.#sandboxReleasesInFlight.delete(key);
		}
	}

	/**
	 * Releases admissions whose run row was never written. A marker is removed in the same
	 * synchronous write that begins its run, so one still here means the registry write failed or
	 * the turn was refused after admission; its meter hold is safe to release. When the run row is
	 * there, only the marker is removed: an unknown run outcome keeps its meter reservation.
	 * Answers how many the meter did not release, and never throws for them: turns call this too.
	 */
	async reconcileSandboxAdmissions(): Promise<number> {
		const { kv } = this.ctx.storage;
		let failed = 0;
		for (const [place] of kv.list({ prefix: "sandbox-admission:" })) {
			const pending = kv.get<{
				month: string;
				createdAt?: number;
				retryAt?: number;
			}>(place);
			if (!pending) continue;
			const key = place.slice("sandbox-admission:".length);
			// A meter yes is followed by the run write without another await. Give that write this
			// short grace before treating the marker as abandoned; older markers are crash-safe to
			// reconcile because releasing a reservation the meter never committed is a no-op.
			const now = Date.now();
			const due = pending.retryAt ?? (pending.createdAt ?? 0) + SANDBOX_ADMISSION_WRITE_GRACE_MS;
			if (now < due) continue;
			if (this.#sandboxAdmissionsInFlight.has(key)) {
				kv.put(place, { ...pending, retryAt: now + SANDBOX_ADMISSION_WRITE_GRACE_MS });
				continue;
			}
			const exists = this.#db
				.select({ id: schema.runs.id })
				.from(schema.runs)
				.where(eq(schema.runs.id, key))
				.get();
			if (!exists) {
				try {
					await this.releaseSandboxAdmission(key, pending.month);
				} catch (error) {
					failed++;
					console.error("registry: the sandbox meter did not release an admission", error);
					if (kv.get(place)) {
						kv.put(place, { ...pending, retryAt: now + SANDBOX_ADMISSION_WRITE_GRACE_MS });
					}
				}
				continue;
			}
			kv.delete(place);
		}
		return failed;
	}

	/**
	 * Settles one closed run in the meter and removes its pending settlement only after the meter
	 * confirms it. Throwing leaves the pending row for the next retry.
	 */
	async settleSandboxMeter(
		budget: number | null,
		check: { month: UtcMonth; now: number },
		run: string,
	): Promise<void> {
		const reading = await this.#meterSandboxes(budget, check, run);
		if (reading === null) throw new Error("The deployment has no sandbox meter");
		this.ctx.storage.kv.delete(settlementKey(check.month.name, run));
	}

	nextSandboxMaintenanceAt(work: "admission" | "settlement", now: number): number | null {
		let next: number | null = null;
		for (const [, pending] of this.ctx.storage.kv.list<{ retryAt?: number; createdAt?: number }>({
			prefix: `sandbox-${work}:`,
		})) {
			const due =
				pending.retryAt ??
				(pending.createdAt === undefined
					? now
					: pending.createdAt + SANDBOX_ADMISSION_WRITE_GRACE_MS);
			next = next === null ? due : Math.min(next, due);
		}
		return next;
	}

	/**
	 * Retries meter settlements that failed after their runs had already closed, and answers how many
	 * failed again.
	 */
	async retrySandboxSettlements(): Promise<number> {
		let failed = 0;
		const budget = sandboxLimits(this.env as SandboxSettings).monthlyBudget;
		const now = Date.now();
		const { kv } = this.ctx.storage;
		for (const [place, pending] of kv.list<{ month: UtcMonth; retryAt?: number }>({
			prefix: "sandbox-settlement:",
		})) {
			if (pending.retryAt !== undefined && pending.retryAt > now) continue;
			const rest = place.slice("sandbox-settlement:".length);
			const run = rest.slice(rest.indexOf(":") + 1);
			try {
				await this.settleSandboxMeter(budget, { month: pending.month, now }, run);
			} catch (error) {
				failed++;
				console.error("registry: the sandbox meter settlement could not be retried", error);
				if (kv.get(place))
					kv.put(place, { ...pending, retryAt: now + SANDBOX_SETTLEMENT_RETRY_MS });
			}
		}
		return failed;
	}

	/** Tells whoever runs the deployment of each budget share the meter passed first. */
	#tellSandboxBudget(
		object: DurableObjectStub<SandboxMeterDO>,
		reading: MeterReading,
		budget: number | null,
		month: string,
	): void {
		if (budget === null) return;
		for (const share of reading.passed) {
			this.ctx.waitUntil(
				this.sandboxBudgetPassed({ share, spent: reading.spent, budget, month }).catch(
					(error: unknown) => {
						console.error("registry: telling of the sandbox budget failed", error);
						return object.unpass(month, share).catch((unpassError: unknown) => {
							console.error("registry: the sandbox budget alert could not be retried", unpassError);
						});
					},
				),
			);
		}
	}

	/**
	 * Reports the workspace's sandbox time this month to the deployment's meter, and reads what the
	 * deployment has spent. Null when there is no meter.
	 */
	async #meterSandboxes(
		budget: number | null,
		check?: { month: UtcMonth; now: number },
		settleKey?: string,
	): Promise<MeterReading | null> {
		const meter = this.#sandboxMeterObject();
		if (!meter) return null;
		const now = check?.now ?? Date.now();
		const month = check?.month ?? utcMonth(now);
		const { seconds, measurement } = this.#budget.sandboxMeasurement(month, now);
		const reading = settleKey
			? await meter.object.settle(
					month.name,
					meter.workspace,
					seconds,
					settleKey,
					budget,
					measurement,
				)
			: await meter.object.record(month.name, meter.workspace, seconds, budget, measurement);
		this.#tellSandboxBudget(meter.object, reading, budget, month.name);
		return reading;
	}
}
