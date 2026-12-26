/**
 * What the codex CLI might print as JSON events and items. What zod kept of each, and in what key
 * order, was recorded on the parent of the commit that moved these readers to Valibot (AGT-391) in
 * codex-events.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const TEXT: readonly unknown[] = ["", "x", 5, null, undefined, {}];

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

const call = {
	type: "mcp_tool_call",
	server: "gateweave",
	tool: "read_file",
	arguments: { path: "a.ts" },
	result: { content: [{ type: "text", text: "ok" }] },
	error: null,
	status: "completed",
};

export const CODEX_INPUTS = {
	turnCompleted: cases(
		{ type: "turn.completed", usage: { input_tokens: 3 } },
		{ type: ["turn.completed", "turn.failed", "", null] },
	),
	turnFailed: cases(
		{ type: "turn.failed", error: { message: "boom" } },
		{
			type: ["turn.failed", "turn.completed"],
			error: [{ message: "" }, { message: 5 }, {}, { message: "x", code: 1 }, null, "x"],
		},
	),
	errorEvent: cases(
		{ type: "error", message: "lost" },
		{ type: ["error", "Error"], message: TEXT },
	),
	itemEvent: cases(
		{ type: "item.started", item: { id: "i-1", type: "agent_message", text: "hi" } },
		{
			type: ["item.started", "item.updated", "item.completed", "item.deleted", null],
			item: [{ id: "i-1" }, { id: 5 }, {}, { id: "i-1", nested: { a: [1] } }, null, "x"],
		},
	),
	agentMessage: cases(
		{ type: "agent_message", text: "hello", id: "i-1" },
		{ type: ["agent_message", "reasoning"], text: TEXT },
	),
	commandExecution: cases(
		{
			type: "command_execution",
			command: "ls",
			aggregated_output: "a\nb",
			exit_code: 0,
			status: "completed",
		},
		{
			type: ["command_execution", "file_change"],
			command: TEXT,
			aggregated_output: TEXT,
			exit_code: [0, 1, -1, 1.5, null, undefined, Number.POSITIVE_INFINITY, Number.NaN, "0"],
			status: TEXT,
		},
	),
	fileChange: cases(
		{ type: "file_change", changes: [{ path: "a.ts", kind: "update" }], status: "completed" },
		{
			type: ["file_change", "command_execution"],
			changes: [
				[],
				[{ path: "a" }],
				[{ path: "a", kind: 5 }],
				[{ path: "a", kind: "add", extra: 1 }],
				[null],
				"x",
				null,
			],
			status: TEXT,
		},
	),
	mcpToolCall: cases(call, {
		type: ["mcp_tool_call", "tool"],
		server: TEXT,
		tool: TEXT,
		arguments: [undefined, null, "x", 5, [], { nested: true }],
		result: [
			null,
			undefined,
			{ content: [] },
			{ content: "x" },
			{ content: [1, null] },
			{ content: [], extra: 1 },
			{},
			"x",
		],
		error: [null, undefined, { message: "no" }, { message: 5 }, {}, "x"],
		status: TEXT,
	}),
	errorItem: cases(
		{ type: "error", message: "lost" },
		{ type: ["error", "agent_message"], message: TEXT },
	),
} satisfies Record<string, readonly unknown[]>;

export type CodexInput = keyof typeof CODEX_INPUTS;
