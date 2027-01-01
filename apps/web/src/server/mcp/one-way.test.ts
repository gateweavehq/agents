import type { Client } from "@modelcontextprotocol/client";
import { Client as McpClient, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { expect, it } from "vitest";
import type { CodeAccess } from "./code-tools";
import { createExternalAgentsServer } from "./external-tools";
import { connect } from "./test-client";
import type { AgentsAccess } from "./tools";

// The rule: an agent may stop things and lower a limit. Starting again, raising or removing a
// limit and switching a rule off are for a signed-in person. A new tool fails here until it is
// listed with what it can do. A tool that resumes, raises, removes or switches off does not
// belong in the list at all: it belongs on a page a signed-in person uses.

/** `reads` changes nothing. `starts a run` is new work, which a paused agent refuses. */
type May = "reads" | "starts a run";

const OPERATOR: Record<string, May> = {
	list_workspaces: "reads",
	read_wiki_structure: "reads",
	read_wiki_contents: "reads",
	ask_wiki_question: "reads",
	list_wiki_repos: "reads",
	run_agent: "starts a run",
	get_run: "reads",
	list_code_repositories: "reads",
	read_file: "reads",
	read_pull_request: "reads",
	read_pull_request_diff: "reads",
	list_tree: "reads",
	list_pull_requests: "reads",
};

const EXTERNAL: Record<string, May> = { list_workspaces: "reads", get_run: "reads" };

const ARGUMENTS: Record<string, Record<string, unknown>> = {
	list_workspaces: {},
	read_wiki_structure: { repoName: "acme/app" },
	read_wiki_contents: { repoName: "acme/app" },
	ask_wiki_question: { repoName: "acme/app", question: "Where is sign-in?" },
	list_wiki_repos: {},
	run_agent: { workspace: "acme", agent: "Coder", task: "Fix it", requestId: "one" },
	get_run: { workspace: "acme", runId: "run-1" },
	list_code_repositories: {},
	list_tree: { workspace: "acme", repository: "acme/app", ref: "main" },
	list_pull_requests: { workspace: "acme", repository: "acme/app" },
	read_file: { workspace: "acme", repository: "acme/app", path: "README.md" },
	read_pull_request: { workspace: "acme", repository: "acme/app", number: 1 },
	read_pull_request_diff: {
		workspace: "acme",
		repository: "acme/app",
		number: 1,
		head_sha: "a".repeat(40),
		base_sha: "b".repeat(40),
	},
};

/** Access that notes each start of work: the one way these tools can change anything. */
function watched() {
	const started: string[] = [];
	const access: AgentsAccess = {
		workspaces: async () => [],
		wikis: async () => [],
		wikiRepos: async () => [],
		startTask: async ({ requestId }) => {
			started.push(requestId);
			return { status: "refused", message: "not in this test" };
		},
		runOf: async () => ({ status: "refused", message: "not in this test" }),
	};
	return { access, started };
}

const code: CodeAccess = {
	repositories: async () => ({ content: [] }),
	readFile: async () => ({ content: [] }),
	readPullRequest: async () => ({ content: [] }),
	readPullRequestDiff: async () => ({ content: [] }),
	listPullRequests: async () => ({ content: [] }),
	listTree: async () => ({ content: [] }),
};

async function connectExternal(access: AgentsAccess) {
	const handler = createMcpHandler(() =>
		createExternalAgentsServer(access, (_name, _input, call) => call()),
	);
	const client = new McpClient({ name: "test", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL("https://agents.example.com/mcp/external"), {
			fetch: (url, init) => handler.fetch(new Request(url, init)),
		}),
	);
	return client;
}

async function holds(client: Client, expected: Record<string, May>, started: string[]) {
	const { tools } = await client.listTools();
	expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(expected).sort());
	for (const tool of tools) {
		const may = expected[tool.name];
		expect(tool.annotations?.readOnlyHint, tool.name).toBe(may === "reads");
		const before = started.length;
		await client.callTool({ name: tool.name, arguments: ARGUMENTS[tool.name] });
		expect(started.length - before, tool.name).toBe(may === "reads" ? 0 : 1);
	}
	await client.close();
}

it("offers no operator tool that resumes, raises a limit or switches a rule off", async () => {
	const { access, started } = watched();
	// Every scope and deployment flag, so every tool the server can register is offered.
	await holds(await connect(access, true, code, true), OPERATOR, started);
});

it("offers external clients tools that only read", async () => {
	const { access, started } = watched();
	await holds(await connectExternal(access), EXTERNAL, started);
});
