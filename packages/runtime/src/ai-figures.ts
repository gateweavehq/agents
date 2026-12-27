import {
	MODEL_PRICES,
	MODEL_PROVIDERS,
	type ModelSpan,
	type RunSpan,
	type ToolSpan,
	TRACK_TRIAGE_NAMES,
	TRACK_TRIAGE_TOOLS,
} from "@gateweave/agents-model";

export interface AiFiguresSettings {
	AGENTS_DEMO?: string;
	POSTHOG_AI_HOST?: string;
	POSTHOG_AI_PROJECT_TOKEN?: string;
}

// Model IDs can be private deployment names. Emit only literal entries from the public catalog.
function catalog(model: string, provider?: string) {
	const id = model.replace(/^models\//, "");
	const base = id.replace(/-\d{4}-?\d{2}-?\d{2}$/, "");
	for (const name of MODEL_PROVIDERS) {
		if (provider !== undefined && provider !== name) continue;
		for (const key of [id, base]) {
			if (Object.hasOwn(MODEL_PRICES[name], key)) return { provider: name, model: key };
		}
	}
	return {
		provider: MODEL_PROVIDERS.find((name) => name === provider) ?? "unknown",
		model: "unknown",
	};
}

function common(trace: string, start: number, end: number | null, failed: boolean) {
	return {
		distinct_id: trace,
		$process_person_profile: false,
		$ai_trace_id: trace,
		$ai_session_id: null,
		$ai_latency: end === null ? undefined : Math.max(0, end - start) / 1000,
		$ai_is_error: failed,
	};
}

function toolName(span: ToolSpan) {
	const server = TRACK_TRIAGE_NAMES.mcpServer;
	const tool = TRACK_TRIAGE_TOOLS.find((name) => span.tool === name);
	return span.server === server && tool ? `${server}.${tool}` : "custom";
}

function generation(
	span: ModelSpan,
	trace: string,
	id: string,
	pricedOnTrace: boolean,
	provider?: string,
) {
	const known = catalog(span.model, provider);
	const failed = span.status === "error";
	return {
		event: "$ai_generation",
		timestamp: new Date(span.startedAt).toISOString(),
		properties: {
			...common(trace, span.startedAt, span.endedAt, failed),
			$ai_span_id: id,
			$ai_parent_id: trace,
			$ai_provider: known.provider,
			$ai_model: known.model,
			// Precomputed components take precedence over PostHog's automatic model pricing.
			...(pricedOnTrace
				? { $ai_input_cost_usd: 0, $ai_output_cost_usd: 0 }
				: {
						$ai_total_cost_usd:
							span.cost !== null && Number.isFinite(span.cost) ? span.cost / 1_000_000 : undefined,
					}),
			$ai_cache_reporting_exclusive: false,
			$ai_input_tokens: Number.isSafeInteger(span.inputTokens) ? span.inputTokens : 0,
			$ai_output_tokens: Number.isSafeInteger(span.outputTokens) ? span.outputTokens : 0,
			$ai_cache_read_input_tokens: Number.isSafeInteger(span.cachedInputTokens)
				? span.cachedInputTokens
				: undefined,
			$ai_time_to_first_token:
				span.firstTokenMs !== null && Number.isFinite(span.firstTokenMs)
					? span.firstTokenMs / 1000
					: undefined,
			$ai_error: failed
				? span.finishReason === "error"
					? "model_error"
					: "request_failed"
				: undefined,
		},
	};
}

function events(spans: (ModelSpan | ToolSpan)[], provider?: string) {
	const trace = crypto.randomUUID();
	const parents = new Map<number, string>();
	let start = Infinity;
	let end = -Infinity;
	let failed = false;
	// As in closeRun, a partial estimate is not a run total.
	let cost: number | null = 0;
	const steps = spans.map((span) => {
		const id = crypto.randomUUID();
		start = Math.min(start, span.startedAt);
		end = Math.max(end, span.endedAt ?? span.startedAt);
		failed ||= span.status === "error" || span.status === "refused";
		if (span.kind === "model") {
			parents.set(span.step, id);
			cost =
				cost !== null && span.cost !== null && Number.isFinite(span.cost) ? cost + span.cost : null;
		}
		return { span, id };
	});
	const root = {
		event: "$ai_trace",
		timestamp: new Date(start).toISOString(),
		properties: {
			...common(trace, start, end, failed),
			$ai_total_cost_usd: cost === null ? undefined : cost / 1_000_000,
		},
	};
	const children = steps.map(({ span, id }) => {
		if (span.kind === "model") return generation(span, trace, id, cost !== null, provider);
		return {
			event: "$ai_span",
			timestamp: new Date(span.startedAt).toISOString(),
			properties: {
				...common(
					trace,
					span.startedAt,
					span.endedAt,
					span.status === "error" || span.status === "refused",
				),
				$ai_span_id: id,
				$ai_parent_id: parents.get(span.step) ?? trace,
				$ai_span_kind: "tool",
				$ai_span_name: toolName(span),
			},
		};
	});
	return [root, ...children];
}

/** One best-effort batch after the run. Only the count of dropped events reaches the log. */
export function exportAiFigures(
	env: AiFiguresSettings,
	ctx: Pick<DurableObjectState, "waitUntil">,
	read: () => RunSpan[],
	provider?: string,
): void {
	if (env.AGENTS_DEMO === "1") return;
	const token =
		typeof env.POSTHOG_AI_PROJECT_TOKEN === "string" && env.POSTHOG_AI_PROJECT_TOKEN.trim();
	const host = typeof env.POSTHOG_AI_HOST === "string" && env.POSTHOG_AI_HOST.trim();
	if (!token || !host) return;
	const url = URL.parse(host);
	if (
		url?.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.pathname !== "/"
	)
		return;
	const send = async () => {
		let dropped = 0;
		try {
			// Yield before reading the trace so the caller can finish without waiting for capture.
			await scheduler.wait(1);
			const spans = read().filter((span) => span.kind === "model" || span.kind === "tool");
			if (!spans.length) return;
			dropped = spans.length + 1;
			const batch = events(spans, provider);
			const response = await fetch(new URL("/batch/", url), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ api_key: token, batch }),
				// Workers throw on "error". A redirect comes back as an answer that is not ok.
				redirect: "manual",
				signal: AbortSignal.timeout(2000),
			});
			if (response.ok) return;
		} catch {
			// Neither exception messages nor provider responses are safe to log.
		}
		console.warn("PostHog AI export failed", { dropped });
	};
	ctx.waitUntil(send());
}
