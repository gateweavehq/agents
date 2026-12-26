/**
 * What the runtime reports about a run (how its trace export went, its gateway MCP calls, how it
 * ended) and how the Runs pages ask for a page of runs or calls. What zod made of each (its
 * problems, or the value kept) was recorded on the parent of the commit that added this file
 * (AGT-391) in runs.cases.json, in this order. The web forms reuse these.
 */
import { RUN_STATUSES, TOOL_CALL_STATUSES } from "../src/vocabulary";

const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const text = (n: number, char = "a") => char.repeat(n);
const around = (n: number) => [text(n - 1), text(n), text(n + 1)];
/** Texts of 0, 1 and around `most` characters, a padded one, and values of another type. */
export const sized = (most: number): unknown[] => ["", "x", "  x  ", ...around(most), ...OTHER];
const MAX = Number.MAX_SAFE_INTEGER;

/** Whole numbers from `least` to `most`, around both, and numbers that are not whole or finite. */
export const counts = (least: number, most: number): unknown[] => [
	least,
	least - 1,
	least + 1,
	most,
	most + 1,
	1.5,
	2 ** 53,
	Number.POSITIVE_INFINITY,
	Number.NEGATIVE_INFINITY,
	"1",
	...OTHER,
];
export const MOMENTS: readonly unknown[] = [
	Date.UTC(2026, 11, 26),
	1,
	0,
	-1,
	1.5,
	MAX,
	2 ** 53,
	"1",
	...OTHER,
];
export const STATUSES: readonly unknown[] = [...TOOL_CALL_STATUSES, "OK", "", ...OTHER];
export const SEARCHES: readonly unknown[] = [
	"github",
	"",
	"  padded  ",
	` ${text(200)} `,
	...around(200),
	...OTHER,
];

/** Each pool item in an otherwise good value, each key left out, a key not named, then the whole value replaced. */
function cases(
	good: () => Record<string, unknown>,
	pools: Record<string, readonly unknown[]>,
): unknown[] {
	const out: unknown[] = [good()];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good(), [key]: item });
	}
	for (const key of Object.keys(good())) {
		const value: Record<string, unknown> = good();
		delete value[key];
		out.push(value);
	}
	out.push({ ...good(), extra: "kept out" });
	out.push(...OTHER);
	return out;
}

export function exports(): unknown[] {
	return [
		{ ok: true },
		{ ok: true, error: "kept out" },
		{ ok: false, error: "Refused" },
		...sized(500).map((error) => ({ ok: false, error })),
		{ ok: false },
		{ ok: "true" },
		{ ok: 1 },
		{ ok: null },
		{},
		{ error: "Refused" },
		...OTHER,
	];
}

export function refusals(): unknown[] {
	const good = () => ({ total: 3, email: 1, url: 1, ip: 1 });
	return cases(good, {
		total: counts(0, 1_000_000),
		email: counts(0, 1_000_000),
		url: [-1, 1_000_001],
		ip: ["1", null],
	});
}

const call = (extra: Record<string, unknown> = {}) => ({
	id: "span-1",
	server: "github",
	tool: "list_issues",
	step: 0,
	status: "ok",
	startedAt: 1000,
	endedAt: 1200,
	inputBytes: 10,
	outputBytes: 200,
	...extra,
});
export function calls(): unknown[] {
	const out = cases(call, {
		id: sized(64),
		server: sized(200),
		tool: sized(200),
		step: counts(0, 10_000),
		status: STATUSES,
		startedAt: MOMENTS,
		endedAt: MOMENTS,
		inputBytes: counts(0, MAX),
		outputBytes: counts(0, MAX),
		ruleId: sized(64),
		ruleEffect: ["refuse", "allow", "deny", "", ...OTHER],
	});
	out.push(call({ ruleId: "r-1", ruleEffect: "refuse" }));
	out.push(call({ ruleId: undefined, ruleEffect: undefined }));
	return out;
}

export function batches(): unknown[] {
	const many = (n: number) => Array.from({ length: n }, (_, i) => call({ id: `span-${i}` }));
	return [
		[],
		[call()],
		many(100),
		many(101),
		[call(), call({ step: -1 })],
		[call(), null],
		call(),
		...OTHER,
	];
}

const finish = (extra: Record<string, unknown> = {}) => ({
	status: "succeeded",
	error: null,
	steps: 3,
	inputTokens: 1000,
	outputTokens: 200,
	cachedInputTokens: 0,
	cost: 1500,
	endedAt: 5000,
	...extra,
});
export function finishes(): unknown[] {
	return cases(finish, {
		status: [...RUN_STATUSES, "Running", "", ...OTHER],
		error: ["Ran out of time", "", ...around(500), ...OTHER],
		steps: counts(0, 10_000),
		inputTokens: counts(0, MAX),
		outputTokens: [-1, MAX + 2],
		cachedInputTokens: [1.5, "0"],
		cost: counts(0, MAX),
		endedAt: MOMENTS,
	});
}

const cursor = () => ({ startedAt: 1000, id: "r-1" });
export function cursors(): unknown[] {
	return cases(cursor, { startedAt: MOMENTS, id: sized(64) });
}

export function filters(): unknown[] {
	const out = cases(() => ({}), {
		search: SEARCHES,
		status: STATUSES,
		before: cursors(),
	});
	out.push({ search: "github", status: "error", before: cursor() });
	out.push({ search: text(201), status: "OK", before: { startedAt: 0, id: "" } });
	return out;
}

export type RunsCase = {
	schema: "export" | "refusals" | "call" | "batch" | "finish" | "cursor" | "filter";
	value: unknown;
};

export function runsCases(): RunsCase[] {
	const of = (schema: RunsCase["schema"], values: readonly unknown[]) =>
		values.map((value) => ({ schema, value }));
	return [
		...of("export", exports()),
		...of("refusals", refusals()),
		...of("call", calls()),
		...of("batch", batches()),
		...of("finish", finishes()),
		...of("cursor", cursors()),
		...of("filter", filters()),
	];
}
