import { env } from "cloudflare:workers";
import { TOOL_CALLS_PER_PAGE } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";
// Loads the registry before the tests. Otherwise the first test waits for it, on its own time limit.
import "./worker";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

const ADA = "user-ada";
const GRACE = "user-grace";

async function turn(member: string, stub = registry()) {
	const agent = await stub.createAgent({
		name: member === ADA ? "Ada reviewer" : "Grace reviewer",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
	});
	await stub.saveProviderKey({ provider: "anthropic", key: "sk-ant-api03-abcdefgh" }, "Ada");
	const conversation = (await stub.startConversation(agent.id, member))?.id ?? "";
	const begun = await stub.beginTurn(conversation, "Hello");
	if ("status" in begun) throw new Error(begun.message);
	return { stub, agent, conversation, runId: begun.runId };
}

function call(overrides: Record<string, unknown> = {}) {
	const startedAt = Date.now() - 1000;
	return {
		id: crypto.randomUUID(),
		server: "tracker",
		tool: "search_issues",
		step: 0,
		status: "ok" as const,
		startedAt,
		endedAt: startedAt + 20,
		inputBytes: 42,
		outputBytes: 120,
		...overrides,
	};
}

describe("tool calls", () => {
	it("records calls idempotently and lists them newest first with their agent", async () => {
		const { stub, runId, agent } = await turn(ADA);
		const first = call({ startedAt: 1000, endedAt: 1010 });
		const second = call({
			server: "docs",
			tool: "lookup",
			step: 3,
			startedAt: 2000,
			endedAt: 2100,
			ruleId: "rule-1",
			ruleEffect: "allow",
		});
		expect(await stub.recordToolCalls(runId, [first, second, first])).toBe(true);

		expect(await stub.listToolCalls()).toEqual([
			expect.objectContaining({
				...second,
				runId,
				agentId: agent.id,
				agentName: "Ada reviewer",
			}),
			expect.objectContaining({ ...first, runId, agentId: agent.id, agentName: "Ada reviewer" }),
		]);
		expect(await stub.listToolCalls()).toHaveLength(2);
	});

	it("keeps member visibility to the runs they started and filters across agent server and tool", async () => {
		const stub = registry();
		const ada = await turn(ADA, stub);
		const grace = await turn(GRACE, stub);
		await stub.recordToolCalls(ada.runId, [call({ tool: "lookupXall", startedAt: 1000 })]);
		await stub.recordToolCalls(grace.runId, [
			call({ server: "docs", tool: "lookup_all", status: "error", startedAt: 2000 }),
		]);

		expect(await stub.listToolCalls({ startedBy: ADA })).toEqual([
			expect.objectContaining({ runId: ada.runId, agentName: "Ada reviewer" }),
		]);
		expect(await stub.listToolCalls({ filter: { search: "grace" } })).toEqual([
			expect.objectContaining({ runId: grace.runId }),
		]);
		expect(await stub.listToolCalls({ filter: { search: "docs" } })).toEqual([
			expect.objectContaining({ runId: grace.runId }),
		]);
		expect(await stub.listToolCalls({ filter: { search: "lookup_all" } })).toEqual([
			expect.objectContaining({ runId: grace.runId }),
		]);
		expect(await stub.listToolCalls({ filter: { status: "error" } })).toEqual([
			expect.objectContaining({ runId: grace.runId }),
		]);
		expect(await stub.listToolCalls({ filter: { search: "missing" } })).toEqual([]);

		// Every word, in any order, over the agent's name, the server and the tool.
		expect(await stub.listToolCalls({ filter: { search: "lookup_all  grace docs" } })).toEqual([
			expect.objectContaining({ runId: grace.runId }),
		]);
		expect(await stub.listToolCalls({ filter: { search: "reviewer ada lookup" } })).toEqual([
			expect.objectContaining({ runId: ada.runId }),
		]);
		expect(await stub.listToolCalls({ filter: { search: "ada docs" } })).toEqual([]);
		expect(await stub.listToolCalls({ filter: { search: "docs ".repeat(20) } })).toHaveLength(1);
		expect(await stub.listToolCalls({ filter: { search: `${"docs ".repeat(25)}no` } })).toEqual([]);
		expect(await stub.listToolCalls({ filter: { search: "docs ".repeat(40) } })).toHaveLength(1);
		// More different words than a statement takes values.
		const letters = "lookup_all"
			.split("")
			.flatMap((a) => "docs".split("").map((b) => `${a} ${b}`))
			.join(" ");
		expect(await stub.listToolCalls({ filter: { search: letters } })).toHaveLength(1);

		// Names as people type them: without the letters SQLite's lower leaves alone, or in capitals.
		const isik = await stub.createAgent({
			name: "Işık Straße Łódź 東京都",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
		});
		const own = (await stub.startConversation(isik.id, GRACE))?.id ?? "";
		const begun = await stub.beginTurn(own, "Hello");
		if ("status" in begun) throw new Error(begun.message);
		await stub.recordToolCalls(begun.runId, [call({ tool: "fetch", startedAt: 2500 })]);
		for (const typed of ["isik", "IŞIK", "strasse", "lodz", "京都"])
			expect(await stub.listToolCalls({ filter: { search: typed } })).toEqual([
				expect.objectContaining({ agentName: "Işık Straße Łódź 東京都" }),
			]);

		// SQLite in a Durable Object refuses a LIKE pattern of more than 50 bytes.
		const long = "export_every_open_issue_of_the_workspace_as_a_table";
		await stub.recordToolCalls(grace.runId, [call({ tool: long, startedAt: 3000 })]);
		expect(await stub.listToolCalls({ filter: { search: long.toUpperCase() } })).toEqual([
			expect.objectContaining({ tool: long }),
		]);
		expect(await stub.listToolCalls({ filter: { search: `${long}s` } })).toEqual([]);
	});

	it("pages with a cursor and exports the same visible rows", async () => {
		const { stub, runId } = await turn(ADA);
		// Many start in the same millisecond, so a page ends between two that only their ids order.
		const calls = Array.from({ length: TOOL_CALLS_PER_PAGE + 10 }, (_, index) =>
			call({ startedAt: 1000 + (index % 2), endedAt: 2000, status: index ? "ok" : "error" }),
		);
		await stub.recordToolCalls(runId, calls);
		const newestFirst = calls
			.toSorted((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? 1 : -1))
			.map(({ id }) => id);

		const first = await stub.listToolCalls();
		expect(first.map(({ id }) => id)).toEqual(newestFirst.slice(0, TOOL_CALLS_PER_PAGE));
		const last = first.at(-1);
		if (!last) throw new Error("The first page is empty");
		const rest = await stub.listToolCalls({
			filter: { before: { startedAt: last.startedAt, id: last.id } },
		});
		expect(rest.map(({ id }) => id)).toEqual(newestFirst.slice(TOOL_CALLS_PER_PAGE));

		const exported = await stub.exportToolCalls({});
		expect(exported.map(({ id }) => id)).toEqual(newestFirst);
		expect(await stub.exportToolCalls({ filter: { status: "error" } })).toEqual([
			expect.objectContaining({ id: calls[0]?.id }),
		]);
		expect(await stub.exportToolCalls({ startedBy: GRACE })).toEqual([]);
	});

	it("outlives its conversation and stays inside its workspace", async () => {
		const { stub, runId, conversation } = await turn(ADA);
		const recorded = call();
		await stub.recordToolCalls(runId, [recorded]);
		await stub.removeConversation(conversation, ADA);

		expect(await stub.listToolCalls()).toEqual([expect.objectContaining({ id: recorded.id })]);
		const elsewhere = registry();
		expect(await elsewhere.listToolCalls()).toEqual([]);
		expect(await elsewhere.recordToolCalls(runId, [call()])).toBe(false);
	});
});
