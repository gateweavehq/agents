import { DurableObject } from "cloudflare:workers";
import {
	SANDBOX_BUDGET_ALERTS,
	SANDBOX_SECOND_PRICE,
	type SandboxBudgetShare,
} from "@gateweave/agents-model";
import {
	integer,
	matching,
	maxLength,
	minLength,
	minValue,
	number,
	object,
	pipe,
	record,
	string,
	zodParse,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";

/** The UTC month a moment falls in: its name, such as `2026-10`, and where it starts and ends. */
export interface UtcMonth {
	name: string;
	start: number;
	end: number;
}

export function utcMonth(now: number): UtcMonth {
	const date = new Date(now);
	const year = date.getUTCFullYear();
	const month = date.getUTCMonth();
	return {
		name: `${year}-${String(month + 1).padStart(2, "0")}`,
		start: Date.UTC(year, month, 1),
		end: Date.UTC(year, month + 1, 1),
	};
}

/** The first day of the next UTC month, as `YYYY-MM-DD`. */
export function sandboxMonthResetsOn(month: UtcMonth): string {
	return new Date(month.end).toISOString().slice(0, 10);
}

/** The UTC day a moment falls in, from midnight to midnight. */
export function utcDay(now: number): { start: number; end: number } {
	const date = new Date(now);
	const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
	return { start, end: start + 24 * 60 * 60 * 1000 };
}

/** What the deployment has spent on sandboxes in a month, and the shares of its budget just passed. */
export interface MeterReading {
	/** US dollars of measured sandbox time, as `SANDBOX_SECOND_PRICE` prices it. */
	spent: number;
	/** Reserved seconds not yet measured, after the time a running reservation has used. */
	reservedSeconds: number;
	/** Shares of the budget this reading passed first, so whoever runs the deployment hears once. */
	passed: SandboxBudgetShare[];
}

export interface MeterAdmission extends MeterReading {
	admitted: boolean;
	key: string;
}

/** A turn's hold on the deployment's monthly sandbox budget. */
export interface MeterReservation {
	workspace: string;
	/** The seconds reserved when the meter admitted the turn. */
	seconds: number;
	startedAt: number;
	/** Part of the reservation already included in the reported workspace total. */
	measuredSeconds?: number;
	/** When the registry measured this portion. */
	measuredAt?: number;
}

/** What a meter keeps: each month's figures by workspace, reservations, and the shares told of. */
export type MeterReadings = [
	string,
	Map<string, number> | Map<string, MeterReservation> | SandboxBudgetShare[],
][];

/** The name of the deployment's one meter. */
export const METER_NAME = "deployment";

const monthName = pipe(string(), matching(/^\d{4}-\d{2}$/));
const workspaceName = pipe(string(), minLength(1), maxLength(100));
const runKey = pipe(string(), minLength(1), maxLength(100));
const seconds = () => pipe(number(), minValue(0));
const measuredRuns = object({
	at: pipe(integer(), minValue(0)),
	secondsByRun: record(runKey, seconds()),
});
export type MeterMeasurement = v.InferOutput<typeof measuredRuns>;

const reading = object({
	month: monthName,
	workspace: workspaceName,
	seconds: seconds(),
	budget: v.nullable(seconds()),
	measurement: v.optional(measuredRuns),
});

const admission = object({
	...reading.entries,
	key: runKey,
	reserveSeconds: seconds(),
});

const settlement = object({ ...reading.entries, key: runKey });

const release = object({ month: monthName, workspace: workspaceName, key: runKey });

/** What registries hand the meter, for the test that reads it as zod did. */
export const meterInputs = { monthName, reading, admission, settlement, release };

/**
 * The deployment's sandbox spending, across its workspaces: one Durable Object for the whole
 * deployment, bound as `SANDBOX_METER` and named `METER_NAME`. Each workspace's registry tells it
 * how much sandbox time the workspace has used in the month before a turn with a sandbox begins and
 * after one ends. A budget admission, its measured usage and every running turn's reservation are
 * decided in this object, so two workspaces cannot spend the same last budget at once. Only
 * registries reach it: it has no route.
 */
export class SandboxMeterDO extends DurableObject {
	/**
	 * Notes that `workspace` has used `seconds` of sandbox time in `month` so far, and reads what
	 * the deployment has spent that month, with the shares of `budget` it passed first.
	 */
	record(
		month: string,
		workspace: string,
		seconds: number,
		budget: number | null,
		measurement?: MeterMeasurement,
	): MeterReading {
		const input = zodParse(reading, { month, workspace, seconds, budget, measurement });
		return this.ctx.storage.transactionSync(() => {
			const reservations = this.#reservations(input.month);
			const usage = this.#updateUsage(input, reservations);
			return this.#reading(input.month, input.budget, usage, reservations);
		});
	}

	/**
	 * Admits one sandbox turn against the month's deployment budget, or refuses it, in the same
	 * transaction that reads measured usage and every outstanding reservation. Repeating an
	 * admission with its key is idempotent: it never reserves twice.
	 */
	admit(
		month: string,
		workspace: string,
		seconds: number,
		key: string,
		reserveSeconds: number,
		budget: number | null,
		measurement?: MeterMeasurement,
	): MeterAdmission {
		const input = zodParse(admission, {
			month,
			workspace,
			seconds,
			key,
			reserveSeconds,
			budget,
			measurement,
		});
		return this.ctx.storage.transactionSync(() => {
			const reservations = this.#reservations(input.month);
			const usage = this.#updateUsage(input, reservations);
			const existing = reservations.get(input.key);
			if (existing) {
				return {
					...this.#reading(input.month, input.budget, usage, reservations),
					admitted: true,
					key: input.key,
				};
			}
			const reading = this.#reading(input.month, input.budget, usage, reservations);
			const committed = reading.spent + reading.reservedSeconds * SANDBOX_SECOND_PRICE;
			const admitted =
				input.budget === null ||
				(committed < input.budget &&
					committed + input.reserveSeconds * SANDBOX_SECOND_PRICE <= input.budget);
			// A turn that no settling will make room for means the sandboxes have stopped, though less
			// than the whole budget is spent. Refused turns close no run, so this is where to tell.
			if (
				!admitted &&
				input.budget !== null &&
				reading.spent + input.reserveSeconds * SANDBOX_SECOND_PRICE > input.budget
			) {
				const key = `alerts:${input.month}`;
				const heard = this.ctx.storage.kv.get<SandboxBudgetShare[]>(key) ?? [];
				if (!heard.includes(100)) {
					this.ctx.storage.kv.put(key, [...heard, 100]);
					reading.passed = [...reading.passed, 100];
				}
			}
			if (admitted) {
				const now = Date.now();
				reservations.set(input.key, {
					workspace: input.workspace,
					seconds: input.reserveSeconds,
					startedAt: now,
				});
				this.ctx.storage.kv.put(`reservations:${input.month}`, reservations);
			}
			return {
				// `#reading` already marked the shares it passed as heard, so use it rather than
				// reading again; only the reservation just admitted is added to its outstanding seconds.
				...reading,
				reservedSeconds: reading.reservedSeconds + (admitted ? input.reserveSeconds : 0),
				admitted,
				key: input.key,
			};
		});
	}

	/**
	 * Settles a reservation with the workspace's latest measured usage. Repeating it is idempotent:
	 * the reservation is gone after the first settlement, and measured usage only moves forward.
	 */
	settle(
		month: string,
		workspace: string,
		seconds: number,
		key: string,
		budget: number | null,
		measurement?: MeterMeasurement,
	): MeterReading {
		const input = zodParse(settlement, { month, workspace, seconds, key, budget, measurement });
		return this.ctx.storage.transactionSync(() => {
			const reservations = this.#reservations(input.month);
			const usage = this.#updateUsage(input, reservations);
			if (reservations.get(input.key)?.workspace === input.workspace) {
				reservations.delete(input.key);
				this.ctx.storage.kv.put(`reservations:${input.month}`, reservations);
			}
			return this.#reading(input.month, input.budget, usage, reservations);
		});
	}

	/**
	 * Releases a reservation whose registry write never began its run. A run that did begin is
	 * never released this way: its registry has no pending-admission marker then, so an unknown
	 * outcome keeps its reservation until it settles.
	 */
	release(month: string, workspace: string, key: string): void {
		const input = zodParse(release, { month, workspace, key });
		this.ctx.storage.transactionSync(() => {
			const reservations = this.#reservations(input.month);
			if (reservations.get(input.key)?.workspace !== input.workspace) return;
			reservations.delete(input.key);
			this.ctx.storage.kv.put(`reservations:${input.month}`, reservations);
		});
	}

	/**
	 * Takes back a share whose alert could not be sent, so the next report tries it again.
	 */
	unpass(month: string, share: SandboxBudgetShare): void {
		const name = zodParse(monthName, month);
		if (!SANDBOX_BUDGET_ALERTS.includes(share)) return;
		const key = `alerts:${name}`;
		const heard = this.ctx.storage.kv.get<SandboxBudgetShare[]>(key) ?? [];
		this.ctx.storage.kv.put(
			key,
			heard.filter((each) => each !== share),
		);
	}

	/**
	 * Everything the meter holds, for the app to take to the meter of a jurisdiction the deployment
	 * keeps its workspaces in ("Where a workspace lives" in docs/architecture.md).
	 */
	readings(): MeterReadings {
		return [
			...this.ctx.storage.kv.list<
				Map<string, number> | Map<string, MeterReservation> | SandboxBudgetShare[]
			>(),
		];
	}

	/**
	 * Adds another meter's readings to this one's: each workspace's figure is the larger of the two,
	 * as a figure only grows within a month, a reservation either meter holds is held, and a share
	 * either meter told of is told.
	 */
	takeReadings(readings: MeterReadings): void {
		const { kv } = this.ctx.storage;
		this.ctx.storage.transactionSync(() => {
			for (const [key, value] of readings) {
				if (key.startsWith("usage:") && value instanceof Map) {
					const usage = kv.get<Map<string, number>>(key) ?? new Map<string, number>();
					for (const [workspace, seconds] of value) {
						if (typeof seconds === "number") {
							usage.set(workspace, Math.max(usage.get(workspace) ?? 0, seconds));
						}
					}
					kv.put(key, usage);
				} else if (key.startsWith("reservations:") && value instanceof Map) {
					const reservations = kv.get<Map<string, MeterReservation>>(key) ?? new Map();
					for (const [id, heldValue] of value) {
						if (typeof heldValue !== "object" || heldValue === null) continue;
						const reservation = heldValue as MeterReservation;
						const held = reservations.get(id);
						const fresh = (each: MeterReservation) => each.measuredAt ?? each.startedAt;
						if (!held || fresh(reservation) > fresh(held)) reservations.set(id, reservation);
					}
					kv.put(key, reservations);
				} else if (key.startsWith("alerts:") && Array.isArray(value)) {
					const heard = kv.get<SandboxBudgetShare[]>(key) ?? [];
					const told = value.filter((share) => !heard.includes(share));
					kv.put(key, [...heard, ...told]);
				}
			}
		});
	}

	/** Forgets everything, once another meter has taken the readings. */
	async clear(): Promise<void> {
		await this.ctx.storage.deleteAll();
	}

	#updateUsage(
		{ month, workspace, seconds, measurement }: v.InferOutput<typeof reading>,
		reservations: Map<string, MeterReservation>,
	): Map<string, number> {
		const { kv } = this.ctx.storage;
		const usage = kv.get<Map<string, number>>(`usage:${month}`) ?? new Map<string, number>();
		// Reports can arrive out of order, and a workspace's figure only grows within a month.
		const prior = usage.get(workspace) ?? 0;
		if (seconds < prior) return usage;
		if (seconds > prior) {
			usage.set(workspace, seconds);
			kv.put(`usage:${month}`, usage);
		}
		if (measurement) this.#measureReservations(month, workspace, reservations, measurement);
		return usage;
	}

	#reservations(month: string): Map<string, MeterReservation> {
		return new Map(
			this.ctx.storage.kv.get<Map<string, MeterReservation>>(`reservations:${month}`) ?? new Map(),
		);
	}

	/**
	 * Only time the registry counted for this run can reduce its outstanding reservation.
	 * A fresh snapshot replaces the old coverage because overlapping sandbox spans can change it.
	 */
	#measureReservations(
		month: string,
		workspace: string,
		reservations: Map<string, MeterReservation>,
		{ at, secondsByRun }: MeterMeasurement,
	): void {
		let changed = false;
		for (const [key, reservation] of reservations) {
			if (reservation.workspace !== workspace) continue;
			if (at <= (reservation.measuredAt ?? reservation.startedAt)) continue;
			const measured = Object.hasOwn(secondsByRun, key) ? (secondsByRun[key] ?? 0) : 0;
			reservation.measuredSeconds = Math.min(reservation.seconds, measured);
			reservation.measuredAt = at;
			changed = true;
		}
		if (changed) this.ctx.storage.kv.put(`reservations:${month}`, reservations);
	}

	#reading(
		month: string,
		budget: number | null,
		usage: Map<string, number>,
		reservations: Map<string, MeterReservation>,
	): MeterReading {
		let total = 0;
		for (const used of usage.values()) total += used;
		const spent = total * SANDBOX_SECOND_PRICE;
		let reservedSeconds = 0;
		for (const reservation of reservations.values()) {
			reservedSeconds += reservation.seconds - (reservation.measuredSeconds ?? 0);
		}
		const heard = this.ctx.storage.kv.get<SandboxBudgetShare[]>(`alerts:${month}`) ?? [];
		const passed =
			budget === null
				? []
				: SANDBOX_BUDGET_ALERTS.filter(
						(share) =>
							!heard.includes(share) &&
							// No warning once it has been told that they stopped.
							!(share < 100 && heard.includes(100)) &&
							spent >= budget * (share / 100),
					);
		if (passed.length > 0) {
			this.ctx.storage.kv.put(`alerts:${month}`, [...heard, ...passed]);
		}
		return { spent, reservedSeconds, passed };
	}
}
