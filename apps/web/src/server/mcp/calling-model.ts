import type { McpServer } from "@modelcontextprotocol/server";
import { instrument, type MCPAnalyticsModelSource, PostHog } from "@posthog/mcp";

export type CallingModel = {
	$mcp_llm_model: string;
	$mcp_llm_model_source: MCPAnalyticsModelSource;
};

export type ModelAttribution = Promise<CallingModel | undefined>;

// Clients can put a private deployment name in either field. Add only published IDs
// here. Matching a family pattern would also export invented versions and variants.
function aliases(prefix: string, names: string[]) {
	return names.flatMap((id) => [id, `${prefix}/${id}`]);
}

const publicModels = new Set([
	...aliases("openai", [
		"gpt-6.3-astra",
		"gpt-6.2-sol",
		"gpt-6.1-sol",
		"gpt-6.1-terra",
		"gpt-6-astra",
		"gpt-6-sol",
		"gpt-6-luna",
		"gpt-5.6-sol",
		"gpt-5.6-terra",
		"gpt-5.6-luna",
		"gpt-5.5",
		"gpt-5.5-pro",
		"gpt-5.4",
		"gpt-5.4-mini",
		"gpt-5.4-nano",
		"gpt-5.4-pro",
		"gpt-5.3-codex",
		"gpt-5.3-codex-spark",
		"gpt-5.2",
		"gpt-5.2-pro",
		"gpt-5.2-codex",
		"gpt-5.1",
		"gpt-5.1-codex",
		"gpt-5.1-codex-mini",
		"gpt-5.1-codex-max",
		"gpt-5",
		"gpt-5-mini",
		"gpt-5-nano",
		"gpt-5-pro",
		"gpt-5-codex",
		"codex-mini-latest",
		"gpt-4.1",
		"gpt-4.1-mini",
		"gpt-4.1-nano",
		"gpt-4o",
		"gpt-4o-mini",
		"gpt-4",
		"o1",
		"o1-mini",
		"o1-pro",
		"o3",
		"o3-mini",
		"o3-pro",
		"o4-mini",
	]),
	...aliases("anthropic", [
		"claude-fable-5-1",
		"claude-fable-5",
		"claude-opus-5-5",
		"claude-opus-5",
		"claude-opus-4-8",
		"claude-opus-4-7",
		"claude-opus-4-6",
		"claude-opus-4-5",
		"claude-opus-4-1",
		"claude-opus-4",
		"claude-sonnet-5-5",
		"claude-sonnet-5",
		"claude-sonnet-4-6",
		"claude-sonnet-4-5",
		"claude-sonnet-4",
		"claude-haiku-5-5",
		"claude-haiku-4-5",
	]),
	...aliases("google", [
		"gemini-4-argon",
		"gemini-3.8-flash",
		"gemini-3.6-flash",
		"gemini-3.5-flash-lite",
		"gemini-3.1-flash-lite",
		"gemini-3.1-pro-preview",
		"gemini-3-flash-preview",
		"gemini-3-pro-preview",
		"gemini-2.5-pro",
		"gemini-2.5-flash",
		"gemini-2.5-flash-lite",
		"gemini-2.0-flash",
		"gemini-2.0-flash-lite",
	]),
	...aliases("x-ai", ["grok-4.7", "grok-4.20", "grok-4", "grok-3", "grok-3-mini"]),
	...aliases("deepseek", [
		"deepseek-chat",
		"deepseek-reasoner",
		"deepseek-r1",
		"deepseek-v3",
		"deepseek-v3.1",
		"deepseek-v3.2",
		"deepseek-v4-pro",
		"deepseek-v4-flash",
		"deepseek-v4.1-flash",
	]),
]);

function callingModel(properties: Record<string, unknown>): CallingModel | undefined {
	const name = properties.$mcp_llm_model;
	const source = properties.$mcp_llm_model_source;
	if (source !== "client_metadata" && source !== "self_reported") return;
	if (typeof name !== "string" || name.length > 80) return;
	const model = name.toLowerCase().replace(/-20\d\d-?\d\d-?\d\d$/, "");
	// Google clients also use the Models API resource name.
	if (!publicModels.has(model.replace(/^models\/(?=gemini-)/, ""))) return;
	return { $mcp_llm_model: model, $mcp_llm_model_source: source };
}

// Only the existing allowlisted Worker sender may perform I/O. Never configure a second
// exporter. The SDK prepares the tool schemas and resolves model identity for each request.
let observer: PostHog | undefined;
export function observeModels(server: McpServer) {
	try {
		return attach(server);
	} catch {
		// A broken optional integration must never prevent tool registration.
		return () => undefined;
	}
}

function attach(server: McpServer) {
	const slots = new WeakMap<object, number>();
	const pending = new Map<number, (model?: CallingModel) => void>();
	let next = 0;
	// With @posthog/mcp 1.17.1 beforeSend still runs for a disabled client.
	// If that changes, keep the tool event and omit only its attribution.
	observer ??= new PostHog("local-observer", {
		disabled: true,
		disableRemoteConfig: true,
		flushInterval: 0,
	});
	instrument(server, observer, {
		captureModel: true,
		captureParameters: false,
		shouldRecordInputKey: () => false,
		captureResponses: false,
		captureErrorMessages: false,
		enableExceptionAutocapture: false,
		enableConversationId: false,
		context: false,
		reportMissing: false,
		collectFeedback: false,
		sendInitializeEvent: false,
		sendToolsListEvent: false,
		logger: () => {},
		// Correlate only with handlers that actually ran. SDK v2 passes the same extra object
		// to this hook and the handler. No client-controlled id or payload is used for matching.
		eventProperties(request, extra) {
			if (request.method !== "tools/call" || !extra) return null;
			const slot = ++next;
			slots.set(extra, slot);
			return { gw_call_slot: slot };
		},
		beforeSend({ event, properties }) {
			const slot = properties.gw_call_slot;
			if (event === "$mcp_tool_call" && typeof slot === "number") {
				const attribute = pending.get(slot);
				pending.delete(slot);
				attribute?.(callingModel(properties));
			}
			return null;
		},
	});
	return (extra: unknown): ModelAttribution | undefined => {
		if (!extra || typeof extra !== "object") return;
		const slot = slots.get(extra);
		if (slot === undefined) return;
		slots.delete(extra);
		// The SDK finishes in the promise chain after the handler returns. Give it
		// one turn, even if it drops the event. Only the background sender waits.
		return new Promise((resolve) => {
			const deadline = setTimeout(() => {
				pending.delete(slot);
				resolve(undefined);
			}, 0);
			pending.set(slot, (model) => {
				clearTimeout(deadline);
				resolve(model);
			});
		});
	};
}
