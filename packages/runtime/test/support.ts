/** What the runtime's tests share: a chat socket, and a model that answers as a provider does. */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vitest";
import { type ConversationAgent, destroyConversationObject } from "../src";
import { CHAT_SESSION_HEADER, type ChatSession } from "../src/chat-session";
import type { ScriptedAnswer } from "./fake-sandbox";

// Its tail is not hexadecimal, so tests that look for it in a reply never find it in a random id.
export const KEY = "sk-ant-api03-secret-wxyz";

export function enforceTargets(instance: object): void {
	const bindings = (instance as { env: object }).env;
	Object.defineProperty(instance, "env", {
		value: { ...bindings, TARGET_RULE: "enforce" },
		configurable: true,
	});
}

/** A session that holds for the length of a test, as the app's gateway would pass it on. */
export const SESSION: ChatSession = {
	id: "session-ada",
	userId: "user-ada",
	expiresAt: Date.now() + 3_600_000,
};

export async function connect(
	stub: { fetch: (input: string, init?: RequestInit) => Promise<Response> },
	session: ChatSession | null = SESSION,
) {
	const headers: Record<string, string> = { Upgrade: "websocket" };
	if (session) headers[CHAT_SESSION_HEADER] = JSON.stringify(session);
	const response = await stub.fetch("http://conversation/", { headers });
	const socket = response.webSocket;
	if (!socket) throw new Error(`No WebSocket: ${response.status}`);
	socket.accept();
	return socket;
}

/**
 * Destroys a conversation and waits until its object has started afresh, then returns a stub of the
 * new one. The SDK aborts the object just after it answers, so until then any call, not only the
 * first, can fail with `destroyed`; the abort also breaks every stub that was connected to it.
 */
export async function destroyAndRestart(stub: DurableObjectStub<ConversationAgent>) {
	const before = new WeakSet<object>();
	await runInDurableObject(stub, (instance) => {
		before.add(instance);
	});
	await destroyConversationObject(stub);
	return vi.waitFor(async () => {
		const fresh = env.CONVERSATIONS.get(stub.id);
		expect(await runInDurableObject(fresh, (instance) => before.has(instance))).toBe(false);
		return fresh;
	});
}

export interface Turn {
	text: string;
	error: string | null;
	/** Every frame of the turn as it arrived, to check what reached the browser. */
	raw: string[];
}

/** Sends a message the way the chat page does, and reads the turn until it ends. */
export async function ask(
	socket: WebSocket,
	text: string,
	id = crypto.randomUUID(),
): Promise<Turn> {
	const turn = readTurn(socket, id);
	socket.send(
		JSON.stringify({
			type: "cf_agent_use_chat_request",
			id,
			init: {
				method: "POST",
				body: JSON.stringify({
					messages: [{ id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] }],
					trigger: "submit-message",
				}),
			},
		}),
	);
	return turn;
}

/** Reads the reply for an existing request id, including after reconnecting. */
export function readTurn(socket: WebSocket, id: string): Promise<Turn> {
	return new Promise((resolve) => {
		const turn: Turn = { text: "", error: null, raw: [] };
		socket.addEventListener("message", (event) => {
			const raw = String(event.data);
			const frame = JSON.parse(raw) as {
				type: string;
				id?: string;
				body?: string;
				done?: boolean;
				error?: boolean;
			};
			if (frame.type !== "cf_agent_use_chat_response" || frame.id !== id) return;
			turn.raw.push(raw);
			if (frame.error) {
				turn.error = frame.body ?? "";
				return resolve(turn);
			}
			if (frame.body?.trim()) {
				const chunk = JSON.parse(frame.body) as {
					type: string;
					delta?: string;
					errorText?: string;
				};
				if (chunk.type === "text-delta") turn.text += chunk.delta ?? "";
				if (chunk.type === "error") turn.error = chunk.errorText ?? "";
			}
			if (frame.done) resolve(turn);
		});
	});
}

