import type { ModelSpan, RunSpan } from "@gateweave/agents-model";
import { afterEach, expect, it, vi } from "vitest";
import { exportAiFigures } from "../src/ai-figures";

const settings = {
	POSTHOG_AI_HOST: "https://capture.example",
	POSTHOG_AI_PROJECT_TOKEN: "project-token",
};
const call = {
	kind: "model",
	id: "private-span",
	step: 0,
	status: "ok",
	startedAt: 100,
	endedAt: 1350,
	model: "claude-sonnet-5-5",
	inputTokens: 27,
	outputTokens: 9,
	cachedInputTokens: 3,
	cost: 3750,
	finishReason: "stop",
	firstTokenMs: 200,
	gatewayLogId: "private-id",
	error: null,
} satisfies ModelSpan;

const tool = {
	kind: "tool",
	id: "private-tool",
	step: 0,
	status: "ok",
	startedAt: 1350,
	endedAt: 1400,
	server: "track",
	tool: "get_issue",
	inputBytes: 123,
	outputBytes: 456,
	error: null,
	ruleId: "private-rule",
	target: { kind: "url", host: "private-host" },
} as const;

function run(spans: RunSpan[], failed = false) {
	return { startedAt: 50, endedAt: 1600, failed, spans };
}

function background() {
	const pending: Promise<unknown>[] = [];
	return {
		waitUntil: (promise: Promise<unknown>) => {
			pending.push(promise);
		},
		pending,
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("does no work unless both the project token and an HTTPS origin are set", () => {
	const read = vi.fn(() => run([call]));
	const ctx = background();
	const send = vi.fn();
	vi.stubGlobal("fetch", send);
	for (const env of [
		{},
		{ ...settings, POSTHOG_AI_PROJECT_TOKEN: " " },
		{ ...settings, POSTHOG_DISABLED: "1" },
		...[
			"",
			"bad",
			"http://capture.example",
			"https://user@capture.example",
			"https://capture.example/private",
		].map((POSTHOG_AI_HOST) => ({ ...settings, POSTHOG_AI_HOST })),
	]) {
		exportAiFigures(env, ctx, read);
	}
	expect(ctx.pending).toHaveLength(0);
	expect(read).not.toHaveBeenCalled();
	expect(send).not.toHaveBeenCalled();
});

it("keeps the public demo inert even with both export settings", async () => {
	const read = vi.fn(() => run([call]));
	const ctx = background();
	const send = vi.fn(async () => new Response(null));
	vi.stubGlobal("fetch", send);
	const demo = { ...settings, AGENTS_DEMO: "1" };
	exportAiFigures(demo, ctx, read);
	await Promise.all(ctx.pending);
	expect(ctx.pending).toHaveLength(0);
	expect(read).not.toHaveBeenCalled();
	expect(send).not.toHaveBeenCalled();
});

it("sends one fixed set of figures per model call and no private text or durable identifiers", async () => {
	const secret = {
		name: "private-user",
		email: "private@example.test",
		workspace: "private-workspace",
		repository: "private-repo",
		prompt: "private-prompt",
		answer: "private-answer",
		tools: ["private-arguments"],
		futureField: "private-future",
		runId: "private-run",
	};
	const trace: RunSpan[] = [
		{ ...call, ...secret },
		{ ...tool, ...secret, server: "private-server", tool: "private-tool" },
		{ ...call, kind: "connect", server: "private-server", tools: null, startedAt: 0 },
		{
			...call,
			kind: "edge",
			edge: "ask",
			to: "private-member",
			childRunId: "private-child",
			endedAt: 9000,
		},
		{
			...call,
			...secret,
			step: 1,
			startedAt: 1400,
			endedAt: 1500,
			status: "error",
			error: "private-stack",
			model: "private-alias",
			finishReason: "private-reason",
			cost: null,
		},
	];
	// As Workers do: "error" is refused before anything is sent.
	const send = vi.fn(async (_url: URL, init: RequestInit) => {
		if (init.redirect === "error") throw new TypeError("Invalid redirect value.");
		return new Response(null, { status: 200 });
	});
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.stubGlobal("fetch", send);
	const ctx = background();
	exportAiFigures(settings, ctx, () => run(trace, true), "anthropic");
	expect(send).not.toHaveBeenCalled();
	await Promise.all(ctx.pending);
	expect(send).toHaveBeenCalledTimes(1);
	const [url, init] = send.mock.calls[0] ?? [];
	if (!url || !init) throw new Error("Missing capture request");
	expect(url.href).toBe("https://capture.example/batch/");
	expect(init).toMatchObject({ method: "POST", redirect: "manual" });
	expect(warn).not.toHaveBeenCalled();
	expect(JSON.stringify(send.mock.calls)).not.toContain("private");
	const { api_key, batch } = JSON.parse(String(init.body));
	expect(api_key).toBe("project-token");
	expect(batch).toHaveLength(4);
	const id = batch[0].properties.$ai_trace_id;
	expect(id).toMatch(/^[a-f0-9-]{36}$/);
	const base = {
		distinct_id: id,
		$process_person_profile: false,
		$ai_trace_id: id,
		$ai_session_id: null,
	};
	expect(batch[0]).toEqual({
		event: "$ai_trace",
		timestamp: "1970-01-01T00:00:00.050Z",
		properties: { ...base, $ai_latency: 1.55, $ai_is_error: true },
	});
	expect(batch[1]).toEqual({
		event: "$ai_generation",
		timestamp: "1970-01-01T00:00:00.100Z",
		properties: {
			...base,
			$ai_parent_id: id,
			$ai_span_id: expect.any(String),
			$ai_provider: "anthropic",
			$ai_model: "claude-sonnet-5-5",
			$ai_input_tokens: 27,
			$ai_output_tokens: 9,
			$ai_cache_read_input_tokens: 3,
			$ai_cache_reporting_exclusive: false,
			$ai_total_cost_usd: 0.00375,
			$ai_time_to_first_token: 0.2,
			$ai_latency: 1.25,
			$ai_is_error: false,
		},
	});
	expect(batch[2]).toEqual({
		event: "$ai_span",
		timestamp: "1970-01-01T00:00:01.350Z",
		properties: {
			...base,
			$ai_latency: 0.05,
			$ai_is_error: false,
			$ai_span_id: expect.any(String),
			$ai_parent_id: batch[1].properties.$ai_span_id,
			$ai_span_kind: "tool",
			$ai_span_name: "custom",
		},
	});
	expect(batch[3].timestamp).toBe("1970-01-01T00:00:01.400Z");
	expect(batch[3].properties).toMatchObject({
		$ai_trace_id: id,
		$ai_model: "unknown",
		$ai_is_error: true,
		$ai_error: "request_failed",
	});
	expect(batch[3].properties).not.toHaveProperty("$ai_total_cost_usd");
	expect(batch[3].properties.$ai_span_id).not.toBe(batch[1].properties.$ai_span_id);
	exportAiFigures(settings, ctx, () => run(trace, true), "private-provider");
	await Promise.all(ctx.pending);
	const second = JSON.parse(String(send.mock.calls[1]?.[1].body));
	expect(second.batch[0].properties.$ai_trace_id).not.toBe(id);
	expect(JSON.stringify(second)).not.toContain("private");
});

async function capture(spans: RunSpan[], failed = false) {
	const ctx = background();
	const send = vi.fn(async (_url: URL, init: RequestInit) => {
		if (init.redirect === "error") throw new TypeError("Invalid redirect value.");
		return new Response(null);
	});
	vi.stubGlobal("fetch", send);
	exportAiFigures(settings, ctx, () => run(spans, failed));
	await Promise.all(ctx.pending);
	return JSON.parse(String(send.mock.calls[0]?.[1].body)).batch;
}

it("reports the actual duration and outcome even when there are no visible calls", async () => {
	const batch = await capture([], true);
	expect(batch).toHaveLength(1);
	expect(batch[0]).toMatchObject({
		event: "$ai_trace",
		properties: { $ai_latency: 1.55, $ai_is_error: true, $ai_session_id: null },
	});
	expect(batch[0].properties).not.toHaveProperty("$ai_total_cost_usd");
});

it("counts costs once and tokens only on generations without tools", async () => {
	const batch = await capture([call, { ...call, step: 1, cost: 1250, firstTokenMs: null }]);
	expect(batch).toHaveLength(3);
	expect(batch[0].properties.$ai_is_error).toBe(false);
	expect(batch[0].properties).not.toHaveProperty("$ai_total_cost_usd");
	expect(batch[1].properties.$ai_total_cost_usd).toBe(0.00375);
	expect(batch[2].properties.$ai_total_cost_usd).toBe(0.00125);
	expect(batch[2].properties).not.toHaveProperty("$ai_time_to_first_token");
	let usd = 0;
	let input = 0;
	for (const { properties } of batch) {
		usd += properties.$ai_total_cost_usd ?? 0;
		input += properties.$ai_input_tokens ?? 0;
	}
	expect(usd).toBe(0.005);
	expect(input).toBe(54);
});

it("keeps a recovered tool error separate from the run outcome and names only built-in pairs", async () => {
	const [root, failed, otherServer, otherTool] = await capture([
		{ ...tool, status: "error", error: "private-error" },
		{ ...tool, server: "private" },
		{ ...tool, tool: "private" },
	]);
	expect(root.properties.$ai_is_error).toBe(false);
	expect(failed.properties).toMatchObject({
		$ai_is_error: true,
		$ai_parent_id: root.properties.$ai_trace_id,
		$ai_span_name: "track.get_issue",
	});
	expect(JSON.stringify(failed)).not.toContain("private");
	expect(otherServer.properties.$ai_span_name).toBe("custom");
	expect(otherTool.properties.$ai_span_name).toBe("custom");
});

it("bounds the background call and counts dropped events without logging the failure text", async () => {
	const ctx = background();
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const timeout = vi.spyOn(AbortSignal, "timeout");
	const send = vi
		.fn()
		.mockRejectedValueOnce(new Error("private-network"))
		.mockResolvedValueOnce(new Response("private-body", { status: 503 }));
	vi.stubGlobal("fetch", send);
	for (const spans of [[call], [call, call]]) {
		exportAiFigures(settings, ctx, () => run(spans));
		await Promise.all(ctx.pending);
	}
	expect(timeout).toHaveBeenCalledWith(2000);
	expect(send).toHaveBeenCalledTimes(2);
	for (const [index, [, init]] of send.mock.calls.entries()) {
		expect(init.signal).toBeInstanceOf(AbortSignal);
		expect(init.signal).toBe(timeout.mock.results[index]?.value);
	}
	expect(warn.mock.calls).toEqual([
		["PostHog AI export failed", { dropped: 2 }],
		["PostHog AI export failed", { dropped: 3 }],
	]);
});
