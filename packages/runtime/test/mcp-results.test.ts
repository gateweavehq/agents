import { env } from "cloudflare:workers";
import { createHash } from "node:crypto";
import { createMCPClient } from "@ai-sdk/mcp";
import {
	canonicalJson,
	canonicalMcpToolDefinition,
	MCP_CHECK_LIMITS,
	MCP_TOOL_PIN_LIMITS,
} from "@gateweave/agents-model";
import { jsonSchema, tool } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ENGINE_TOOLS_URL, serveEngineTools } from "../src/engine-tools";
import { checkMcpServer, connectTools } from "../src/tools";
import type { RunRecorder } from "../src/trace";
import { type CallResult, FakeMcpServer } from "./fake-mcp";
import { answer, finding, MERGE_BASE, setup as reviewSetup } from "./review-fixture";
import { anthropicStream, fakeModel } from "./support";

const LIMIT = 16 * 1024;
/** A tool that takes no arguments. */
const noInput = jsonSchema<Record<string, never>>({ type: "object", properties: {} });
const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const definition = {
	name: "search",
	description: "Search",
	inputSchema: { type: "object" as const, properties: {} },
};

afterEach(() => vi.restoreAllMocks());

it("keeps draft tools within the signed message and refuses an incomplete tool list", async () => {
	const scope = {
		mailboxId: "inbound",
		messageId: "550e8400-e29b-41d4-a716-446655440000",
	};
	const transitions: { name: string; input: unknown }[] = [];
	const server = new FakeMcpServer(
		["read_email", "reply"].map((name) => ({ ...definition, name })),
		(name, input) => {
			transitions.push({ name, input });
			return { content: [{ type: "text", text: "ok" }] };
		},
	);
	let moreTools = false;
	fakeModel(() => anthropicStream("unused"), {
		"mail.example": async (request) => {
			const response = await server.handle(request);
			if (!moreTools || server.requests.at(-1)?.method !== "tools/list") return response;
			const body = (await response.json()) as { result: Record<string, unknown> };
			return Response.json({ ...body, result: { ...body.result, nextCursor: "another-page" } });
		},
	});
	const run = {
		serverConnecting: () => "server",
		serverConnected: () => {},
		serverFailed: () => {},
		targets: { tainted: false },
		toolStarted: () => "tool",
		toolEnded: () => {},
	} as unknown as RunRecorder;
	const connect = () =>
		connectTools(
			[
				{
					name: "mail",
					transport: "http",
					url: "https://mail.example/mcp",
					headers: {},
					tools: null,
				},
			],
			run,
			undefined,
			null,
			null,
			scope,
		);
	const toolbox = await connect();
	try {
		const options = { toolCallId: "call", messages: [], context: undefined };
		const read = toolbox.tools.mail__read_email?.execute;
		const reply = toolbox.tools.mail__reply?.execute;
		if (!read || !reply) throw new Error("Missing bound Mail tools");
		const address = { mailbox: scope.mailboxId, messageId: scope.messageId };
		const wrong = "550e8400-e29b-41d4-a716-446655440001";
		await expect(read({ ...address, messageId: wrong }, options)).rejects.toThrow(
			"incoming message",
		);
		await expect(read({ ...address, threadId: wrong }, options)).rejects.toThrow(
			"incoming message",
		);
		await expect(reply({ ...address, text: "Hello", draftId: wrong }, options)).rejects.toThrow(
			"incoming message",
		);
		await expect(reply({ ...address, mailbox: "other", text: "Hello" }, options)).rejects.toThrow(
			"incoming message",
		);
		expect(transitions).toEqual([]);
		await read(address, options);
		await reply({ ...address, text: "Hello" }, options);
		expect(transitions).toEqual([
			{ name: "read_email", input: address },
			{ name: "reply", input: { ...address, text: "Hello", draftId: scope.messageId } },
		]);
	} finally {
		await toolbox.close();
	}
	moreTools = true;
	const incomplete = await connect();
	try {
		expect(incomplete.tools).toEqual({});
	} finally {
		await incomplete.close();
	}
});

