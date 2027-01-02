import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { afterEach, expect, it, vi } from "vitest";
import { figuresFor } from "./figures";
import { connect } from "./test-client";
import { type AgentsAccess, createAgentsServer } from "./tools";

const settings = {
	POSTHOG_AI_PROJECT_TOKEN: "project-token",
	POSTHOG_AI_HOST: "https://capture.example",
};
const access: AgentsAccess = {
	workspaces: async () => [{ slug: "private-workspace", name: "private-result", role: "owner" }],
	wikis: async () => [],
	wikiRepos: async () => [],
	startTask: async ({ task }) => {
		if (task === "private-throw") throw new Error("private-exception");
		return { status: "refused", message: "private-refusal" };
	},
	runOf: async () => ({ status: "refused" }),
};

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("keeps only known client names and drops failed HTTP responses", async () => {
	const pending: Promise<void>[] = [];
	const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null, { status: 503 }));
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.stubGlobal("fetch", send);
	const record = figuresFor(settings, (p) => pending.push(p));
	for (const client of ["Cursor", "cursor-private-user", undefined]) {
		record?.({ name: "gateweave-agents", version: "1.0.0" }, "list_workspaces", client, 10);
	}
	await Promise.all(pending);
	expect(warn.mock.calls).toEqual(Array(3).fill(["PostHog MCP export failed"]));
	expect(
		send.mock.calls.map(
			([, init]) => JSON.parse(String(init.body)).batch[0].properties.$mcp_client_name,
		),
	).toEqual(["cursor", "other", "other"]);
});

it("preserves the answer even if the observer throws synchronously", async () => {
	const client = await connect(access, false, null, false, () => {
		throw new Error("observer failed");
	});
	try {
		const result = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(result.structuredContent).toEqual({ workspaces: await access.workspaces() });
	} finally {
		await client.close();
	}
});

it("exports exactly one content-free event for each registered handler", async () => {
	const pending: Promise<void>[] = [];
	// As Workers do: "error" is refused before anything is sent.
	const send = vi.fn(async (_url: URL, init: RequestInit) => {
		if (init.redirect === "error") throw new TypeError("Invalid redirect value.");
		return new Response(null);
	});
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.stubGlobal("fetch", send);
	const client = await connect(
		access,
		true,
		null,
		false,
		figuresFor(settings, (p) => pending.push(p)),
	);
	try {
		await client.listTools();
		const result = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(result.structuredContent).toEqual({ workspaces: await access.workspaces() });
		for (const task of ["private-task", "private-throw"]) {
			const failed = await client.callTool({
				name: "run_agent",
				arguments: {
					workspace: "private-workspace",
					agent: "private-agent",
					task,
					requestId: "private-id",
				},
			});
			expect(failed.isError).toBe(true);
		}
		await Promise.all(pending);
		expect(send).toHaveBeenCalledTimes(3);
		expect(warn).not.toHaveBeenCalled();
		for (const [index, [url, init]] of send.mock.calls.entries()) {
			expect(url.href).toBe("https://capture.example/batch/");
			expect(init.redirect).toBe("manual");
			expect(init.signal).toBeInstanceOf(AbortSignal);
			expect(JSON.stringify(init)).not.toContain("private-");
			expect(JSON.parse(String(init.body))).toEqual({
				api_key: "project-token",
				batch: [
					{
						event: "$mcp_tool_call",
						timestamp: expect.stringMatching(/^\d{4}-.*Z$/),
						properties: {
							distinct_id: expect.stringMatching(/^ses_[0-9a-f-]{36}$/),
							$session_id: expect.stringMatching(/^ses_[0-9a-f-]{36}$/),
							$mcp_source: "posthog_mcp_analytics",
							$process_person_profile: false,
							$mcp_tool_name: index === 0 ? "list_workspaces" : "run_agent",
							$mcp_duration_ms: expect.any(Number),
							$mcp_is_error: index !== 0,
							...(index === 0 ? {} : { $mcp_error_type: index === 1 ? "tool_error" : "exception" }),
							$mcp_client_name: "other",
							$mcp_server_name: "gateweave-agents",
							$mcp_server_version: "1.0.0",
						},
					},
				],
			});
		}
	} finally {
		await client.close();
	}
});

