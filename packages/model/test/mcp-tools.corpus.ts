/**
 * What checking an MCP server found, and the tool definitions one observation of a server version
 * carries. What zod made of each (its problems, or the value kept) was recorded on the parent of
 * the commit that added this file (AGT-391) in mcp-tools.cases.json, in this order.
 */
import { MCP_CHECK_LIMITS, MCP_TOOL_PIN_LIMITS } from "../src/inputs";
import { counts, sized } from "./runs.corpus";

const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const text = (n: number, char = "a") => char.repeat(n);
/** A canonical schema of exactly `n` characters. */
const schemaOf = (n: number) => `{"a":"${text(n - 8, "x")}"}`;
const MOST = MCP_TOOL_PIN_LIMITS.schema;

export const SCHEMAS: readonly unknown[] = [
	"{}",
	'{"type":"object"}',
	'{ "type": "object" }',
	'{"type":"object"} ',
	'{"b":1,"a":2}',
	'{"a":2,"b":1}',
	'{"a":{"d":1,"c":2}}',
	"[]",
	"null",
	'"x"',
	"1",
	"not json",
	"{",
	"x",
	"",
	schemaOf(MOST - 1),
	schemaOf(MOST),
	schemaOf(MOST + 1),
	`${text(MOST + 1, " ")}`,
	...OTHER,
];

export const tool = (name: string, extra: Record<string, unknown> = {}) => ({
	name,
	description: "Searches",
	inputSchema: '{"type":"object"}',
	outputSchema: null,
	...extra,
});

export function definitions(): unknown[] {
	const out: unknown[] = [tool("search"), tool("search", { outputSchema: '{"type":"string"}' })];
	const pools: Record<string, readonly unknown[]> = {
		name: sized(MCP_CHECK_LIMITS.name),
		description: sized(MCP_TOOL_PIN_LIMITS.description),
		inputSchema: SCHEMAS,
		outputSchema: SCHEMAS,
	};
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push(tool("search", { [key]: item }));
	}
	for (const key of Object.keys(tool("search"))) {
		const value: Record<string, unknown> = tool("search");
		delete value[key];
		out.push(value);
	}
	out.push(tool("search", { extra: "kept out" }), ...OTHER);
	return out;
}

const many = (n: number, of: (i: number) => unknown = (i) => tool(`tool_${i}`)) =>
	Array.from({ length: n }, (_, i) => of(i));
const wide = (i: number) =>
	tool(`tool_${i}`, { description: text(MCP_TOOL_PIN_LIMITS.description) });

export function toolLists(): unknown[] {
	const most = MCP_CHECK_LIMITS.tools;
	return [
		[],
		[tool("search")],
		[tool("search"), tool("fetch")],
		[tool("search"), tool("search")],
		[tool("search"), tool(" search")],
		many(most),
		many(most + 1),
		[...many(most), tool("tool_0")],
		many(49, wide),
		many(50, wide),
		many(51, wide),
		[...many(51, wide), tool("tool_0")],
		[tool("search"), tool("search", { inputSchema: "x" })],
		[tool("search"), tool("search"), null],
		[...many(51, wide), tool("bad", { name: "" })],
		[...many(most + 1), tool("bad", { name: "" })],
		[...many(most), tool("tool_0", { inputSchema: "x" })],
		tool("search"),
		...OTHER,
	];
}

export function observations(): unknown[] {
	const good = () => ({ assetId: "asset-1", version: 1, tools: [tool("search")] });
	const out: unknown[] = [good()];
	const pools: Record<string, readonly unknown[]> = {
		assetId: sized(64),
		version: counts(1, 10),
		tools: toolLists(),
	};
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good(), [key]: item });
	}
	for (const key of Object.keys(good())) {
		const value: Record<string, unknown> = good();
		delete value[key];
		out.push(value);
	}
	out.push({ assetId: "", version: 0, tools: [tool("search"), tool("search")] });
	out.push({ ...good(), extra: "kept out" }, ...OTHER);
	return out;
}

export function checkResults(): unknown[] {
	return [
		...toolLists().map((tools) => ({ ok: true, tools })),
		{ ok: true },
		{ ok: true, tools: [], error: "kept out" },
		...sized(1000).map((error) => ({ ok: false, error })),
		{ ok: false },
		{ ok: false, tools: [] },
		{ ok: "true", tools: [] },
		{ ok: null },
		{},
		...OTHER,
	];
}

export type McpToolsCase = { schema: "definition" | "observation" | "check"; value: unknown };

export function mcpToolsCases(): McpToolsCase[] {
	const of = (schema: McpToolsCase["schema"], values: readonly unknown[]) =>
		values.map((value) => ({ schema, value }));
	return [
		...of("definition", definitions()),
		...of("observation", observations()),
		...of("check", checkResults()),
	];
}
