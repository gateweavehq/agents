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
	const read = vi.fn(() => [call]);
	const ctx = background();
	const send = vi.fn();
	vi.stubGlobal("fetch", send);
	for (const env of [
		{},
		{ ...settings, POSTHOG_AI_PROJECT_TOKEN: " " },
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
	const read = vi.fn(() => [call]);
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
		{ ...secret, kind: "tool", input: "private-tool" } as unknown as RunSpan,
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
	exportAiFigures(settings, ctx, () => trace, "anthropic");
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
	expect(batch).toHaveLength(2);
	const id = batch[0].properties.$ai_trace_id;
	expect(id).toMatch(/^[a-f0-9-]{36}$/);
	expect(batch[0]).toEqual({
		event: "$ai_generation",
		timestamp: "1970-01-01T00:00:00.100Z",
		properties: {
			distinct_id: id,
			$process_person_profile: false,
			$ai_trace_id: id,
			$ai_span_id: expect.any(String),
			$ai_provider: "anthropic",
			$ai_model: "claude-sonnet-5-5",
			$ai_input_tokens: 27,
			$ai_output_tokens: 9,
			$ai_total_cost_usd: 0.00375,
			$ai_latency: 1.25,
			$ai_is_error: false,
		},
	});
	expect(batch[1].timestamp).toBe("1970-01-01T00:00:01.400Z");
	expect(batch[1].properties).toMatchObject({
		$ai_trace_id: id,
		$ai_model: "unknown",
		$ai_is_error: true,
		$ai_error: "request_failed",
	});
	expect(batch[1].properties).not.toHaveProperty("$ai_total_cost_usd");
	expect(batch[1].properties.$ai_span_id).not.toBe(batch[0].properties.$ai_span_id);
	exportAiFigures(settings, ctx, () => trace, "private-provider");
	await Promise.all(ctx.pending);
	const second = JSON.parse(String(send.mock.calls[1]?.[1].body));
	expect(second.batch[0].properties.$ai_trace_id).not.toBe(id);
	expect(JSON.stringify(second)).not.toContain("private");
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
	for (const spans of [[], [call], [call, call]]) {
		exportAiFigures(settings, ctx, () => spans);
		await Promise.all(ctx.pending);
	}
	expect(timeout).toHaveBeenCalledWith(2000);
	expect(send).toHaveBeenCalledTimes(2);
	for (const [index, [, init]] of send.mock.calls.entries()) {
		expect(init.signal).toBeInstanceOf(AbortSignal);
		expect(init.signal).toBe(timeout.mock.results[index]?.value);
	}
	expect(warn.mock.calls).toEqual([
		["PostHog AI export failed", { dropped: 1 }],
		["PostHog AI export failed", { dropped: 2 }],
	]);
});
