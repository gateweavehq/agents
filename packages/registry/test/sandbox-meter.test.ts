import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SANDBOX_SECOND_PRICE } from "@gateweave/agents-model";
import { describe, expect, it, vi } from "vitest";
import type { SandboxMeterDO } from "../src";

// Each test has a meter of its own; the deployment has one.
const meter = () => env.SANDBOX_METER.getByName(crypto.randomUUID());

describe("the sandbox meter", () => {
	it("adds up each workspace's latest figure for the month, priced by the second", async () => {
		const stub = meter();
		expect((await stub.record("2026-10", "ws-1", 100, null)).spent).toBeCloseTo(
			100 * SANDBOX_SECOND_PRICE,
			12,
		);
		expect((await stub.record("2026-10", "ws-2", 50, null)).spent).toBeCloseTo(
			150 * SANDBOX_SECOND_PRICE,
			12,
		);
		expect((await stub.record("2026-10", "ws-1", 300, null)).spent).toBeCloseTo(
			350 * SANDBOX_SECOND_PRICE,
			12,
		);
		// A report that arrives late does not take back time a later one counted.
		expect((await stub.record("2026-10", "ws-1", 200, null)).spent).toBeCloseTo(
			350 * SANDBOX_SECOND_PRICE,
			12,
		);
		// A month starts from nothing.
		expect((await stub.record("2026-11", "ws-1", 10, null)).spent).toBeCloseTo(
			10 * SANDBOX_SECOND_PRICE,
			12,
		);
	});

	it("passes each share of the budget once a month, whichever workspace reaches it", async () => {
		const stub = meter();
		const budget = 1000 * SANDBOX_SECOND_PRICE;
		expect((await stub.record("2026-10", "ws-1", 700, budget)).passed).toEqual([]);
		expect((await stub.record("2026-10", "ws-1", 800, budget)).passed).toEqual([80]);
		expect((await stub.record("2026-10", "ws-2", 100, budget)).passed).toEqual([]);
		expect((await stub.record("2026-10", "ws-2", 250, budget)).passed).toEqual([100]);
		expect((await stub.record("2026-10", "ws-1", 2000, budget)).passed).toEqual([]);
		// A month that starts past the budget hears of both at once.
		expect((await stub.record("2026-11", "ws-1", 2000, budget)).passed).toEqual([80, 100]);
		// Without a budget, there is nothing to pass.
		expect((await stub.record("2026-12", "ws-1", 2000, null)).passed).toEqual([]);
	});

	it("admits exactly one of two workspaces competing for the last budget", async () => {
		const stub = meter();
		const budget = 300 * SANDBOX_SECOND_PRICE;
		const first = await stub.admit("2026-10", "ws-1", 0, "run-1", 300, budget);
		const second = await stub.admit("2026-10", "ws-2", 0, "run-2", 300, budget);
		expect(first.admitted).toBe(true);
		expect(second.admitted).toBe(false);
		expect(second.reservedSeconds).toBeGreaterThan(299);
	});

	it("holds time a running reservation has not reported yet, without decaying it away", async () => {
		const stub = meter();
		const start = Date.UTC(2030, 2, 10);
		const clock = vi.spyOn(Date, "now").mockReturnValue(start);
		try {
			const budget = 300 * SANDBOX_SECOND_PRICE;
			expect((await stub.admit("2030-03", "ws-1", 0, "run-1", 300, budget)).admitted).toBe(true);
			clock.mockReturnValue(start + 100_000);
			// No report has moved those hundred seconds into measured usage, so the reservation still
			// covers them: another workspace cannot spend them.
			expect((await stub.admit("2030-03", "ws-2", 0, "run-2", 1, budget)).admitted).toBe(false);
		} finally {
			clock.mockRestore();
		}
	});

	it("moves reported running time out of a reservation instead of counting it twice", async () => {
		const stub = meter();
		const start = Date.UTC(2030, 3, 10);
		const clock = vi.spyOn(Date, "now").mockReturnValue(start);
		try {
			const budget = 310 * SANDBOX_SECOND_PRICE;
			expect((await stub.admit("2030-04", "ws-1", 0, "run-1", 300, budget)).admitted).toBe(true);
			clock.mockReturnValue(start + 100_000);
			// The workspace reports the first hundred seconds. Only the remaining two hundred of its
			// reservation stay outstanding, so the last ten seconds fit another turn.
			const next = await stub.admit("2030-04", "ws-1", 100, "run-2", 10, budget, {
				at: start + 100_000,
				secondsByRun: { "run-1": 100 },
			});
			expect(next.admitted).toBe(true);
			expect(next.reservedSeconds).toBe(210);
			expect((await stub.admit("2030-04", "ws-2", 0, "run-3", 1, budget)).admitted).toBe(false);
		} finally {
			clock.mockRestore();
		}
	});

	it("refuses even a zero reservation once measured usage reaches the budget", async () => {
		const stub = meter();
		const budget = 300 * SANDBOX_SECOND_PRICE;
		await stub.record("2030-05", "ws-1", 300, budget);
		expect((await stub.admit("2030-05", "ws-1", 300, "run-1", 0, budget)).admitted).toBe(false);
	});

	it("keeps an outstanding reservation when a usage report does not advance", async () => {
		const stub = meter();
		const start = Date.UTC(2030, 5, 10);
		const clock = vi.spyOn(Date, "now").mockReturnValue(start);
		try {
			const admitted = await stub.admit("2030-06", "ws-1", 50, "run-1", 300, null);
			clock.mockReturnValue(start + 100_000);
			const report = await stub.record("2030-06", "ws-1", 50, null);
			expect(report.spent).toBe(admitted.spent);
			expect(report.reservedSeconds).toBe(admitted.reservedSeconds);
			const unrelatedUsage = await stub.record("2030-06", "ws-1", 150, null, {
				at: start + 100_000,
				secondsByRun: {},
			});
			expect(unrelatedUsage.reservedSeconds).toBe(admitted.reservedSeconds);
			const stale = await stub.record("2030-06", "ws-1", 150, null, {
				at: start + 80_000,
				secondsByRun: { "run-1": 80 },
			});
			expect(stale.reservedSeconds).toBe(admitted.reservedSeconds);
		} finally {
			clock.mockRestore();
		}
	});

	it("does not reserve twice when an admission is retried, and settles it once", async () => {
		const stub = meter();
		const budget = 300 * SANDBOX_SECOND_PRICE;
		expect((await stub.admit("2026-10", "ws-1", 0, "run-1", 300, budget)).admitted).toBe(true);
		const retry = await stub.admit("2026-10", "ws-1", 0, "run-1", 300, budget);
		expect(retry.admitted).toBe(true);
		expect(retry.reservedSeconds).toBeLessThan(301);
		expect((await stub.admit("2026-10", "ws-2", 0, "run-2", 300, budget)).admitted).toBe(false);

		const settled = await stub.settle("2026-10", "ws-1", 100, "run-1", budget);
		expect(settled.spent).toBeCloseTo(100 * SANDBOX_SECOND_PRICE, 12);
		expect(settled.reservedSeconds).toBe(0);
		// A repeated settlement updates nothing twice, and the budget the run used is not also
		// held as outstanding reservation.
		expect((await stub.settle("2026-10", "ws-1", 100, "run-1", budget)).spent).toBeCloseTo(
			100 * SANDBOX_SECOND_PRICE,
			12,
		);
	});

	it("keeps another turn's reservation separate from usage one turn settles", async () => {
		const stub = meter();
		const budget = 500 * SANDBOX_SECOND_PRICE;
		expect((await stub.admit("2026-10", "ws-1", 0, "run-1", 100, budget)).admitted).toBe(true);
		expect((await stub.admit("2026-10", "ws-2", 0, "run-2", 100, budget)).admitted).toBe(true);
		const settled = await stub.settle("2026-10", "ws-1", 80, "run-1", budget);
		expect(settled.spent).toBeCloseTo(80 * SANDBOX_SECOND_PRICE, 12);
		// A report from the first workspace cannot release any of the second workspace's hold.
		expect(settled.reservedSeconds).toBe(100);
	});

	it("settles a replay in the month it began in without charging the next month", async () => {
		const stub = meter();
		const budget = 300 * SANDBOX_SECOND_PRICE;
		expect((await stub.admit("2026-12", "ws-1", 0, "run-1", 300, budget)).admitted).toBe(true);
		const settled = await stub.settle("2026-12", "ws-1", 120, "run-1", budget);
		expect(settled.spent).toBeCloseTo(120 * SANDBOX_SECOND_PRICE, 12);
		expect(settled.reservedSeconds).toBe(0);
		const january = await stub.admit("2027-01", "ws-1", 0, "run-2", 300, budget);
		expect(january.admitted).toBe(true);
		expect(january.spent).toBe(0);
	});

	it("takes only figures", async () => {
		await runInDurableObject(meter(), (instance: SandboxMeterDO) => {
			expect(() => instance.record("October", "ws-1", 1, null)).toThrow();
			expect(() => instance.record("2026-10", "ws-1", -1, null)).toThrow();
			expect(() => instance.record("2026-10", "ws-1", Number.NaN, null)).toThrow();
			expect(() => instance.record("2026-10", "", 1, null)).toThrow();
			expect(instance.record("2026-10", "ws-1", 0, null).spent).toBe(0);
		});
	});
});
