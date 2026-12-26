import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
	canonicalJson,
	canonicalMcpToolDefinition,
	MCP_TOOL_PIN_LIMITS,
	mcpToolChanges,
	mcpToolObservation,
} from "../src";

const tool = (
	name: string,
	description = "",
	inputSchema = `{"type":"object"}`,
	outputSchema: string | null = null,
) => ({ name, description, inputSchema, outputSchema });

describe("MCP tool pins", () => {
	it("write canonical JSON with object keys sorted at every depth and arrays kept in order", () => {
		expect(
			canonicalJson({
				z: 1,
				a: { d: [3, { b: 2, a: 1 }, 1], c: true },
				empty: {},
			}),
		).toBe(`{"a":{"c":true,"d":[3,{"a":1,"b":2},1]},"empty":{},"z":1}`);
		expect(() => canonicalJson({ bad: Number.POSITIVE_INFINITY })).toThrow();
		expect(() => canonicalJson(undefined)).toThrow();
	});

	it("does not count key order or formatting as a tool change", () => {
		const first = canonicalJson({
			type: "object",
			properties: { query: { type: "string" } },
			required: ["query"],
		});
		const second = canonicalJson({
			required: ["query"],
			properties: { query: { type: "string" } },
			type: "object",
		});
		const before = tool("search", "Searches", first);
		const after = tool("search", "Searches", second);
		expect(second).toBe(first);
		expect(mcpToolChanges([before], [after])).toEqual([]);
		expect(canonicalMcpToolDefinition(before)).toBe(canonicalMcpToolDefinition(after));
	});

	it("describes added, removed and changed tools field by field", () => {
		const stable = tool("stable");
		const before = [
			stable,
			tool("search", "Searches", `{"type":"object"}`),
			tool("old", "Goes away"),
		];
		const after = [
			stable,
			tool("search", "Searches everything", `{"type":"object"}`),
			tool("new", "Appeared"),
		];
		expect(mcpToolChanges(before, after)).toEqual([
			expect.objectContaining({ kind: "added", name: "new" }),
			expect.objectContaining({ kind: "removed", name: "old" }),
			expect.objectContaining({ kind: "changed", name: "search", fields: ["description"] }),
		]);
	});

	it("accepts bounded canonical observations and refuses repeated or non-canonical ones", () => {
		const input = { assetId: "asset", version: 1, tools: [tool("search")] };
		expect(v.parse(mcpToolObservation, input).tools).toHaveLength(1);
		expect(
			v.safeParse(mcpToolObservation, {
				...input,
				tools: [tool("search"), tool("search")],
			}).success,
		).toBe(false);
		expect(
			v.safeParse(mcpToolObservation, {
				...input,
				tools: [tool("search", "", `{ "type": "object" }`)],
			}).success,
		).toBe(false);
		expect(
			v.safeParse(mcpToolObservation, {
				...input,
				tools: Array.from({ length: 51 }, (_, index) =>
					tool(`tool_${index}`, "x".repeat(MCP_TOOL_PIN_LIMITS.description)),
				),
			}).success,
		).toBe(false);
	});
});
