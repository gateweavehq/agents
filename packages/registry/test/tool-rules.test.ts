import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { TOOL_RULE_CAPS } from "@gateweave/agents-model";
import { describe, expect, it, vi } from "vitest";
import type { ToolRuleInput } from "../src/tool-rules";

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

/** One call asking to be counted under a rule, with a span of its own. */
const use = (ruleId: string, limit: number, agentId = "coder") => ({
	runId: "run-1",
	spanId: crypto.randomUUID(),
	agentId,
	limits: [{ ruleId, limit }],
});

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
		// A clock set back: the rule written last is the oldest.
		const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
		const oldest = await stub.createToolRule(RULE, "Ada");
		clock.mockRestore();
		let rules = await stub.listToolRules();
		expect(rules.map((rule) => rule.id)).toEqual([oldest, first, second]);
		await stub.deleteToolRule(oldest, "Ada");

		await stub.editToolRule(second, { ...RULE, effect: "refuse", message: "two again" }, "Ada");
		rules = await stub.listToolRules();
		expect(rules[1]?.message).toBe("two again");
		expect(rules[1]?.effect).toBe("refuse");

		await stub.deleteToolRule(first, "Ada");
		rules = await stub.listToolRules();
		expect(rules.map((rule) => rule.id)).toEqual([second]);
	});

	it("refuses an edit that could not be written new, or of no rule, and leaves the rules alone", async () => {
		const stub = registry();
		const id = await stub.createToolRule(RULE, "Ada");
		const before = await stub.listToolRules();
		await runInDurableObject(stub, (instance) => {
			for (const [change, reason] of [
				[{ effect: "limit", limit: 0 }, /calls a day/],
				[{ message: " " }, /needs a message/],
				[{ conditions: [{ pointer: "url", operator: "exists" }] }, /JSON Pointer/],
			] as const) {
				expect(() =>
					instance.editToolRule(id, { ...RULE, ...change } as ToolRuleInput, "Ada"),
				).toThrow(reason);
			}
			expect(() => instance.editToolRule("no-such-rule", RULE, "Ada")).toThrow(/does not exist/);
		});
		expect(await stub.listToolRules()).toEqual(before);
	});

	it("takes a value up to the cap, counted as JSON, and refuses one character more", async () => {
		const stub = registry();
		// The two quotes count.
		const longest = "x".repeat(TOOL_RULE_CAPS.valueChars - 2);
		const withValue = (value: string) => ({
			...RULE,
			conditions: [{ pointer: "/url", operator: "equals" as const, value }],
		});
		const id = await stub.createToolRule(withValue(longest), "Ada");
		await runInDurableObject(stub, (instance) => {
			expect(() => instance.createToolRule(withValue(`${longest}x`), "Ada")).toThrow(/at most 512/);
			expect(() => instance.editToolRule(id, withValue(`${longest}x`), "Ada")).toThrow(
				/at most 512/,
			);
		});
		expect((await stub.listToolRules()).map((rule) => rule.conditions[0]?.value)).toEqual([
			longest,
		]);
	});

	it("lets a limit of one through once, and refuses the second call", async () => {
		const stub = registry();
		const ruleId = await stub.createToolRule({ ...RULE, effect: "limit", limit: 1 }, "Ada");
		expect((await stub.listToolRules())[0]).toMatchObject({ effect: "limit", limit: 1 });

		expect(await stub.consumeToolLimits(use(ruleId, 1))).toEqual({ admitted: true });
		expect(await stub.consumeToolLimits(use(ruleId, 1))).toEqual({ admitted: false, ruleId });
		// The refused call was not counted.
		expect((await stub.listToolRuleStates())[0]?.usedToday).toEqual([
			{ agentId: "coder", used: 1 },
		]);
	});

	it("gives one yes and one no to two calls at once", async () => {
		const stub = registry();
		const ruleId = await stub.createToolRule({ ...RULE, effect: "limit", limit: 1 }, "Ada");
		const verdicts = await Promise.all([
			stub.consumeToolLimits(use(ruleId, 1)),
			stub.consumeToolLimits(use(ruleId, 1)),
		]);
		expect(verdicts.map((verdict) => verdict.admitted).sort()).toEqual([false, true]);
	});

	it("counts a call once however often it is asked about", async () => {
		const stub = registry();
		const ruleId = await stub.createToolRule({ ...RULE, effect: "limit", limit: 2 }, "Ada");
		const call = use(ruleId, 2);
		await stub.consumeToolLimits(call);
		await stub.consumeToolLimits(call);
		expect((await stub.listToolRuleStates())[0]?.usedToday).toEqual([
			{ agentId: "coder", used: 1 },
		]);
	});

	it("counts each agent by itself", async () => {
		const stub = registry();
		const ruleId = await stub.createToolRule({ ...RULE, effect: "limit", limit: 1 }, "Ada");
		expect((await stub.consumeToolLimits(use(ruleId, 1))).admitted).toBe(true);
		expect((await stub.consumeToolLimits(use(ruleId, 1, "scout"))).admitted).toBe(true);
	});

	it("counts overlapping limits all or none", async () => {
		const stub = registry();
		const wide = await stub.createToolRule({ ...RULE, effect: "limit", limit: 5 }, "Ada");
		const narrow = await stub.createToolRule({ ...RULE, effect: "limit", limit: 1 }, "Ada");
		const both = () => ({
			...use(wide, 5),
			limits: [
				{ ruleId: wide, limit: 5 },
				{ ruleId: narrow, limit: 1 },
			],
		});
		expect(await stub.consumeToolLimits(both())).toEqual({ admitted: true });
		expect(await stub.consumeToolLimits(both())).toEqual({ admitted: false, ruleId: narrow });
		const states = await stub.listToolRuleStates();
		expect(states.map((rule) => rule.usedToday?.[0]?.used)).toEqual([1, 1]);
	});

	it("starts again at midnight UTC", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(new Date("2027-03-01T23:59:59.000Z"));
			const stub = registry();
			const ruleId = await stub.createToolRule({ ...RULE, effect: "limit", limit: 1 }, "Ada");
			expect((await stub.consumeToolLimits(use(ruleId, 1))).admitted).toBe(true);
			expect((await stub.consumeToolLimits(use(ruleId, 1))).admitted).toBe(false);

			vi.setSystemTime(new Date("2027-03-02T00:00:00.000Z"));
			expect((await stub.listToolRuleStates())[0]?.usedToday).toEqual([]);
			expect((await stub.consumeToolLimits(use(ruleId, 1))).admitted).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("refuses a limit rule without a whole number of calls, and a number on any other rule", async () => {
		const stub = registry();
		await runInDurableObject(stub, (instance) => {
			for (const limit of [undefined, null, 0, -1, 1.5, 100_001]) {
				expect(() => instance.createToolRule({ ...RULE, effect: "limit", limit }, "Ada")).toThrow(
					/calls a day/,
				);
			}
			expect(() => instance.createToolRule({ ...RULE, limit: 3 }, "Ada")).toThrow(/Only a limit/);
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
		const conditions = (["equals", "not_equals"] as const).flatMap((operator) =>
			[5, true, null, { a: 1 }, ["x"], "text"].map((value) => ({ pointer: "/n", operator, value })),
		);
		for (const condition of conditions) {
			await stub.createToolRule({ ...RULE, conditions: [condition] }, "Ada");
		}
		const rules = await stub.listToolRules();
		expect(rules.map((rule) => rule.conditions)).toEqual(conditions.map((each) => [each]));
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
