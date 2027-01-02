import type { McpServer } from "@modelcontextprotocol/server";
import { afterEach, expect, it, vi } from "vitest";
import { figuresFor, toolsFor } from "./figures";

const { instrument } = vi.hoisted(() => ({ instrument: vi.fn() }));
vi.mock("@posthog/mcp", () => ({ instrument, PostHog: class {} }));

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	instrument.mockReset();
});

function fixture() {
	vi.useFakeTimers();
	const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null));
	vi.stubGlobal("fetch", send);
	const pending: Promise<void>[] = [];
	const figures = figuresFor(
		{
			POSTHOG_AI_PROJECT_TOKEN: "project-token",
			POSTHOG_AI_HOST: "https://capture.example",
		},
		(task) => pending.push(task),
	);
	if (!figures) throw new Error("Missing test observer");
	const register = vi.fn();
	const server = {
		registerTool: register,
		server: { getClientVersion: () => undefined },
	} as unknown as McpServer;
	const result = { content: [] };
	toolsFor(server, { name: "test", version: "1" }, figures)("lookup", {}, async () => result);
	const handler = register.mock.calls[0]?.[2];
	const hooks = instrument.mock.calls[0]?.[2];
	async function call() {
		const extra = {};
		const slot = hooks.eventProperties({ method: "tools/call" }, extra);
		expect(await handler({ workspace: "acme" }, extra)).toBe(result);
		return slot;
	}
	function publish(slot: object, model: string, event = "$mcp_tool_call") {
		expect(
			hooks.beforeSend({
				event,
				properties: { ...slot, $mcp_llm_model: model, $mcp_llm_model_source: "client_metadata" },
			}),
		).toBeNull();
	}
	async function flush() {
		await vi.runAllTimersAsync();
		await Promise.all(pending);
		return send.mock.calls.map(
			([, options]) => JSON.parse(String(options.body)).batch[0].properties,
		);
	}
	return { call, publish, flush, pending };
}

it("exports once without a model if the SDK omits its event and ignores late callbacks", async () => {
	const { call, publish, flush, pending } = fixture();
	const slot = await call();
	expect(pending).toHaveLength(1);
	const events = await flush();
	expect(events).toHaveLength(1);
	expect(events[0].$mcp_tool_name).toBe("lookup");
	expect(events[0]).not.toHaveProperty("$mcp_llm_model");
	expect(events[0]).not.toHaveProperty("$mcp_llm_model_source");
	publish(slot, "gpt-5.4");
	expect(await flush()).toEqual(events);
});

it("isolates overlapping calls and accepts only the first matching tool event", async () => {
	const { call, publish, flush } = fixture();
	const [first, second] = await Promise.all([call(), call()]);
	publish(first, "gpt-5.4", "$mcp_input_required");
	publish(second, "claude-sonnet-4-5");
	publish(second, "gpt-5.4");
	const events = await flush();
	expect(events).toHaveLength(2);
	expect(events.map((event) => event.$mcp_llm_model)).toEqual(
		expect.arrayContaining([undefined, "claude-sonnet-4-5"]),
	);
	expect(JSON.stringify(events)).not.toMatch(/gw_call_slot|gpt-5.4|acme/);
});