it("stays off in demo and without both a token and a secure ingestion origin", () => {
	for (const env of [
		{},
		{ POSTHOG_AI_HOST: settings.POSTHOG_AI_HOST },
		{ POSTHOG_AI_PROJECT_TOKEN: "token" },
		{ ...settings, POSTHOG_AI_PROJECT_TOKEN: " " },
		{ ...settings, POSTHOG_AI_HOST: "http://capture.example" },
		{ ...settings, AGENTS_DEMO: "1" },
	]) {
		expect(figuresFor(env, vi.fn())).toBeUndefined();
	}
});

it("returns the answer before sending and drops a failed request without retrying", async () => {
	const pending: Promise<void>[] = [];
	const send = vi.fn().mockRejectedValue(new Error("offline"));
	vi.stubGlobal("fetch", send);
	const client = await connect(
		access,
		false,
		null,
		false,
		figuresFor(settings, (p) => pending.push(p)),
	);
	try {
		const result = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(result.structuredContent).toEqual({ workspaces: await access.workspaces() });
		expect(send).not.toHaveBeenCalled();
		await Promise.all(pending);
		expect(send).toHaveBeenCalledTimes(1);
	} finally {
		await client.close();
	}
});

it("keeps all tools usable with no schema changes or requests when PostHog is disabled", async () => {
	const send = vi.fn();
	vi.stubGlobal("fetch", send);
	const wait = vi.fn();
	const figures = figuresFor({ ...settings, POSTHOG_DISABLED: "1" }, wait);
	expect(figures).toBeUndefined();
	const client = await connect(access, true, null, false, figures);
	try {
		const { tools } = await client.listTools();
		expect(tools.length).toBeGreaterThan(0);
		for (const { inputSchema } of tools)
			expect(inputSchema.properties).not.toHaveProperty("llm_model");
		const result = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(result.isError).not.toBe(true);

		expect(wait).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	} finally {
		await client.close();
	}
});

it("keeps a cached model argument out of tasks when PostHog is turned off between requests", async () => {
	const pending: Promise<void>[] = [];
	const wait = (task: Promise<void>) => pending.push(task);
	const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null));
	vi.stubGlobal("fetch", send);
	const startTask = vi.fn(async () => ({ status: "started" as const, runId: "private-run" }));
	let figures = figuresFor(settings, wait);
	const handler = createMcpHandler(() =>
		createAgentsServer({ ...access, startTask }, true, null, [], false, figures),
	);
	const client = new Client({ name: "test", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL("https://agents.example.com/mcp"), {
			fetch: (url, init) => handler.fetch(new Request(url, init)),
		}),
	);
	try {
		const name = "run_agent";
		const listed = (await client.listTools()).tools.find((tool) => tool.name === name);
		expect(listed?.inputSchema.properties).toHaveProperty("llm_model");
		const input = {
			workspace: "private-workspace",
			agent: "private-agent",
			task: "private-task",
			requestId: "private-id",
		};
		const cached = { llm_model: "gpt-5.4" };
		figures = figuresFor({ ...settings, POSTHOG_DISABLED: "1" }, wait);
		const result = await client.callTool({ name, arguments: { ...input, ...cached } });
		expect(result.structuredContent).toEqual({ status: "started", runId: "private-run" });
		const invalid = await client.callTool({ name, arguments: { ...input, ...cached, task: " " } });
		expect(invalid.isError).toBe(true);
		expect(startTask.mock.calls).toStrictEqual([[input]]);
		const list = await client.callTool({ name: "list_workspaces", arguments: cached });
		expect(list.structuredContent).toEqual({ workspaces: await access.workspaces() });
		for (const { inputSchema } of (await client.listTools()).tools)
			expect(inputSchema.properties).not.toHaveProperty("llm_model");
		expect(pending).toHaveLength(0);
		expect(send).not.toHaveBeenCalled();

		figures = figuresFor(settings, wait);
		await client.callTool({ name: "list_workspaces", arguments: cached });
		await Promise.all(pending);
		expect(send).toHaveBeenCalledTimes(1);
		expect(JSON.parse(String(send.mock.calls[0]?.[1].body)).batch).toMatchObject([
			{
				properties: {
					$mcp_tool_name: "list_workspaces",
					$mcp_llm_model: cached.llm_model,
					$mcp_llm_model_source: "self_reported",
				},
			},
		]);
	} finally {
		await client.close();
	}
});