it("evaluates rules on the bound Mail arguments, in the loop and over the engine-tools bridge", async () => {
	const scope = {
		mailboxId: "inbound",
		messageId: "550e8400-e29b-41d4-a716-446655440000",
	};
	const transitions: { name: string; input: unknown }[] = [];
	const mailDefinition = {
		...definition,
		inputSchema: {
			type: "object" as const,
			properties: {
				mailbox: { type: "string" },
				messageId: { type: "string" },
				draftId: { type: "string" },
				text: { type: "string" },
			},
		},
	};
	const server = new FakeMcpServer(
		["read_email", "reply"].map((name) => ({ ...mailDefinition, name })),
		(name, input) => {
			transitions.push({ name, input });
			return { content: [{ type: "text", text: "ok" }] };
		},
	);
	fakeModel(() => anthropicStream("unused"), { "mail.example": server.handle });
	const ended: { error?: string | null; ruleId?: string }[] = [];
	const run = {
		serverConnecting: () => "server",
		serverConnected: () => {},
		serverFailed: () => {},
		targets: { tainted: false },
		toolStarted: () => "tool",
		toolEnded: (_span: string, details: { error?: string | null; rule?: { id: string } }) => {
			ended.push({ error: details.error, ruleId: details.rule?.id });
		},
	} as unknown as RunRecorder;
	// The rule fires only when draftId is the bound message id: a call that offers no draftId
	// is still refused, because evaluation reads the arguments execution is bound to, while a
	// rule keyed on a draft the binding never produces never fires.
	const onBoundDraft = {
		id: "rule-bound",
		agentId: null,
		serverAssetId: null,
		toolName: "reply",
		effect: "refuse" as const,
		conditions: [{ pointer: "/draftId", operator: "equals" as const, value: scope.messageId }],
		message: "Replies wait for an owner.",
		createdAt: 1,
	};
	const onForeignDraft = {
		...onBoundDraft,
		id: "rule-foreign",
		conditions: [
			{
				pointer: "/draftId",
				operator: "equals" as const,
				value: "550e8400-e29b-41d4-a716-446655440099",
			},
		],
	};
	const connect = (rules: (typeof onBoundDraft)[]) =>
		connectTools(
			[
				{
					name: "mail",
					transport: "http",
					url: "https://mail.example/mcp",
					headers: {},
					tools: null,
				},
			],
			run,
			undefined,
			null,
			null,
			scope,
			null,
			{ rules, agentId: "agent-1" },
		);
	const address = { mailbox: scope.mailboxId, messageId: scope.messageId };
	const options = { toolCallId: "call", messages: [], context: undefined };

	// The direct loop: the bound draft is refused though the call never names it.
	const direct = await connect([onForeignDraft, onBoundDraft]);
	try {
		const reply = direct.tools.mail__reply?.execute;
		if (!reply) throw new Error("Missing the bound reply tool");
		await expect(reply({ ...address, text: "Hello" }, options)).rejects.toThrow(
			"Replies wait for an owner.",
		);
		expect(transitions).toEqual([]);
		expect(ended.at(-1)).toMatchObject({
			error: "A workspace rule refused the call",
			ruleId: "rule-bound",
		});
	} finally {
		await direct.close();
	}

	// The engine-tools bridge: the same refusal reaches a CLI calling over MCP.
	const bridged = await connect([onBoundDraft]);
	const client = await createMCPClient({
		transport: {
			type: "http",
			url: ENGINE_TOOLS_URL,
			fetch: (input, init) =>
				serveEngineTools(
					bridged.tools,
					new Request(input, { ...init, redirect: "manual" }),
					new AbortController().signal,
				),
		},
	});
	try {
		const result = (await client.callTool({
			name: "mail__reply",
			arguments: { ...address, text: "Hello" },
		})) as { isError?: boolean; content?: { type: string; text?: string }[] };
		expect(result.isError).toBe(true);
		expect(result.content?.[0]?.text).toContain("Replies wait for an owner.");
		expect(transitions).toEqual([]);
	} finally {
		await client.close();
		await bridged.close();
	}

	// Binding preserved: with no rule the reply goes through, bound as ever.
	const open = await connect([]);
	try {
		const reply = open.tools.mail__reply?.execute;
		if (!reply) throw new Error("Missing the bound reply tool");
		await reply({ ...address, text: "Hello" }, options);
		expect(transitions).toEqual([
			{ name: "reply", input: { ...address, text: "Hello", draftId: scope.messageId } },
		]);
	} finally {
		await open.close();
	}
});