/** Anthropic's streamed answer, as `POST /v1/messages` sends it. */
export function anthropicStream(
	text: string,
	{
		end = true,
		headers = {},
		cacheRead,
		cacheWrite,
	}: {
		end?: boolean;
		headers?: Record<string, string>;
		cacheRead?: number;
		cacheWrite?: number;
	} = {},
): Response {
	const events: [string, unknown][] = [
		[
			"message_start",
			{
				type: "message_start",
				message: {
					id: "msg_1",
					type: "message",
					role: "assistant",
					model: "claude-sonnet-5-5",
					content: [],
					stop_reason: null,
					stop_sequence: null,
					usage: {
						input_tokens: 10,
						cache_read_input_tokens: cacheRead,
						cache_creation_input_tokens: cacheWrite,
						output_tokens: 1,
					},
				},
			},
		],
		[
			"content_block_start",
			{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
		],
		[
			"content_block_delta",
			{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
		],
	];
	if (end) {
		events.push(
			["content_block_stop", { type: "content_block_stop", index: 0 }],
			[
				"message_delta",
				{
					type: "message_delta",
					delta: { stop_reason: "end_turn", stop_sequence: null },
					usage: { output_tokens: 5 },
				},
			],
			["message_stop", { type: "message_stop" }],
		);
	}
	const body = events
		.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
		.join("");
	const encoded = new TextEncoder().encode(body);
	// An answer that does not end keeps its stream open, as a slow model's does.
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoded);
			if (end) controller.close();
		},
	});
	return new Response(stream, { headers: { "content-type": "text/event-stream", ...headers } });
}

export interface ModelRequest {
	url: string;
	headers: Headers;
	body: Record<string, unknown>;
	signal: AbortSignal | null;
}

/**
 * Answers each model request with `answer`, given how many came before it and the request itself.
 * Requests to a host in `others` go to its handler instead, as an MCP server's do.
 */
export function fakeModel(
	answer: (call: number, request: ModelRequest) => Response | Promise<Response>,
	others: Record<string, (request: Request) => Promise<Response>> = {},
) {
	const requests: ModelRequest[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const request = new Request(input, init);
		const other = others[new URL(request.url).host];
		if (other) return other(request);
		const recorded = {
			url: request.url,
			headers: request.headers,
			body: (await request.clone().json()) as Record<string, unknown>,
			signal: init?.signal ?? null,
		};
		requests.push(recorded);
		return answer(requests.length - 1, recorded);
	});
	return requests;
}

/** One streamed chunk of `POST /ai/v1/chat/completions`, as Workers AI sends it. */
interface CompletionChunk {
	delta: Record<string, unknown>;
	finish?: "stop" | "tool_calls";
	/** The tokens this chunk adds, or on the last chunk, the totals for the request. */
	usage: { prompt_tokens: number; completion_tokens: number };
}

/** A streamed OpenAI-compatible answer: each chunk with its usage, then `[DONE]`. */
export function completionStream(chunks: CompletionChunk[]): Response {
	const body = chunks
		.map(({ delta, finish, usage }, index) => {
			const last = index === chunks.length - 1;
			return `data: ${JSON.stringify({
				id: "chatcmpl-1",
				object: "chat.completion.chunk",
				created: 1,
				model: "@cf/meta/llama-4-scout-17b-16e-instruct",
				choices: [{ index: 0, delta, finish_reason: finish ?? null }],
				usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens },
				// Workers AI's own measure of what the request cost, on the last chunk.
				...(last ? { neurons: 42 } : {}),
			})}\n\n`;
		})
		.join("");
	return new Response(`${body}data: [DONE]\n\n`, {
		headers: { "content-type": "text/event-stream" },
	});
}

