/**
 * What a provider's answer might hold, and what the Worker might send as a metered request. What
 * zod made of each (its problems, or the value kept) was recorded on the parent of the commit that
 * moved meter.ts to Valibot (AGT-391) in meter-schemas.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const COUNTS: readonly unknown[] = [
	0,
	1,
	-1,
	1.5,
	-0,
	1e12,
	1e12 + 1,
	Number.POSITIVE_INFINITY,
	"1",
	...OTHER,
];
const REPORTED: readonly unknown[] = [
	0,
	12,
	-3,
	1.5,
	1e20,
	Number.POSITIVE_INFINITY,
	"12",
	...OTHER,
];
const TEXTS: readonly unknown[] = ["", "x", "claude-sonnet-5-5", 5, ...OTHER];
const text = (n: number) => "a".repeat(n);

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

const tokens = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0 };
const usage = {
	input_tokens: 100,
	output_tokens: 20,
	cache_creation_input_tokens: 50,
	cache_read_input_tokens: 1000,
};
const USAGES: readonly unknown[] = [
	usage,
	{},
	{ input_tokens: null },
	{ input_tokens: "1" },
	{ output_tokens: -1, extra: true },
	...REPORTED.map((input_tokens) => ({ input_tokens })),
	...OTHER,
];
const openAIUsage = {
	input_tokens: 30,
	input_tokens_details: { cached_tokens: 10 },
	output_tokens: 5,
};
const openAIResponse = {
	model: "gpt-5",
	status: "completed",
	output: [{ type: "function_call", name: "x", arguments: "{}" }, { type: "message" }],
	usage: openAIUsage,
	error: null,
	incomplete_details: null,
};
const openAIPools: Record<string, readonly unknown[]> = {
	model: TEXTS,
	status: ["completed", "incomplete", "failed", "", 5, null],
	output: [
		[],
		[{ type: "message", content: [{ type: "output_text", text: "hi" }] }],
		[{ type: 5 }],
		[{}],
		[null],
		"x",
		null,
	],
	usage: [
		openAIUsage,
		null,
		{},
		{ input_tokens_details: null },
		{ input_tokens_details: { cached_tokens: "1" } },
		{ input_tokens: Number.NaN },
		"x",
	],
	error: [null, { code: "rate_limit" }, { code: null }, { code: 5 }, {}, "x"],
	incomplete_details: [null, { reason: "max_output_tokens" }, { reason: 5 }, "x"],
};

export const SCHEMA_CASES = {
	meteredRequest: cases(
		{
			model: "claude-sonnet-5-5",
			tokens,
			finishReason: "stop",
			firstTokenMs: 120,
			gatewayLogId: "log-1",
			error: null,
		},
		{
			model: [null, "", text(200), text(201), ...OTHER],
			tokens: [
				tokens,
				...COUNTS.map((input) => ({ ...tokens, input })),
				...COUNTS.map((cacheWrite) => ({ ...tokens, cacheWrite })),
				{ input: 1, output: 1 },
				...OTHER,
			],
			finishReason: [null, "", text(40), text(41), ...OTHER],
			firstTokenMs: [null, ...COUNTS],
			gatewayLogId: [null, "", text(200), text(201), ...OTHER],
			error: [null, "", text(500), text(501), ...OTHER],
		},
	),
	anthropicEvent: [
		...cases(
			{ type: "message_start", message: { model: "claude-sonnet-5-5", usage } },
			{
				type: ["message_start", "message_stop", "ping", "", ...OTHER],
				message: [
					{},
					{ model: 5 },
					{ usage: null },
					...USAGES.map((each) => ({ usage: each })),
					...OTHER,
				],
			},
		),
		...cases(
			{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage },
			{
				delta: [{}, { stop_reason: null }, { stop_reason: 5 }, null, "x"],
				usage: USAGES,
			},
		),
		...cases(
			{ type: "message", model: "claude-haiku-5-5", stop_reason: "tool_use", usage },
			{ model: TEXTS, stop_reason: [null, "max_tokens", 5, ...OTHER], usage: USAGES },
		),
		...cases(
			{ type: "error", error: { type: "overloaded_error", message: "x" } },
			{ error: [{}, { type: 5 }, null, ...OTHER] },
		),
		{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } },
	],
	openAIEvent: [
		...cases(
			{ type: "response.completed", response: openAIResponse },
			{
				type: [
					"response.completed",
					"response.incomplete",
					"response.failed",
					"response.created",
					"",
					...OTHER,
				],
				response: [
					...Object.entries(openAIPools).flatMap(([key, pool]) =>
						pool.map((item) => ({ ...openAIResponse, [key]: item })),
					),
					...OTHER,
				],
			},
		),
		...cases({ type: "error", code: "server_error", message: "x" }, { code: [null, 5, ...OTHER] }),
		...cases(
			{ object: "response", ...openAIResponse },
			{ object: ["response", "chat", ...OTHER], ...openAIPools },
		),
		{ type: "response.output_text.delta", delta: "hi" },
	],
	googleChunk: cases(
		{
			modelVersion: "gemini-3-pro",
			candidates: [
				{
					finishReason: "STOP",
					content: { parts: [{ text: "hi" }, { functionCall: { name: "x" } }] },
				},
			],
			usageMetadata: {
				promptTokenCount: 10,
				candidatesTokenCount: 3,
				cachedContentTokenCount: 2,
				thoughtsTokenCount: 1,
			},
		},
		{
			modelVersion: TEXTS,
			candidates: [
				[],
				[{}],
				[{ finishReason: 5 }],
				[{ content: null }],
				[{ content: { parts: null } }],
				[{ content: { parts: [5] } }],
				[{ content: { parts: [{ text: "a", extra: [1] }] } }],
				[null],
				...OTHER,
			],
			usageMetadata: [
				{},
				{ promptTokenCount: null },
				...REPORTED.map((promptTokenCount) => ({ promptTokenCount })),
				null,
				...OTHER,
			],
			error: [{}, { status: "RESOURCE_EXHAUSTED" }, { status: 5 }, null, ...OTHER],
		},
	),
} satisfies Record<string, unknown[]>;

export type SchemaName = keyof typeof SCHEMA_CASES;
