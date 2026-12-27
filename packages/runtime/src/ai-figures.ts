import {
	MODEL_PRICES,
	MODEL_PROVIDERS,
	type ModelSpan,
	type RunSpan,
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

function generation(span: ModelSpan, trace: string, provider?: string) {
	const known = catalog(span.model, provider);
	const failed = span.status === "error";
	return {
		event: "$ai_generation",
		timestamp: new Date(span.startedAt).toISOString(),
		properties: {
			distinct_id: trace,
			$process_person_profile: false,
			$ai_trace_id: trace,
			$ai_span_id: crypto.randomUUID(),
			$ai_provider: known.provider,
			$ai_model: known.model,
			$ai_input_tokens: Number.isSafeInteger(span.inputTokens) ? span.inputTokens : 0,
			$ai_output_tokens: Number.isSafeInteger(span.outputTokens) ? span.outputTokens : 0,
			$ai_total_cost_usd:
				span.cost !== null && Number.isFinite(span.cost) ? span.cost / 1_000_000 : undefined,
			$ai_latency:
				span.endedAt === null ? undefined : Math.max(0, span.endedAt - span.startedAt) / 1000,
			$ai_is_error: failed,
			$ai_error: failed
				? span.finishReason === "error"
					? "model_error"
					: "request_failed"
				: undefined,
		},
	};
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
			const spans = read().filter((span) => span.kind === "model");
			if (!spans.length) return;
			dropped = spans.length;
			const trace = crypto.randomUUID();
			const batch = spans.map((span) => generation(span, trace, provider));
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
