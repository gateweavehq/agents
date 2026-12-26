/**
 * What `opencode run --format json` might print as events. What zod kept of each, and in what key
 * order, was recorded on the parent of the commit that moved these readers to Valibot (AGT-391) in
 * opencode-events.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];

/** The good value, each pool item at its key, each key left out, a key not named, other values. */
function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	for (const key of Object.keys(good)) {
		const { [key]: _, ...rest } = good;
		out.push(rest);
	}
	out.push({ ...good, extra: 1 }, ...OTHER, "x", [good]);
	return out;
}

const time = { start: 1, end: 2 };
const done = { status: "completed", input: { path: "a" }, output: "ok", time, title: "Read" };
const failed = { status: "error", input: { path: "a" }, error: "no", time };
const part = { id: "p", callID: "c-1", tool: "read", state: done, sessionID: "s" };

export const OPENCODE_INPUTS = {
	stepStart: cases(
		{ type: "step_start", part: { id: "p" } },
		{ type: ["step_start", "step_finish", null] },
	),
	stepFinish: cases(
		{ type: "step_finish", part: { reason: "stop", tokens: { input: 1 } } },
		{
			type: ["step_finish", "step_start"],
			part: [
				{ reason: "tool-calls" },
				{ reason: "" },
				{ reason: null },
				{ reason: undefined },
				{},
				{ reason: 5 },
				null,
				"x",
			],
		},
	),
	textEvent: cases(
		{ type: "text", part: { text: "hello", id: "p" } },
		{
			type: ["text", "reasoning"],
			part: [{ text: "" }, { text: 5 }, {}, { text: null }, null, "x"],
		},
	),
	toolUse: [
		...cases(
			{ type: "tool_use", part },
			{
				type: ["tool_use", "tool"],
				part: [
					{ ...part, state: failed },
					{ ...part, state: { ...done, status: "running" } },
					{ ...part, state: { ...done, status: "pending" } },
					{ ...part, state: { ...done, output: 5 } },
					{ ...part, state: { ...failed, error: 5 } },
					{ ...part, state: { ...failed, output: "ok" } },
					{ ...part, state: { ...done, error: "no" } },
					{ ...part, state: { status: "completed", output: "ok", time } },
					{ ...part, state: { ...done, input: undefined } },
					{ ...part, state: { ...done, input: null } },
					{ ...part, state: { ...done, time: { start: 1 } } },
					{ ...part, state: { ...done, time: { start: 1, end: Number.NaN } } },
					{ ...part, state: { ...done, time: { start: 1, end: Number.POSITIVE_INFINITY } } },
					{ ...part, state: { status: "completed", input: {}, time } },
					{ ...part, state: { ...done, time: { start: 1, end: 2, compacted: 3 } } },
					{ ...part, state: { ...done, time: null } },
					{ ...part, state: { ...done, status: undefined } },
					{ ...part, state: { ...done, status: 5 } },
					{ ...part, state: null },
					{ ...part, state: "x" },
					{ ...part, callID: 5 },
					{ ...part, tool: null },
					{ state: done },
					null,
				],
			},
		),
	],
	errorEvent: cases(
		{
			type: "error",
			error: {
				name: "APIError",
				data: { message: "bad", statusCode: 401, responseBody: "{}", isRetryable: false },
			},
			sessionID: "s",
		},
		{
			type: ["error", "Error"],
			error: [
				{},
				{ name: "UnknownError" },
				{ name: 5 },
				{ name: null },
				{ name: "x", data: undefined },
				{ name: "x", data: null },
				{ name: "x", data: {} },
				{ name: "x", data: { message: 5 } },
				{ name: "x", data: { statusCode: "401" } },
				{ name: "x", data: { statusCode: Number.NaN } },
				{ name: "x", data: { responseBody: null } },
				{ name: "x", data: { message: undefined, other: { deep: [1] } } },
				{ name: "x", data: "x" },
				{ name: "x", extra: 1 },
				null,
				"x",
			],
		},
	),
} satisfies Record<string, readonly unknown[]>;

export type OpenCodeInput = keyof typeof OPENCODE_INPUTS;
