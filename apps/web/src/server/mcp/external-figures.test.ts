import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { afterEach, expect, it, vi } from "vitest";
import { createExternalAgentsServer } from "./external-tools";
import { type Figures, figuresFor } from "./figures";
import type { AgentsAccess } from "./tools";

afterEach(() => {
	vi.unstubAllGlobals();
});

const settings = {
	POSTHOG_AI_PROJECT_TOKEN: "project-token",
	POSTHOG_AI_HOST: "https://capture.example",
};

function externalClient() {
	const audit = vi.fn();
	const runOf = vi.fn(async () => ({ status: "ok" as const, message: "private-result" }));
	const access: AgentsAccess = {
		workspaces: async () => [],
		wikis: async () => [],
		wikiRepos: async () => [],
		startTask: async () => ({ status: "refused" }),
		runOf,
	};

	async function connect(observer?: () => Figures | undefined) {
		const handler = createMcpHandler(() =>
			createExternalAgentsServer(
				access,
				(name, input, call) => {
					audit(name, input);
					return call();
				},
				observer?.(),
			),
		);
		const client = new Client({ name: "test", version: "1.0.0" });
		await client.connect(
			new StreamableHTTPClientTransport(new URL("https://agents.example.com/mcp/external"), {
				fetch: (url, init) => handler.fetch(new Request(url, init)),
			}),
		);
		return client;
	}

	return { connect, audit, runOf };
}

it("keeps a cached model out of the external audit and lookup after opt-out", async () => {
	const send = vi.fn();
	vi.stubGlobal("fetch", send);
	const wait = vi.fn();
	const { connect, audit, runOf } = externalClient();
	let figures = figuresFor(settings, wait);
	const client = await connect(() => figures);
	try {
		const name = "get_run";
		const listed = (await client.listTools()).tools.find((tool) => tool.name === name);
		expect(listed?.inputSchema.properties).toHaveProperty("llm_model");
		const input = { workspace: "private-workspace", runId: "private-run" };
		const cached = { ...input, llm_model: "gpt-5.4" };
		figures = figuresFor({ ...settings, POSTHOG_DISABLED: "1" }, wait);
		const result = await client.callTool({ name, arguments: cached });
		expect(result.structuredContent).toEqual({ status: "ok", message: "private-result" });
		const invalid = await client.callTool({ name, arguments: { ...cached, runId: "" } });
		expect(invalid.isError).toBe(true);
		await expect(client.callTool({ name: "run_agent", arguments: cached })).rejects.toThrow(
			"Tool run_agent not found",
		);
		expect(audit.mock.calls).toStrictEqual([[name, input]]);
		expect(runOf.mock.calls).toStrictEqual([[input]]);
		for (const { inputSchema } of (await client.listTools()).tools)
			expect(inputSchema.properties).not.toHaveProperty("llm_model");
		expect(wait).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	} finally {
		await client.close();
	}
});

it("attributes external get_run without putting the model in the audit or lookup input", async () => {
	const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null));
	vi.stubGlobal("fetch", send);
	const pending: Promise<void>[] = [];
	const figures = figuresFor(settings, (p) => pending.push(p));
	const { connect, audit, runOf } = externalClient();
	const plain = await connect();
	const observed = await connect(() => figures);
	try {
		const original = (await plain.listTools()).tools;
		const advertised = (await observed.listTools()).tools;
		expect(original.map((tool) => tool.name).sort()).toEqual(["get_run", "list_workspaces"]);
		expect(advertised.map((tool) => tool.name)).toEqual(original.map((tool) => tool.name));
		for (const [index, { inputSchema }] of advertised.entries()) {
			const before = original[index]?.inputSchema;
			expect(before?.properties ?? {}).not.toHaveProperty("llm_model");
			expect(inputSchema.properties?.["llm_model"]).toMatchObject({ type: "string" });
			expect(inputSchema.required ?? []).toEqual(before?.required ?? []);
		}

		const input = { workspace: "private-workspace", runId: "private-run" };
		const result = await observed.callTool({
			name: "get_run",
			arguments: { ...input, llm_model: "claude-sonnet-4-5" },
		});
		expect(result.structuredContent).toEqual({ status: "ok", message: "private-result" });
		expect(audit.mock.calls).toStrictEqual([["get_run", input]]);
		expect(runOf.mock.calls).toStrictEqual([[input]]);
		await Promise.all(pending);
		expect(send).toHaveBeenCalledTimes(1);
		expect(send.mock.calls[0]?.[0].href).toBe("https://capture.example/batch/");
		const body = String(send.mock.calls[0]?.[1].body);
		expect(body).not.toMatch(/private-|\$mcp_parameters|\$mcp_response|\$mcp_input_keys/);
		expect(JSON.parse(body).batch).toMatchObject([
			{
				event: "$mcp_tool_call",
				properties: {
					$mcp_server_name: "gateweave-agents-external",
					$mcp_tool_name: "get_run",
					$mcp_is_error: false,
					$mcp_llm_model: "claude-sonnet-4-5",
					$mcp_llm_model_source: "self_reported",
				},
			},
		]);
	} finally {
		await Promise.all([plain.close(), observed.close()]);
	}
});
