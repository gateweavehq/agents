/**
 * What registries might hand the deployment's sandbox meter: months, readings, admissions,
 * settlements and releases. What zod kept of each, or the error it threw, was recorded on the parent
 * of the commit that moved these readers to Valibot (AGT-391) in meter-inputs.cases.json, in this
 * order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const EMOJI = "\u{1F600}";

function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	out.push({ ...good, extra: 1 }, ...OTHER);
	return out;
}

const MONTHS: readonly unknown[] = [
	"2026-12",
	"0000-00",
	"2026-1",
	"26-12",
	"2026-12-01",
	"2026/12",
	" 2026-12",
	"2026-12\n",
	"",
	202612,
];
const NAMES: readonly unknown[] = [
	"w",
	"",
	"x".repeat(100),
	"x".repeat(101),
	EMOJI.repeat(50),
	EMOJI.repeat(51),
	5,
	null,
	undefined,
];
const SECONDS: readonly unknown[] = [
	0,
	1.5,
	-0,
	-1,
	Number.MAX_VALUE,
	Number.NaN,
	Number.POSITIVE_INFINITY,
	"1",
	null,
	undefined,
];
const measurement = { at: 1, secondsByRun: { r1: 2.5, r2: 0 } };
const MEASUREMENTS: readonly unknown[] = [
	undefined,
	null,
	{ at: 0, secondsByRun: {} },
	{ at: -1, secondsByRun: {} },
	{ at: 1.5, secondsByRun: {} },
	{ at: Number.MAX_SAFE_INTEGER + 1, secondsByRun: {} },
	{ at: 1 },
	{ secondsByRun: {} },
	{ at: 1, secondsByRun: { "": 1 } },
	{ at: 1, secondsByRun: { ["x".repeat(101)]: 1 } },
	{ at: 1, secondsByRun: { r: -1 } },
	{ at: 1, secondsByRun: { r: Number.POSITIVE_INFINITY } },
	{ at: 1, secondsByRun: { r: "1" } },
	{ at: 1, secondsByRun: [] },
	{ at: 1, secondsByRun: { r: 1 }, extra: 1 },
	"x",
];
const reading = { month: "2026-12", workspace: "w", seconds: 10, budget: 100, measurement };
const readingPools = {
	month: MONTHS,
	workspace: NAMES,
	seconds: SECONDS,
	budget: SECONDS,
	measurement: MEASUREMENTS,
};

export const METER_INPUTS = {
	monthName: [...MONTHS, ...OTHER],
	reading: cases(reading, readingPools),
	admission: cases(
		{ ...reading, key: "run", reserveSeconds: 60 },
		{ ...readingPools, key: NAMES, reserveSeconds: SECONDS },
	),
	settlement: cases({ key: "run", ...reading }, { ...readingPools, key: NAMES }),
	release: cases(
		{ month: "2026-12", workspace: "w", key: "run" },
		{ month: MONTHS, workspace: NAMES, key: NAMES },
	),
} satisfies Record<string, readonly unknown[]>;

export type MeterInput = keyof typeof METER_INPUTS;
