import { env } from "cloudflare:workers";
import { FakeGit } from "@gateweave/agents-github/testing";
import { getAgentByName } from "agents";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationName } from "../src";
import { anthropicStream, anthropicToolCall, ask, connect, fakeModel, KEY } from "./support";

afterEach(() => {
	vi.restoreAllMocks();
});

const SITE = {
	provider: "github" as const,
	externalId: "7",
	installationId: "files-installation",
	owner: "acme",
	name: "site",
	defaultBranch: "main",
	private: true,
};

/** A conversation in a Worker with no sandbox binding at all. */
async function conversation() {
	const workspaceId = crypto.randomUUID();
	const registry = env.REGISTRY.getByName(workspaceId);
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const [repositoryId = null] = await registry.syncRepositories([SITE]);
	const agent = await registry.createAgent({
		name: "Builder",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
		sandbox: false,
		files: true,
		repositoryId,
	});
	const conversationId = (await registry.startConversation(agent.id, "user-ada"))?.id ?? "";
	const stub = await getAgentByName(
		env.CONVERSATIONS,
		conversationName(workspaceId, conversationId),
	);
	return { registry, stub, conversationId };
}

describe("a conversation that works on files without a sandbox", () => {
	it("reads and edits the repository, runs no command, and opens a pull request", async () => {
		expect("SANDBOX" in (env as object)).toBe(false);
		const github = new FakeGit();
		await github.seed({ "docs/a.md": "hello\n", "test/a.test.ts": "test\n" });
		const requests = fakeModel(
			(call) => {
				if (call === 0) return anthropicToolCall("read_file", { path: "repo/docs/a.md" });
				if (call === 1) {
					return anthropicToolCall("write_file", {
						path: "repo/test/a.test.ts",
						content: "test again\n",
					});
				}
				if (call === 2) {
					return anthropicToolCall("open_pull_request", {
						title: "Fix the greeting",
						body: "The greeting was stale. Nothing was run.",
					});
				}
				return anthropicStream("The pull request is open.");
			},
			{ "api.github.com": github.fetch },
		);
		const { registry, stub, conversationId } = await conversation();
		const socket = await connect(stub);
		const turn = await ask(socket, "Update the greeting and propose it");
		socket.close();

		expect(turn).toMatchObject({ text: "The pull request is open.", error: null });
		const names = ((requests[0]?.body.tools ?? []) as { name: string }[])
			.map((tool) => tool.name)
			.sort();
		expect(names).toEqual([
			"delete_file",
			"edit_file",
			"find_files",
			"open_pull_request",
			"read_file",
			"search",
			"write_file",
		]);
		expect(JSON.stringify(requests[0]?.body.system)).toContain("cannot run commands");
		const openTool = (
			(requests[0]?.body.tools ?? []) as { name: string; description?: string }[]
		).find((tool) => tool.name === "open_pull_request");
		expect(openTool?.description).toContain("nothing was run");
		expect(openTool?.description).not.toContain("git add --all");
		expect(JSON.stringify(requests[1]?.body.messages)).toContain("hello");
		expect(github.filesAt(`gateweave/${conversationId}`)["test/a.test.ts"]).toBe("test again\n");
		expect(github.pulls).toHaveLength(1);
		expect(github.pulls[0]?.body).toContain(
			"No checks ran before this pull request: the agent worked without a machine.",
		);
		expect(github.pulls[0]?.body).toContain("test/a.test.ts");

		const [run] = await registry.listRuns();
		expect(run).toMatchObject({ status: "succeeded", sandboxSeconds: null });
		expect(run?.pullRequest).toMatchObject({ repository: "acme/site", number: 1, state: "open" });
		const head = run?.pullRequest?.head ?? "";
		expect(await registry.pullRequestNeedingEvidence("7", 1, head)).toEqual({
			owner: "acme",
			name: "site",
		});
		const trace = await stub.runTrace(run?.id ?? "");
		expect(trace.filter((span) => span.kind === "tool")).toMatchObject([
			{ status: "ok", server: "sandbox", tool: "read_file", error: null },
			{ status: "ok", server: "sandbox", tool: "write_file", error: null },
			{ status: "ok", server: "sandbox", tool: "open_pull_request", error: null },
		]);
	});
});