/** Anthropic's streamed answer that calls one tool, as `POST /v1/messages` sends it. */
export function anthropicToolCall(name: string, input: object, id = "toolu_1"): Response {
	const events: [string, unknown][] = [
		[
			"message_start",
			{
				type: "message_start",
				message: {
					id: "msg_tool",
					type: "message",
					role: "assistant",
					model: "claude-sonnet-5-5",
					content: [],
					stop_reason: null,
					stop_sequence: null,
					usage: { input_tokens: 20, output_tokens: 1 },
				},
			},
		],
		[
			"content_block_start",
			{
				type: "content_block_start",
				index: 0,
				content_block: { type: "tool_use", id, name, input: {} },
			},
		],
		[
			"content_block_delta",
			{
				type: "content_block_delta",
				index: 0,
				delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
			},
		],
		["content_block_stop", { type: "content_block_stop", index: 0 }],
		[
			"message_delta",
			{
				type: "message_delta",
				delta: { stop_reason: "tool_use", stop_sequence: null },
				usage: { output_tokens: 8 },
			},
		],
		["message_stop", { type: "message_stop" }],
	];
	const body = events
		.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
		.join("");
	return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/** What a provider's answer to an engine's request reports: its model, usage and how it ended. */
export interface AnswerUsage {
	model?: string;
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	/** The provider's own word for how it ended. */
	stop?: string;
	/** Whether it calls tools: OpenAI and Google say so in the answer's output. */
	toolCalls?: boolean;
}

function sse(events: object[]): string {
	return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}

/**
 * Anthropic's streamed answer to an engine's request, as it reaches the sandbox: the input at
 * `message_start`, the output as it grows, and the final usage at `message_delta`.
 */
export function anthropicAnswer(usage: AnswerUsage = {}): ScriptedAnswer {
	const input = {
		input_tokens: usage.input ?? 10,
		cache_read_input_tokens: usage.cacheRead ?? 0,
		cache_creation_input_tokens: usage.cacheWrite ?? 0,
	};
	return {
		answer: {
			body: sse([
				{
					type: "message_start",
					message: {
						id: `msg_${crypto.randomUUID()}`,
						type: "message",
						model: usage.model ?? "claude-sonnet-5-5",
						usage: { ...input, output_tokens: 1 },
					},
				},
				{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
				{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } },
				{ type: "content_block_stop", index: 0 },
				{
					type: "message_delta",
					delta: { stop_reason: usage.stop ?? "end_turn" },
					usage: { ...input, output_tokens: usage.output ?? 5 },
				},
				{ type: "message_stop" },
			]),
		},
	};
}

/** OpenAI's streamed answer from the Responses API: the whole usage in its last event. */
export function openaiAnswer(usage: AnswerUsage = {}): ScriptedAnswer {
	const response = {
		id: `resp_${crypto.randomUUID()}`,
		object: "response",
		model: usage.model ?? "gpt-5.5",
		status: usage.stop ?? "completed",
		output: [{ type: usage.toolCalls ? "function_call" : "message" }],
		usage: {
			input_tokens: usage.input ?? 10,
			input_tokens_details: { cached_tokens: usage.cacheRead ?? 0 },
			output_tokens: usage.output ?? 5,
		},
	};
	return {
		answer: {
			body: sse([
				{ type: "response.created", response: { ...response, status: "in_progress" } },
				{ type: "response.output_text.delta", delta: "Hi" },
				{ type: "response.completed", response },
			]),
		},
	};
}

/** Google's streamed answer: each chunk with the usage so far, the last with all of it. */
export function googleAnswer(usage: AnswerUsage = {}): ScriptedAnswer {
	const model = usage.model ?? "gemini-3.5-flash-lite";
	const metadata = (output: number) => ({
		promptTokenCount: usage.input ?? 10,
		candidatesTokenCount: output,
		cachedContentTokenCount: usage.cacheRead ?? 0,
	});
	return {
		answer: {
			body: sse([
				{
					candidates: [{ content: { parts: [{ text: "Hi" }] } }],
					usageMetadata: metadata(1),
					modelVersion: model,
				},
				{
					candidates: [
						{
							content: { parts: usage.toolCalls ? [{ functionCall: { name: "bash" } }] : [] },
							finishReason: usage.stop ?? "STOP",
						},
					],
					usageMetadata: metadata(usage.output ?? 5),
					modelVersion: model,
				},
			]),
		},
	};
}

/** The code a socket closes with. */
export function closeCode(socket: WebSocket): Promise<number> {
	return new Promise((resolve) => {
		socket.addEventListener("close", (event) => resolve(event.code));
	});
}
