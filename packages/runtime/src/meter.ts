/**
 * An engine's model requests, metered where they leave the sandbox. `SandboxOutbound`
 * sees every request a CLI makes for the model, since it adds the workspace's key to it. So the
 * run's trace takes its model spans from there, one per request, with the usage the provider's
 * answer reports, and not from the CLI's own events, which leave out what a CLI does not print:
 * OpenCode's `task` subagents, parts of Claude Code's subagents, Codex's requests apart.
 *
 * The answer streams on to the CLI as it comes; a copy of each chunk is read on the side for its
 * usage. Only the usage, the model, how the answer ended and its timing are kept, never a body.
 */
import {
	MODEL_PROVIDER_NAMES,
	type ModelProvider,
	type RequestTokens,
} from "@gateweave/agents-model";
import {
	array,
	integer,
	looseObject,
	maxLength,
	maxValue,
	minValue,
	number,
	object,
	picklist,
	pipe,
	string,
	union,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { failureForLogs } from "./models";

/** A request for the model as it left the sandbox, which the conversation records as a span. */
export interface MeteredRequest {
	/** The model the provider says answered; null when it did not say. */
	model: string | null;
	tokens: RequestTokens;
	/** How the answer ended, in the AI SDK's words where there is one. */
	finishReason: string | null;
	/** How long the answer's first bytes took, from when the request went out. */
	firstTokenMs: number | null;
	gatewayLogId: string | null;
	/** Why the request failed, in the app's words; null when it answered. */
	error: string | null;
}

const count = pipe(integer(), minValue(0), maxValue(1e12));
const textUpTo = (most: number) => v.nullable(pipe(string(), maxLength(most)));

/** What the conversation accepts as a metered request: it comes over RPC, from the Worker. */
export const meteredRequest = object({
	model: textUpTo(200),
	tokens: object({ input: count, output: count, cacheRead: count, cacheWrite: count }),
	finishReason: textUpTo(40),
	firstTokenMs: v.nullable(count),
	gatewayLogId: textUpTo(200),
	error: textUpTo(500),
});

/** A provider's count, a text it may leave out, and one it may send as null too. */
const reported = v.nullish(number());
const maybeText = v.optional(string());
const maybeNullText = v.nullish(string());
const kind = <const T extends string>(name: T) => picklist([name]);

/** Where the sandbox's requests for the model are recorded: the conversation of the turn. */
export interface EngineMeter {
	/** The pause refusal and its already-started span, or null while the turn may go on. */
	engineRequestPause(token: string): Promise<{ reason: string; step: number } | null>;
	/** A request went out. The step of its span, or null when no such turn runs. */
	engineRequestStarted(token: string): Promise<number | null>;
	/** The request's answer ended, or it failed. */
	engineRequestEnded(token: string, step: number, request: MeteredRequest): Promise<void>;
}

/** AI Gateway's id for a request's log entry, on its response. */
const GATEWAY_LOG_ID = "cf-aig-log-id";

/** The most of an answer that is not a stream kept to read its usage: more is not a model's. */
const MAX_JSON_BYTES = 8_000_000;

/** The longest line of a stream read for its usage. A longer one is skipped. */
const MAX_EVENT_BYTES = 8_000_000;

/**
 * Sends a request for the model and meters it: its span starts as it goes, and ends with what the
 * answer reported once the CLI has read it all, or stopped reading. `waitUntil` keeps the Worker
 * up until the conversation has that.
 */
export async function meterModelRequest(
	meter: EngineMeter,
	token: string,
	provider: ModelProvider,
	send: () => Promise<Response>,
	waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> {
	const step = await meter.engineRequestStarted(token).catch((error: unknown) => {
		console.error("A sandbox's model request was not metered", failureForLogs(error));
		return null;
	});
	if (step === null) return send();
	let ended!: (request: MeteredRequest) => void;
	const report = new Promise<MeteredRequest>((resolve) => {
		ended = resolve;
	});
	waitUntil(
		report
			.then((request) => meter.engineRequestEnded(token, step, request))
			.catch((error: unknown) =>
				console.error("A sandbox's model request was not recorded", failureForLogs(error)),
			),
	);
	const sentAt = Date.now();
	let response: Response;
	try {
		response = await send();
	} catch (error) {
		ended(failedRequest(`${MODEL_PROVIDER_NAMES[provider]} could not be reached.`, null));
		throw error;
	}
	return meterResponse(provider, response, sentAt, ended);
}

/**
 * Records a request for the model that the Worker refused before it went out (`./outbound.ts`):
 * a span that failed, with the reason, as a request the provider refused is one.
 */
export async function recordRefusal(
	meter: EngineMeter,
	token: string,
	reason: string,
	waitUntil: (promise: Promise<unknown>) => void,
): Promise<void> {
	const step = await meter.engineRequestStarted(token).catch((error: unknown) => {
		console.error("A sandbox's refused model request was not metered", failureForLogs(error));
		return null;
	});
	if (step === null) return;
	waitUntil(
		meter
			.engineRequestEnded(token, step, failedRequest(reason, null))
			.catch((error: unknown) =>
				console.error("A sandbox's refused model request was not recorded", failureForLogs(error)),
			),
	);
}

/** Records the end of a refusal whose span `engineRequestPause` already started. */
export function recordPausedRefusal(
	meter: EngineMeter,
	token: string,
	step: number,
	reason: string,
	waitUntil: (promise: Promise<unknown>) => void,
): void {
	waitUntil(
		meter
			.engineRequestEnded(token, step, failedRequest(reason, null))
			.catch((error: unknown) =>
				console.error("A sandbox's refused model request was not recorded", failureForLogs(error)),
			),
	);
}

/**
 * The response as the CLI gets it, the same bytes as they come, with `ended` called once with
 * what its answer reported: when the body ends, when the CLI stops reading it, or at once for an
 * answer that is an error.
 */
export function meterResponse(
	provider: ModelProvider,
	response: Response,
	sentAt: number,
	ended: (request: MeteredRequest) => void,
): Response {
	const gatewayLogId = response.headers.get(GATEWAY_LOG_ID);
	if (!response.ok) {
		ended(failedRequest(describeStatus(provider, response.status), gatewayLogId));
		return response;
	}
	const body = response.body;
	const usage = usageReader(provider);
	if (!body) {
		ended(usage.result(gatewayLogId, null));
		return response;
	}
	const stream = response.headers.get("content-type")?.includes("text/event-stream") ?? false;
	const read = stream ? eventReader(usage) : jsonReader(usage);
	let firstTokenMs: number | null = null;
	let done = false;
	const finish = () => {
		if (done) return;
		done = true;
		read.end();
		ended(usage.result(gatewayLogId, firstTokenMs));
	};
	const reader = body.getReader();
	const metered = new ReadableStream<Uint8Array>({
		async pull(controller) {
			let chunk: ReadableStreamReadResult<Uint8Array>;
			try {
				chunk = await reader.read();
			} catch (error) {
				usage.broke();
				finish();
				controller.error(error);
				return;
			}
			if (chunk.done) {
				finish();
				controller.close();
				return;
			}
			firstTokenMs ??= Date.now() - sentAt;
			read.push(chunk.value);
			controller.enqueue(chunk.value);
		},
		async cancel(reason) {
			// The CLI stopped reading, as when its turn is stopped: the answer goes no further.
			usage.broke();
			finish();
			await reader.cancel(reason);
		},
	});
	// The body is the decoded one, a stream of no length the Worker knows; it encodes it again as
	// the response's headers say on its way to the CLI.
	const headers = new Headers(response.headers);
	headers.delete("content-length");
	return new Response(metered, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

/** Takes an answer's events, each a JSON value, and says what they reported. */
interface UsageReader {
	take(event: unknown): void;
	/** The answer stopped before it ended. */
	broke(): void;
	result(gatewayLogId: string | null, firstTokenMs: number | null): MeteredRequest;
}

interface BodyReader {
	push(chunk: Uint8Array): void;
	end(): void;
}

/** Server-sent events: each `data:` line is one JSON event. */
function eventReader(usage: UsageReader): BodyReader {
	const decoder = new TextDecoder();
	let buffer = "";
	let skipping = false;
	const line = (text: string) => {
		const data = /^data: ?(.*)$/.exec(text.replace(/\r$/, ""));
		if (!data?.[1] || data[1] === "[DONE]") return;
		try {
			usage.take(JSON.parse(data[1]));
		} catch {
			// Not JSON: nothing of the usage is in it.
		}
	};
	const lines = () => {
		let end = buffer.indexOf("\n");
		while (end !== -1) {
			if (!skipping) line(buffer.slice(0, end));
			skipping = false;
			buffer = buffer.slice(end + 1);
			end = buffer.indexOf("\n");
		}
		if (buffer.length > MAX_EVENT_BYTES) {
			buffer = "";
			skipping = true;
		}
	};
	return {
		push(chunk) {
			buffer += decoder.decode(chunk, { stream: true });
			lines();
		},
		end() {
			buffer += decoder.decode();
			lines();
			if (!skipping && buffer !== "") line(buffer);
			buffer = "";
		},
	};
}

/** An answer that is one JSON value, kept whole until it ends unless it is too long. */
function jsonReader(usage: UsageReader): BodyReader {
	const chunks: Uint8Array[] = [];
	let size = 0;
	return {
		push(chunk) {
			size += chunk.length;
			if (size <= MAX_JSON_BYTES) chunks.push(chunk);
		},
		end() {
			if (size > MAX_JSON_BYTES || size === 0) return;
			const body = new Uint8Array(size);
			let at = 0;
			for (const chunk of chunks) {
				body.set(chunk, at);
				at += chunk.length;
			}
			try {
				usage.take(JSON.parse(new TextDecoder().decode(body)));
			} catch {
				// Not JSON: nothing of the usage is in it.
			}
		},
	};
}

function usageReader(provider: ModelProvider): UsageReader {
	switch (provider) {
		case "anthropic":
			return new AnthropicUsage(provider);
		case "openai":
			return new OpenAIUsage(provider);
		case "google":
			return new GoogleUsage(provider);
		default:
			// No engine calls another provider's models from the sandbox (`./outbound.ts`).
			return new BaseUsage(provider);
	}
}

/** What every provider's answer comes down to. */
class BaseUsage implements UsageReader {
	readonly #provider: ModelProvider;
	model: string | null = null;
	tokens: RequestTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	finishReason: string | null = null;
	/** Why the provider said the answer failed, in its words. */
	failure: string | null = null;
	#broke = false;

	constructor(provider: ModelProvider) {
		this.#provider = provider;
	}

	take(_event: unknown): void {}

	broke(): void {
		this.#broke = true;
	}

	result(gatewayLogId: string | null, firstTokenMs: number | null): MeteredRequest {
		const name = MODEL_PROVIDER_NAMES[this.#provider];
		const error =
			this.failure !== null
				? `${name}'s answer failed: ${this.failure}`
				: this.#broke && this.finishReason === null
					? `${name}'s answer stopped before it ended.`
					: null;
		return {
			model: this.model,
			tokens: this.tokens,
			finishReason: error === null ? this.finishReason : "error",
			firstTokenMs,
			gatewayLogId,
			error,
		};
	}
}

const anthropicUsage = object({
	input_tokens: reported,
	output_tokens: reported,
	cache_creation_input_tokens: reported,
	cache_read_input_tokens: reported,
});
type AnthropicCounts = v.InferOutput<typeof anthropicUsage>;

export const anthropicEvent = union([
	object({
		type: kind("message_start"),
		message: object({ model: maybeText, usage: v.optional(anthropicUsage) }),
	}),
	object({
		type: kind("message_delta"),
		delta: v.optional(object({ stop_reason: maybeNullText })),
		usage: v.optional(anthropicUsage),
	}),
	// An answer that is not a stream.
	object({
		type: kind("message"),
		model: maybeText,
		stop_reason: maybeNullText,
		usage: v.optional(anthropicUsage),
	}),
	object({ type: kind("error"), error: v.optional(object({ type: string() })) }),
]);

const ANTHROPIC_FINISH: Record<string, string> = {
	end_turn: "stop",
	stop_sequence: "stop",
	tool_use: "tool-calls",
	max_tokens: "length",
	refusal: "content-filter",
};

/**
 * Anthropic's Messages API: the input and cache counts at `message_start`, the output as it grows
 * at each `message_delta`. Each count only grows, so the most seen is the request's.
 */
class AnthropicUsage extends BaseUsage {
	#usage: AnthropicCounts = {};

	override take(event: unknown): void {
		const parsed = v.safeParse(anthropicEvent, event);
		if (!parsed.success) return;
		const data = parsed.output;
		switch (data.type) {
			case "message_start":
				this.model = data.message.model ?? this.model;
				this.#merge(data.message.usage);
				return;
			case "message_delta":
				this.#merge(data.usage);
				this.#finish(data.delta?.stop_reason);
				return;
			case "message":
				this.model = data.model ?? this.model;
				this.#merge(data.usage);
				this.#finish(data.stop_reason);
				return;
			case "error":
				this.failure = data.error?.type ?? "error";
		}
	}

	#finish(reason: string | null | undefined): void {
		if (reason) this.finishReason = ANTHROPIC_FINISH[reason] ?? "other";
	}

	#merge(next: AnthropicCounts | undefined): void {
		if (!next) return;
		const known = this.#usage;
		const most = (a: number | null | undefined, b: number | null | undefined) =>
			Math.max(a ?? 0, b ?? 0);
		this.#usage = {
			input_tokens: most(known.input_tokens, next.input_tokens),
			output_tokens: most(known.output_tokens, next.output_tokens),
			cache_creation_input_tokens: most(
				known.cache_creation_input_tokens,
				next.cache_creation_input_tokens,
			),
			cache_read_input_tokens: most(known.cache_read_input_tokens, next.cache_read_input_tokens),
		};
		const cacheRead = this.#usage.cache_read_input_tokens ?? 0;
		const cacheWrite = this.#usage.cache_creation_input_tokens ?? 0;
		// Anthropic counts cached input apart; the trace counts it in the input too.
		this.tokens = {
			input: (this.#usage.input_tokens ?? 0) + cacheRead + cacheWrite,
			output: this.#usage.output_tokens ?? 0,
			cacheRead,
			cacheWrite,
		};
	}
}

const openAIResponseEntries = {
	model: maybeText,
	status: maybeText,
	output: v.optional(array(looseObject({ type: string() }))),
	usage: v.nullish(
		object({
			input_tokens: reported,
			input_tokens_details: v.nullish(object({ cached_tokens: reported })),
			output_tokens: reported,
		}),
	),
	error: v.nullish(object({ code: maybeNullText })),
	incomplete_details: v.nullish(object({ reason: maybeNullText })),
};
const openAIResponse = object(openAIResponseEntries);

export const openAIEvent = union([
	object({
		type: picklist(["response.completed", "response.incomplete", "response.failed"]),
		response: openAIResponse,
	}),
	object({ type: kind("error"), code: maybeNullText }),
	// An answer that is not a stream.
	object({ ...openAIResponseEntries, object: kind("response") }),
]);

/**
 * OpenAI's Responses API: the whole usage comes with the response's last event, or in the answer
 * when it is not a stream. Cached input counts in the input, as the trace counts it; reasoning in
 * the output.
 */
class OpenAIUsage extends BaseUsage {
	override take(event: unknown): void {
		const parsed = v.safeParse(openAIEvent, event);
		if (!parsed.success) return;
		const data = parsed.output;
		if ("type" in data && data.type === "error") {
			this.failure = data.code ?? "error";
			return;
		}
		const response =
			"response" in data ? data.response : (data as v.InferOutput<typeof openAIResponse>);
		this.model = response.model ?? this.model;
		const { usage } = response;
		if (usage) {
			this.tokens = {
				input: usage.input_tokens ?? 0,
				output: usage.output_tokens ?? 0,
				cacheRead: usage.input_tokens_details?.cached_tokens ?? 0,
				cacheWrite: 0,
			};
		}
		if (response.status === "failed") {
			this.failure = response.error?.code ?? "failed";
		} else if (response.status === "incomplete") {
			const reason = response.incomplete_details?.reason;
			this.finishReason = reason === "content_filter" ? "content-filter" : "length";
		} else if (response.status === "completed") {
			const calls = response.output?.some((item) => item.type.endsWith("_call")) ?? false;
			this.finishReason = calls ? "tool-calls" : "stop";
		}
	}
}

export const googleChunk = object({
	modelVersion: maybeText,
	candidates: v.optional(
		array(
			object({
				finishReason: maybeText,
				content: v.optional(object({ parts: v.optional(array(looseObject({}))) })),
			}),
		),
	),
	usageMetadata: v.optional(
		object({
			promptTokenCount: reported,
			candidatesTokenCount: reported,
			cachedContentTokenCount: reported,
			thoughtsTokenCount: reported,
		}),
	),
	error: v.optional(object({ status: maybeText })),
});

/**
 * Google's `generateContent`: each chunk of a stream carries the usage so far, the last the whole
 * of it. Cached input counts in the prompt, as the trace counts it; thinking in the output.
 */
class GoogleUsage extends BaseUsage {
	#calls = false;

	override take(event: unknown): void {
		const parsed = v.safeParse(googleChunk, event);
		if (!parsed.success) return;
		const data = parsed.output;
		if (data.error) {
			this.failure = data.error.status ?? "error";
			return;
		}
		this.model = data.modelVersion ?? this.model;
		const [candidate] = data.candidates ?? [];
		if (candidate?.content?.parts?.some((part) => "functionCall" in part)) this.#calls = true;
		if (candidate?.finishReason) {
			const reason = candidate.finishReason;
			this.finishReason =
				reason === "MAX_TOKENS"
					? "length"
					: reason === "SAFETY" || reason === "RECITATION"
						? "content-filter"
						: this.#calls
							? "tool-calls"
							: reason === "STOP"
								? "stop"
								: "other";
		}
		const usage = data.usageMetadata;
		if (usage) {
			this.tokens = {
				input: usage.promptTokenCount ?? 0,
				output: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
				cacheRead: usage.cachedContentTokenCount ?? 0,
				cacheWrite: 0,
			};
		}
	}
}

/** Why a provider refused a request, in the same words as a turn of Gateweave's own loop. */
function describeStatus(provider: ModelProvider, status: number): string {
	const name = MODEL_PROVIDER_NAMES[provider];
	if (status === 401 || status === 403) return `${name} refused the workspace's key.`;
	if (status === 404) return `${name} has no such model for the workspace's key.`;
	if (status === 429) return `${name} is limiting the workspace's requests.`;
	if (status >= 500) return `${name} could not answer just now.`;
	return `${name} refused the request (status ${status}).`;
}

function failedRequest(error: string, gatewayLogId: string | null): MeteredRequest {
	return {
		model: null,
		tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		finishReason: "error",
		firstTokenMs: null,
		gatewayLogId,
		error,
	};
}
