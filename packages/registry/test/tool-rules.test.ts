import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Rules on MCP tool calls in the registry: writing them, their caps, and when they go inert.
// Evaluation itself is the model package's, and what enforcement does is the runtime's.

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

const RULE = {
	agentId: null,
	serverAssetId: null,
	toolName: null,
	effect: "refuse" as const,
	conditions: [],
	message: "Ask an owner first.",
};

/** A library MCP server whose first pin offers the tools named, accepted automatically. */
async function serverWithTools(stub: ReturnType<typeof registry>, tools: string[]) {
	const assetId = await stub.createMcpServer({
		name: `server-${crypto.randomUUID().slice(0, 8)}`,
		transport: "http",
		url: "https://mcp.example.dev/mcp",
		headers: [],
	});
	await stub.observeMcpTools({
		assetId,
		version: 1,
		tools: tools.map((name) => ({
			name,
			description: "",
			inputSchema: JSON.stringify({ type: "object" }),
			outputSchema: null,
		})),
	});
	return assetId;
}

describe("writing rules", () => {
	it("writes, edits and deletes a rule, oldest first", async () => {
		const stub = registry();
		const first = await stub.createToolRule({ ...RULE, message: "one" }, "Ada");
		const second = await stub.createToolRule({ ...RULE, effect: "allow", message: "two" }, "Ada");
		let rules = await stub.listToolRules();
		expect(rules.map((rule) => rule.id)).toEqual([first, second]);

		await stub.editToolRule(second, { ...RULE, effect: "refuse", message: "two again" }, "Ada");
		rules = await stub.listToolRules();
		expect(rules[1]?.message).toBe("two again");
		expect(rules[1]?.effect).toBe("refuse");

		await stub.deleteToolRule(first, "Ada");
		rules = await stub.listToolRules();
		expect(rules.map((rule) => rule.id)).toEqual([second]);
	});

	it("refuses a limit rule, which is not available yet", async () => {
		const stub = registry();
		// Asserted inside the isolate: a synchronous refusal that crosses the RPC boundary
		// rejects there as an unhandled promise.
		await runInDurableObject(stub, (instance) => {
			expect(() => instance.createToolRule({ ...RULE, effect: "limit" }, "Ada")).toThrow(
				/not available yet/,
			);
		});
	});

	it("refuses non-string values for the string operators, which could never fire", async () => {
		const stub = registry();
		for (const operator of ["contains", "not_contains", "prefix", "not_prefix"] as const) {
			for (const value of [5, true, null, { a: 1 }, ["x"]]) {
				await runInDurableObject(stub, (instance) => {
					expect(() =>
						instance.createToolRule(
							{ ...RULE, conditions: [{ pointer: "/url", operator, value }] },
							"Ada",
						),
					).toThrow(/compares strings/);
				});
			}
		}
		// String values save fine, for each of the four.
		for (const operator of ["contains", "not_contains", "prefix", "not_prefix"] as const) {
			await stub.createToolRule(
				{ ...RULE, conditions: [{ pointer: "/url", operator, value: "https://a.com" }] },
				"Ada",
			);
		}
	});

	it("still accepts arbitrary JSON values for equals and not_equals", async () => {
		const stub = registry();
		for (const value of [5, true, null, { a: 1 }, ["x"], "text"]) {
			await stub.createToolRule(
				{ ...RULE, conditions: [{ pointer: "/n", operator: "equals", value }] },
				"Ada",
			);
		}
		expect(await stub.listToolRules()).toHaveLength(6);
	});

	it("refuses the hundred-and-first rule", async () => {
		const stub = registry();
		for (let count = 0; count < 100; count++) {
			await stub.createToolRule(RULE, "Ada");
		}
		await runInDurableObject(stub, (instance) => {
			expect(() => instance.createToolRule(RULE, "Ada")).toThrow(/at most 100/);
		});
	});
});

describe("inert rules", () => {
	it("a rule naming a removed agent is inert", async () => {
		const stub = registry();
		const agent = await stub.createAgent({
			name: "Coder",
			description: "Writes the code.",
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
			environment: null,
			mcpServers: [],
			sandbox: true,
			engine: "claude-code",
			memory: false,
		});
		await stub.createToolRule({ ...RULE, agentId: agent.id }, "Ada");
		expect((await stub.listToolRuleStates())[0]?.inert).toBe(false);

		await stub.removeAgent(agent.id);
		expect((await stub.listToolRuleStates())[0]?.inert).toBe(true);
	});

	it("a rule naming a removed server is inert", async () => {
		const stub = registry();
		const serverAssetId = await serverWithTools(stub, ["search"]);
		await stub.createToolRule({ ...RULE, serverAssetId }, "Ada");
		expect((await stub.listToolRuleStates())[0]?.inert).toBe(false);

		await stub.removeFromLibrary(serverAssetId);
		expect((await stub.listToolRuleStates())[0]?.inert).toBe(true);
	});

	it("a rule naming a tool the current version no longer offers is inert, as after a rename", async () => {
		const stub = registry();
		const serverAssetId = await serverWithTools(stub, ["search"]);
		await stub.createToolRule({ ...RULE, serverAssetId, toolName: "search" }, "Ada");
		expect((await stub.listToolRuleStates())[0]?.inert).toBe(false);

		// The server's second version renamed it: the old name fires nothing ever again.
		await stub.editMcpServer({
			assetId: serverAssetId,
			transport: "http",
			url: "https://mcp.example.dev/v2",
			headers: [],
		});
		await stub.observeMcpTools({
			assetId: serverAssetId,
			version: 2,
			tools: [
				{
					name: "find",
					description: "",
					inputSchema: JSON.stringify({ type: "object" }),
					outputSchema: null,
				},
			],
		});
		expect((await stub.listToolRuleStates())[0]?.inert).toBe(true);
	});

	it("a rule that names nothing, or a tool on every server, stays live", async () => {
		const stub = registry();
		await serverWithTools(stub, ["search"]);
		await stub.createToolRule(RULE, "Ada");
		await stub.createToolRule({ ...RULE, toolName: "search" }, "Ada");
		const states = await stub.listToolRuleStates();
		expect(states).toHaveLength(2);
		expect(states.every((rule) => !rule.inert)).toBe(true);
	});
});