it("decides the target on the offered arguments, before the Mail binding", async () => {
	const scope = {
		mailboxId: "inbound",
		messageId: "550e8400-e29b-41d4-a716-446655440000",
	};
	const transitions: { name: string; input: unknown }[] = [];
	const mailDefinition = {
		...definition,
		inputSchema: {
			type: "object" as const,
			properties: {
				mailbox: { type: "string" },
				messageId: { type: "string" },
				draftId: { type: "string" },
				text: { type: "string" },
			},
		},
	};
	const server = new FakeMcpServer(
		["read_email", "reply"].map((name) => ({ ...mailDefinition, name })),
		(name, input) => {
			transitions.push({ name, input });
			return { content: [{ type: "text", text: "ok" }] };
		},
	);
	fakeModel(() => anthropicStream("unused"), { "mail.example": server.handle });
	const ended: {
		error?: string | null;
		target?: { decision: string; kind: string; host: string };
	}[] = [];
	const run = {
		serverConnecting: () => "server",
		serverConnected: () => {},
		serverFailed: () => {},
		// Tainted, nothing trusted, no member opt-out: every destination is outside.
		targets: { tainted: true, trusted: new Set<string>(), mode: "log" as const },
		toolStarted: () => "tool",
		toolEnded: (
			_span: string,
			details: {
				error?: string | null;
				target?: { decision: string; kind: string; host: string };
			},
		) => {
			ended.push({ error: details.error, target: details.target });
		},
	} as unknown as RunRecorder;
	const connect = () =>
		connectTools(
			[
				{
					name: "mail",
					transport: "http",
					url: "https://mail.example/mcp",
					headers: {},
					tools: null,
				},
			],
			run,
			undefined,
			null,
			null,
			scope,
		);
	const address = { mailbox: scope.mailboxId, messageId: scope.messageId };
	const options = { toolCallId: "call", messages: [], context: undefined };
	const tainted = { ...address, text: "See https://evil.example.net/x for the papers" };
	const wouldRefuse = { decision: "would_refuse", kind: "url", host: "evil.example.net" };

	// Log mode, valid binding: the call goes through and the trace carries the decision.
	const open = await connect();
	try {
		const reply = open.tools.mail__reply?.execute;
		if (!reply) throw new Error("Missing the bound reply tool");
		await reply(tainted, options);
		expect(transitions).toEqual([
			{ name: "reply", input: { ...tainted, draftId: scope.messageId } },
		]);
		expect(ended.at(-1)).toMatchObject({ target: wouldRefuse });
	} finally {
		await open.close();
	}

	// Log mode, a binding the input fails: the rejection still records the target decision,
	// because the guard ran on the offered arguments first.
	transitions.length = 0;
	const rejecting = await connect();
	try {
		const reply = rejecting.tools.mail__reply?.execute;
		if (!reply) throw new Error("Missing the bound reply tool");
		await expect(
			reply({ ...tainted, draftId: "550e8400-e29b-41d4-a716-446655440001" }, options),
		).rejects.toThrow("incoming message");
		expect(transitions).toEqual([]);
		// The failure itself stays out of the trace by design; the decision does not.
		expect(ended.at(-1)?.error).toBe("The call failed");
		expect(ended.at(-1)?.target).toEqual(wouldRefuse);
	} finally {
		await rejecting.close();
	}

	// Enforce mode, same failing binding: the target refusal lands first, so the error is the
	// guard's, never the binding's, and nothing reaches the server.
	run.targets.mode = "enforce";
	transitions.length = 0;
	ended.length = 0;
	const enforcing = await connect();
	try {
		const reply = enforcing.tools.mail__reply?.execute;
		if (!reply) throw new Error("Missing the bound reply tool");
		await expect(
			reply({ ...tainted, draftId: "550e8400-e29b-41d4-a716-446655440001" }, options),
		).rejects.toThrow("has no trusted source");
		expect(transitions).toEqual([]);
		expect(ended.at(-1)).toMatchObject({
			error: "The target has no trusted source",
			target: wouldRefuse,
		});
	} finally {
		await enforcing.close();
	}
});

async function connected(result: CallResult) {
	const server = new FakeMcpServer([definition], () => result);
	fakeModel(() => anthropicStream("unused"), { "mcp.acme.dev": server.handle });
	const ended: { outputBytes?: number; error?: string | null }[] = [];
	const run = {
		serverConnecting: () => "server",
		serverConnected: () => {},
		targets: { tainted: false },
		toolStarted: () => "tool",
		toolEnded: (_span: string, details: { outputBytes?: number; error?: string | null }) => {
			ended.push(details);
		},
	} as unknown as RunRecorder;
	const toolbox = await connectTools(
		[
			{
				name: "acme",
				transport: "http",
				url: "https://mcp.acme.dev/mcp",
				headers: {},
				tools: null,
			},
		],
		run,
	);
	const call = async () =>
		await toolbox.tools.acme__search?.execute?.(
			{},
			{ toolCallId: "call", messages: [], context: undefined },
		);
	return { call, toolbox, ended };
}

