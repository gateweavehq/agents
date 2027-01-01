import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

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
		const second = call({ server: "docs", tool: "lookup", startedAt: 2000, endedAt: 2100 });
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
		const older = call({ startedAt: 1000, endedAt: 1001 });
		const newer = call({ startedAt: 2000, endedAt: 2001 });
		await stub.recordToolCalls(runId, [older, newer]);

		expect(
			await stub.listToolCalls({
				filter: { before: { startedAt: newer.startedAt, id: newer.id } },
			}),
		).toEqual([expect.objectContaining({ id: older.id })]);
		const exported = await stub.exportToolCalls({});
		expect(exported.map((each) => each.id)).toEqual([newer.id, older.id]);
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
