/**
 * What Claude Code might print as stream-json events and content blocks. What zod kept of each, and
 * in what key order, was recorded on the parent of the commit that moved these readers to Valibot
 * (AGT-391) in claude-code-events.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const TEXT: readonly unknown[] = ["", "x", 5, null, undefined, {}];
const MAYBE_TEXT: readonly unknown[] = ["", "toolu_1", null, undefined, 5, {}];
const FLAG: readonly unknown[] = [true, false, undefined, null, "true", 0];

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

const message = {
	id: "msg_1",
	model: "claude",
	content: [{ type: "text", text: "hi" }],
	role: "assistant",
};

export const CLAUDE_CODE_INPUTS = {
	assistantEvent: cases(
		{ type: "assistant", parent_tool_use_id: null, error: "rate_limit", message, session_id: "s" },
		{
			type: ["assistant", "user", null],
			parent_tool_use_id: MAYBE_TEXT,
			error: TEXT,
			message: [
				{ id: "m", content: [] },
				{ id: "m", model: undefined, content: [] },
				{ id: "m", model: 5, content: [] },
				{ id: "m", model: null, content: [] },
				{ id: 5, content: [] },
				{ id: "m", content: "x" },
				{ id: "m", content: [1, null, { a: 1 }] },
				{ model: "x", content: [] },
				{ id: "m" },
				null,
				"x",
			],
		},
	),
	userEvent: cases(
		{
			type: "user",
			parent_tool_use_id: "toolu_1",
			message: { role: "user", content: [{ type: "tool_result" }] },
		},
		{
			type: ["user", "assistant"],
			parent_tool_use_id: MAYBE_TEXT,
			message: [
				{ content: "plain" },
				{ content: "" },
				{ content: [] },
				{ content: 5 },
				{ content: null },
				{ content: undefined },
				{ content: { a: 1 } },
				{},
				null,
			],
		},
	),
	resultEvent: cases(
		{
			type: "result",
			subtype: "success",
			is_error: false,
			num_turns: 3,
			errors: ["a"],
			total_cost_usd: 0.1,
		},
		{
			type: ["result", "results"],
			subtype: TEXT,
			is_error: FLAG,
			num_turns: [0, -1, 1.5, undefined, null, Number.NaN, Number.POSITIVE_INFINITY, "3"],
			errors: [[], ["a", "b"], [5], [null], undefined, null, "a"],
		},
	),
	textBlock: cases(
		{ type: "text", text: "hello", citations: [] },
		{ type: ["text", "thinking"], text: TEXT },
	),
	toolUseBlock: cases(
		{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "a.ts" } },
		{
			type: ["tool_use", "server_tool_use"],
			id: TEXT,
			name: TEXT,
			input: [undefined, null, "x", 5, [], { nested: { a: [1] } }],
		},
	),
	toolResultBlock: cases(
		{
			type: "tool_result",
			tool_use_id: "toolu_1",
			is_error: false,
			content: [{ type: "text", text: "ok" }],
		},
		{
			type: ["tool_result", "tool_use"],
			tool_use_id: TEXT,
			is_error: FLAG,
			content: [undefined, null, "plain", 5, [], [{ type: "image" }], { a: 1 }],
		},
	),
} satisfies Record<string, readonly unknown[]>;

export type ClaudeCodeInput = keyof typeof CLAUDE_CODE_INPUTS;