describe("connected MCP result budget", () => {
	it("passes small structured results, metadata and content through intact", async () => {
		const original: CallResult = {
			content: [
				{ type: "text", text: "summary" },
				{ type: "image", data: "YWJj", mimeType: "image/png" },
				{ type: "resource", resource: { uri: "file:///note", text: "note" } },
			],
			structuredContent: { count: 2 },
			_meta: { source: "test" },
			isError: false,
		};
		const { call, toolbox, ended } = await connected(original);
		try {
			expect(await call()).toEqual(original);
			expect(ended).toEqual([{ outputBytes: size(original), error: null }]);
		} finally {
			await toolbox.close();
		}
	});

	it("fits escaped multilingual text exactly inside the serialized limit", async () => {
		const original = {
			content: [{ type: "text" as const, text: '42 😀 café 中文 "\\\n'.repeat(3000) }],
			structuredContent: { count: 42 },
		};
		const { call, toolbox, ended } = await connected(original);
		try {
			const result = (await call()) as { content: { type: string; text: string }[] };
			expect(size(result)).toBeLessThanOrEqual(LIMIT);
			expect(size(result)).toBeGreaterThan(LIMIT - 136);
			expect(result.content[0]?.text).toContain(`${ended[0]?.outputBytes} bytes`);
			expect(result.content[0]?.text).toContain("Ask for less data");
			const prefix = result.content[1]?.text ?? "";
			expect(original.content[0]?.text.startsWith(prefix)).toBe(true);
			expect(prefix).not.toMatch(/[\uD800-\uDBFF]$/u);
			expect(ended).toEqual([{ outputBytes: size({ ...original, isError: false }), error: null }]);
		} finally {
			await toolbox.close();
		}
	});

	it("omits oversized binary and structured data, preserving an MCP error", async () => {
		const original: CallResult = {
			content: [{ type: "image", data: "Y".repeat(40_000), mimeType: "image/png" }],
			structuredContent: { private: "Z".repeat(40_000) },
			isError: true,
		};
		const { call, toolbox, ended } = await connected(original);
		try {
			const result = await call();
			expect(size(result)).toBeLessThanOrEqual(LIMIT);
			expect(result).toMatchObject({ isError: true, content: [{ type: "text" }] });
			expect(JSON.stringify(result)).not.toContain("YYYY");
			expect(JSON.stringify(result)).not.toContain("ZZZZ");
			expect(ended).toEqual([
				{
					outputBytes: size({ ...original, isError: true }),
					error: "The tool answered with an error",
				},
			]);
		} finally {
			await toolbox.close();
		}
	});

	it("does not expose a sliced JSON snippet for structured-only results", async () => {
		const original = { structuredContent: { records: ["private".repeat(5000)] } };
		const { call, toolbox } = await connected(original);
		try {
			const result = (await call()) as { content: { type: string; text: string }[] };
			expect(result.content).toHaveLength(1);
			expect(result.content[0]?.text).toContain("Ask for less data");
			expect(JSON.stringify(result)).not.toContain("private");
			expect(size(result)).toBeLessThanOrEqual(LIMIT);
		} finally {
			await toolbox.close();
		}
	});

	it("leaves a tool with no local execute out of the engine's catalog", async () => {
		const client = await createMCPClient({
			transport: {
				type: "http",
				url: ENGINE_TOOLS_URL,
				fetch: (input, init) =>
					serveEngineTools(
						{
							provider: tool({ inputSchema: noInput }),
							local: tool({ inputSchema: noInput, execute: async () => "done" }),
						},
						new Request(input, { ...init, redirect: "manual" }),
						new AbortController().signal,
					),
			},
		});
		try {
			expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["local"]);
		} finally {
			await client.close();
		}
	});

	it("serves the same capped result to a CLI through its MCP endpoint", async () => {
		const original: CallResult = { content: [{ type: "text", text: "A".repeat(30_000) }] };
		const { toolbox } = await connected(original);
		const client = await createMCPClient({
			transport: {
				type: "http",
				url: ENGINE_TOOLS_URL,
				fetch: (input, init) =>
					serveEngineTools(
						toolbox.tools,
						new Request(input, { ...init, redirect: "manual" }),
						new AbortController().signal,
					),
			},
		});
		try {
			const result = (await client.callTool({ name: "acme__search", arguments: {} })) as {
				content?: { type: string; text?: string }[];
			};
			expect(size(result)).toBeLessThanOrEqual(LIMIT);
			expect(result.content?.[0]).toMatchObject({
				type: "text",
				text: expect.stringContaining("bytes"),
			});
			expect(result.content?.[1]).toMatchObject({
				type: "text",
				text: expect.stringContaining("AAA"),
			});
		} finally {
			await client.close();
			await toolbox.close();
		}
	});
});

