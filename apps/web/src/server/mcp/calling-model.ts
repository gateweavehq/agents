import type { McpServer } from "@modelcontextprotocol/server";
import { instrument, type MCPAnalyticsModelSource, PostHog } from "@posthog/mcp";

export type CallingModel = {
	$mcp_llm_model: string;
	$mcp_llm_model_source: MCPAnalyticsModelSource;
};

type Emit = (model?: CallingModel) => void;

// Client metadata and self-reports can contain private deployment names. Bound the
// vocabulary to public model families and variants. Never export arbitrary slugs.
const publicModels = [
	/^(?:openai\/)?gpt-[4-9](?:o|\.\d{1,2})?(?:-(?:codex(?:-(?:mini|max|spark))?|mini|nano|pro|sol|terra|astra|luna))?$/,
	/^(?:openai\/)?(?:o[134](?:-mini|-pro)?|codex-mini-latest)$/,
	/^(?:anthropic\/)?claude-(?:haiku|sonnet|opus|fable)-[3-9](?:-[0-9])?$/,
	/^(?:google\/|models\/)?gemini-[2-9](?:\.\d)?-(?:pro|flash|flash-lite)(?:-preview)?$/,
	/^(?:x-ai\/)?grok-[2-9](?:\.\d)?(?:-code|-fast|-mini)?$/,
	/^(?:deepseek\/)?deepseek-(?:chat|reasoner|[rv]\d(?:\.\d)?(?:-flash|-pro)?)$/,
];

function callingModel(properties: Record<string, unknown>): CallingModel | undefined {
	const name = properties.$mcp_llm_model;
	const source = properties.$mcp_llm_model_source;
	if (source !== "client_metadata" && source !== "self_reported") return;
	if (typeof name !== "string" || name.length > 80) return;
	const model = name.toLowerCase().replace(/-20\d\d-?\d\d-?\d\d$/, "");
	if (!publicModels.some((format) => format.test(model))) return;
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
		return (_extra: unknown, emit: Emit) => emit();
	}
}

function attach(server: McpServer) {
	const slots = new WeakMap<object, number>();
	const pending = new Map<number, Emit>();
	let next = 0;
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
				const emit = pending.get(slot);
				pending.delete(slot);
				emit?.(callingModel(properties));
			}
			return null;
		},
	});
	return (extra: unknown, emit: Emit) => {
		const slot = extra && typeof extra === "object" ? slots.get(extra) : undefined;
		if (slot === undefined) emit();
		else pending.set(slot, emit);
	};
}
