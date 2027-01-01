/**
 * Every tool the MCP servers can offer, as their tools/list shows it to a client: the JSON Schema of
 * its input and of its output. tool-schemas.test.ts compares them with mcp-tool-schemas.json,
 * recorded from the zod schemas before the move (AGT-391): a change here is a change in what every
 * MCP client, and the model behind it, reads.
 */
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
	createMcpHandler,
	type McpServer,
	type StandardSchemaV1,
} from "@modelcontextprotocol/server";
import type { CodeAccess } from "./code-tools";
import { createExternalAgentsServer } from "./external-tools";
import { type AgentsAccess, createAgentsServer } from "./tools";

const NO_ACCESS: AgentsAccess = {
	workspaces: async () => [],
	wikis: async () => [],
	wikiRepos: async () => [],
	startTask: async () => ({ status: "refused" as const, message: "not in this test" }),
	runOf: async () => ({ status: "refused" as const, message: "not in this test" }),
} as unknown as AgentsAccess;

const NO_CODE: CodeAccess = {
	repositories: async () => ({ content: [] }),
	readFile: async () => ({ content: [] }),
	readPullRequest: async () => ({ content: [] }),
	readPullRequestDiff: async () => ({ content: [] }),
	listPullRequests: async () => ({ content: [] }),
	listTree: async () => ({ content: [] }),
} as unknown as CodeAccess;

async function listed(server: () => McpServer): Promise<Record<string, unknown>> {
	const handler = createMcpHandler(server);
	const client = new Client({ name: "test", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL("https://agents.example.com/mcp"), {
			fetch: (url, init) => handler.fetch(new Request(url, init)),
		}),
	);
	const { tools } = await client.listTools();
	await client.close();
	return Object.fromEntries(
		tools.map((tool) => [
			tool.name,
			{ inputSchema: tool.inputSchema, outputSchema: tool.outputSchema },
		]),
	);
}

const SERVERS: readonly [string, () => McpServer][] = [
	["agents", () => createAgentsServer(NO_ACCESS, true, NO_CODE, [], true)],
	["agents", () => createAgentsServer(NO_ACCESS, false, null, [], false)],
	["external", () => createExternalAgentsServer(NO_ACCESS, (_name, _input, call) => call())],
];

/** Each tool's schemas by server and name, with every tool a server can register. */
export async function mcpToolSchemas(): Promise<Record<string, Record<string, unknown>>> {
	const out: Record<string, Record<string, unknown>> = {};
	for (const [server, create] of SERVERS) {
		out[server] ??= {};
		const tools = out[server];
		for (const [name, schemas] of Object.entries(await listed(create))) tools[name] ??= schemas;
	}
	return out;
}

type Checked = StandardSchemaV1<unknown, unknown> | undefined;

/** Each tool's input check, by server and name, as registerTool keeps it. */
export function mcpToolInputs(): Record<string, Record<string, Checked>> {
	const out: Record<string, Record<string, Checked>> = {};
	for (const [server, create] of SERVERS) {
		out[server] ??= {};
		const tools = out[server];
		const registered = (
			create() as unknown as { _registeredTools: Record<string, { inputSchema?: Checked }> }
		)._registeredTools;
		for (const [name, tool] of Object.entries(registered)) tools[name] ??= tool.inputSchema;
	}
	return out;
}