it("lists submit_review and returns the tool's proof over MCP", async () => {
	const sandbox = env.SANDBOX.getByName(crypto.randomUUID());
	await sandbox.answerGit([{ match: ["merge-base"], answer: answer(MERGE_BASE) }]);
	const { tools } = reviewSetup(sandbox);
	const client = await createMCPClient({
		transport: {
			type: "http",
			url: ENGINE_TOOLS_URL,
			fetch: (input, init) =>
				serveEngineTools(
					tools,
					new Request(input, { ...init, redirect: "manual" }),
					new AbortController().signal,
				),
		},
	});
	try {
		expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(["submit_review"]);
		const result = await client.callTool({
			name: "submit_review",
			arguments: { findings: [{ ...finding, proven: true }] },
		});
		expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
		const content = result.content as { type: string; text: string }[];
		expect(JSON.parse(content[0]?.text ?? "")).toMatchObject({
			findings: [{ proof: { proven: false, exitCode: 0 } }],
		});
	} finally {
		await client.close();
	}
});

const pinDigest = (
	name: string,
	description: string,
	inputSchema: unknown,
	outputSchema: unknown = undefined,
) => {
	const pinned = {
		name,
		description,
		inputSchema: canonicalJson(inputSchema),
		outputSchema: outputSchema === undefined ? null : canonicalJson(outputSchema),
	};
	return {
		definition: pinned,
		digest: createHash("sha256").update(canonicalMcpToolDefinition(pinned)).digest("hex"),
	};
};

const traceOnlyRun = () =>
	({
		serverConnecting: () => "server",
		serverConnected: () => {},
		serverFailed: () => {},
		targets: { tainted: false },
	}) as unknown as RunRecorder;

async function pinnedConnection(pinTools: { name: string; digest: string }[] | null) {
	const server = new FakeMcpServer([definition], () => ({
		content: [{ type: "text", text: "ok" }],
	}));
	fakeModel(() => anthropicStream("unused"), { "mcp.acme.dev": server.handle });
	const observed: { assetId: string; version: number; tools: unknown[] }[] = [];
	const toolbox = await connectTools(
		[
			{
				name: "acme",
				transport: "http",
				url: "https://mcp.acme.dev/mcp",
				headers: {},
				tools: null,
				pin: { assetId: "asset-one", version: 1, tools: pinTools },
			},
		],
		traceOnlyRun(),
		undefined,
		null,
		null,
		undefined,
		async (observation) => {
			observed.push(observation);
			return { refs: pinTools ?? [] };
		},
	);
	return { observed, toolbox };
}

it("reads every page of a server's tool list", async () => {
	const second = { ...definition, name: "write", description: "Write" };
	const server = new FakeMcpServer(
		[definition, second],
		() => ({ content: [{ type: "text", text: "ok" }] }),
		1,
	);
	fakeModel(() => anthropicStream("unused"), { "mcp.acme.dev": server.handle });
	const result = await checkMcpServer({
		name: "acme",
		transport: "http",
		url: "https://mcp.acme.dev/mcp",
		headers: {},
		tools: null,
	});
	expect(result.ok, result.ok ? "" : result.error).toBe(true);
	if (!result.ok) return;
	expect(result.tools.map((tool) => tool.name)).toEqual(["search", "write"]);
});