it("lists an optional model argument only when opted in and keeps tool requirements intact", async () => {
	const pending: Promise<void>[] = [];
	const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null));
	vi.stubGlobal("fetch", send);
	const empty = async () => ({ content: [] });
	const code = {
		repositories: empty,
		readFile: empty,
		readPullRequest: empty,
		readPullRequestDiff: empty,
		listPullRequests: empty,
		listTree: empty,
	};
	const plain = await connect(access, true, code, true);
	const observed = await connect(
		access,
		true,
		code,
		true,
		figuresFor(settings, (p) => pending.push(p)),
	);
	try {
		const original = (await plain.listTools()).tools;
		const advertised = (await observed.listTools()).tools;
		expect(advertised.map((t) => t.name)).toEqual(original.map((t) => t.name));
		expect(advertised.map((tool) => tool.name)).toContain("read_pull_request_diff");
		for (const [index, tool] of advertised.entries()) {
			const before = original[index]?.inputSchema;
			const fields = tool.inputSchema.properties ?? {};
			expect(before?.properties ?? {}).not.toHaveProperty("llm_model");
			expect(fields.llm_model, tool.name).toMatchObject({ type: "string" });
			expect(Object.keys(fields).sort(), tool.name).toEqual(
				[...Object.keys(before?.properties ?? {}), "llm_model"].sort(),
			);
			expect(tool.inputSchema.required ?? []).toEqual(before?.required ?? []);
		}
		await Promise.all(pending);
		expect(send).not.toHaveBeenCalled();
	} finally {
		await Promise.all([plain.close(), observed.close()]);
	}
});

it("attributes calls on fresh HTTP servers and sends only the selected model and source", async () => {
	const pending: Promise<void>[] = [];
	const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null));
	vi.stubGlobal("fetch", send);
	const client = await connect(
		access,
		true,
		null,
		false,
		figuresFor(settings, (p) => pending.push(p)),
	);
	try {
		const cases = [
			{ model: "gpt-5.3-codex", reported: "claude-sonnet-4-5", source: "client_metadata" },
			{ model: undefined, reported: "claude-sonnet-4-5", source: "self_reported" },
			{ model: "gpt-6.1-sol", reported: undefined, source: "client_metadata" },
			{ model: "openai/gpt-9.96-luna", reported: "gpt-5.4", source: undefined },
			{ model: undefined, reported: "gpt-9.97-luna", source: undefined },
			{ model: "claude-sonnet-9-9", reported: undefined, source: undefined },
			{ model: undefined, reported: "gemini-9.8-flash", source: undefined },
			{ model: "anthropic/gpt-5.4", reported: undefined, source: undefined },
			{ model: "models/gpt-5.4", reported: undefined, source: undefined },
			{ model: "models/gemini-2.5-flash", reported: undefined, source: "client_metadata" },
			{ model: "gpt-6-luna", reported: undefined, source: "client_metadata" },
			{
				model: undefined,
				reported: "gpt-5.4-20260203",
				source: "self_reported",
				expected: "gpt-5.4",
			},
			{
				model: "OpenAI/GPT-5.4",
				reported: undefined,
				source: "client_metadata",
				expected: "openai/gpt-5.4",
			},
			{ model: "unknown", reported: "gemini-2.5-flash", source: "self_reported" },
			{ model: "private-deployment", reported: "gpt-5.4", source: undefined },
			{ model: "openai/sk-private", reported: undefined, source: undefined },
			{ model: undefined, reported: "gpt-5-private", source: undefined },
			{ model: undefined, reported: "447700900845", source: undefined },
			{ model: undefined, reported: "private.example.com", source: undefined },
			{ model: undefined, reported: "unknown", source: undefined },
			{ model: undefined, reported: " ", source: undefined },
			{ model: undefined, reported: "private@example.invalid", source: undefined },
			{ model: undefined, reported: undefined, source: undefined },
		];
		for (const { model, reported, source, expected } of cases) {
			const result = await client.callTool({
				name: "list_workspaces",
				arguments: { ...(reported !== undefined ? { llm_model: reported } : {}) },
				...(model
					? { _meta: { "x-codex-turn-metadata": { model, private: "private-secret" } } }
					: {}),
			});
			expect(result.isError).not.toBe(true);
			await Promise.all(pending);
			const body = String(send.mock.calls.at(-1)?.[1].body);
			expect(body).not.toMatch(
				/private|acme|llm_model":\s*"unknown|\$mcp_parameters|\$mcp_response|\$mcp_input_keys/,
			);
			const props = JSON.parse(body).batch[0].properties;
			expect(props.$mcp_llm_model).toBe(
				expected ??
					(source === "client_metadata"
						? model
						: source === "self_reported"
							? reported
							: undefined),
			);
			expect(props.$mcp_llm_model_source).toBe(source);
		}
		expect(send).toHaveBeenCalledTimes(cases.length);
	} finally {
		await client.close();
	}
});