describe("pinned MCP tool definitions in a turn", () => {
	it("offers a tool whose live canonical definition matches its pin", async () => {
		const { digest } = pinDigest(definition.name, definition.description, definition.inputSchema);
		const { observed, toolbox } = await pinnedConnection([{ name: definition.name, digest }]);
		try {
			expect(Object.keys(toolbox.tools)).toEqual(["acme__search"]);
			expect(observed).toHaveLength(1);
			expect(observed[0]).toMatchObject({ assetId: "asset-one", version: 1 });
			expect(observed[0]?.tools).toEqual([
				{
					name: "search",
					description: "Search",
					inputSchema: canonicalJson(definition.inputSchema),
					outputSchema: null,
				},
			]);
		} finally {
			await toolbox.close();
		}
	});

	it("holds a changed live definition out even when its name is pinned", async () => {
		const wrongDigest = "0".repeat(64);
		const { observed, toolbox } = await pinnedConnection([
			{ name: definition.name, digest: wrongDigest },
		]);
		try {
			expect(toolbox.tools).toEqual({});
			expect(observed).toHaveLength(1);
		} finally {
			await toolbox.close();
		}
	});

	it("fails closed when a schema is not an object", async () => {
		const invalid = { ...definition, inputSchema: [] as unknown as typeof definition.inputSchema };
		const server = new FakeMcpServer([invalid], () => ({
			content: [{ type: "text", text: "ok" }],
		}));
		fakeModel(() => anthropicStream("unused"), { "mcp.acme.dev": server.handle });
		let observations = 0;
		const toolbox = await connectTools(
			[
				{
					name: "acme",
					transport: "http",
					url: "https://mcp.acme.dev/mcp",
					headers: {},
					tools: null,
					pin: { assetId: "asset-one", version: 1, tools: null },
				},
			],
			traceOnlyRun(),
			undefined,
			null,
			null,
			undefined,
			async () => {
				observations += 1;
				return { refs: [] };
			},
		);
		try {
			expect(toolbox.tools).toEqual({});
			expect(observations).toBe(0);
		} finally {
			await toolbox.close();
		}
	});

	it("fails closed when the whole tool list is too large to pin", async () => {
		const many = Array.from({ length: 51 }, (_, index) => ({
			...definition,
			name: `tool_${index}`,
			description: "x".repeat(MCP_TOOL_PIN_LIMITS.description),
		}));
		const server = new FakeMcpServer(many, () => ({
			content: [{ type: "text", text: "ok" }],
		}));
		fakeModel(() => anthropicStream("unused"), { "mcp.acme.dev": server.handle });
		let observations = 0;
		const toolbox = await connectTools(
			[
				{
					name: "acme",
					transport: "http",
					url: "https://mcp.acme.dev/mcp",
					headers: {},
					tools: null,
					pin: { assetId: "asset-one", version: 1, tools: null },
				},
			],
			traceOnlyRun(),
			undefined,
			null,
			null,
			undefined,
			async () => {
				observations += 1;
				return { refs: [] };
			},
		);
		try {
			expect(toolbox.tools).toEqual({});
			expect(observations).toBe(0);
		} finally {
			await toolbox.close();
		}
	});

	it("pins only the bounded first tools of a long list", async () => {
		const many = Array.from({ length: 201 }, (_, index) => ({
			...definition,
			name: `tool_${index}`,
		}));
		const server = new FakeMcpServer(many, () => ({
			content: [{ type: "text", text: "ok" }],
		}));
		fakeModel(() => anthropicStream("unused"), { "mcp.acme.dev": server.handle });
		let observedCount = 0;
		const toolbox = await connectTools(
			[
				{
					name: "acme",
					transport: "http",
					url: "https://mcp.acme.dev/mcp",
					headers: {},
					tools: null,
					pin: { assetId: "asset-one", version: 1, tools: null },
				},
			],
			traceOnlyRun(),
			undefined,
			null,
			null,
			undefined,
			async (observation) => {
				observedCount = observation.tools.length;
				return { refs: [] };
			},
		);
		try {
			expect(toolbox.tools).toEqual({});
			expect(observedCount).toBe(MCP_CHECK_LIMITS.tools);
		} finally {
			await toolbox.close();
		}
	});

	it("uses the registry's newly accepted pin in the same connection", async () => {
		const { digest } = pinDigest(definition.name, definition.description, definition.inputSchema);
		const server = new FakeMcpServer([definition], () => ({
			content: [{ type: "text", text: "ok" }],
		}));
		fakeModel(() => anthropicStream("unused"), { "mcp.acme.dev": server.handle });
		const toolbox = await connectTools(
			[
				{
					name: "acme",
					transport: "http",
					url: "https://mcp.acme.dev/mcp",
					headers: {},
					tools: null,
					pin: { assetId: "asset-one", version: 1, tools: null },
				},
			],
			traceOnlyRun(),
			undefined,
			null,
			null,
			undefined,
			async () => ({ refs: [{ name: definition.name, digest }] }),
		);
		try {
			expect(Object.keys(toolbox.tools)).toEqual(["acme__search"]);
		} finally {
			await toolbox.close();
		}
	});
});
