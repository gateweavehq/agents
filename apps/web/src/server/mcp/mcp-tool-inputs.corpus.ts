/**
 * Inputs for every MCP tool, made from its recorded JSON Schema by a seeded generator, so
 * mcp-tool-inputs.cases.json holds only the answers: what the zod schemas accepted, with a digest
 * of what they gave back, or the problems as the SDK words them to the client (AGT-391).
 */
import type { StandardSchemaV1 } from "@modelcontextprotocol/server";

type Json = { [key: string]: unknown };

const EMOJI = "\u{1F600}";

let seed = 391;
function next(): number {
	seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
	return seed / 2_147_483_648;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

const ODD: readonly unknown[] = [null, true, 5, "", [], {}, ["a"], 1.5];

/** Strings around each pattern the tools use: some match, some nearly do. */
const PATTERNED: Record<string, { valid: string; others: readonly string[] }> = {
	"^[\\w-]{1,64}$": {
		valid: "req-1",
		others: ["a_b-c", "a b", "a.b", "x".repeat(64), "x".repeat(65), "é", " req"],
	},
	"^[0-9a-f]{40}$": {
		valid: "0".repeat(40),
		others: [
			"a".repeat(40),
			"A".repeat(40),
			"0".repeat(39),
			"0".repeat(41),
			"g".repeat(40),
			` ${"0".repeat(40)}`,
		],
	},
};
const PAGE = {
	valid: "2.1",
	others: ["1", "10.20", "100", "1.2.3.4.5", "1.2.3.4.5.6", "1.", ".1", "a"],
};

function patterned(pattern: unknown) {
	if (typeof pattern !== "string") return undefined;
	return PATTERNED[pattern] ?? PAGE;
}

/** Values for one property: around each limit it states, and of other types. */
function values(schema: Json): unknown[] {
	const out: unknown[] = [...ODD];
	if (Array.isArray(schema.anyOf)) {
		for (const option of schema.anyOf as Json[]) out.push(...values(option));
		return out;
	}
	const type = schema.type;
	if (Array.isArray(schema.enum)) out.push(...schema.enum, "other", ` ${String(schema.enum[0])}`);
	if (type === "string") {
		out.push("a", " ", "   ", " a ", "\t\n", EMOJI, "\uD83D", "acme/app", " acme/app ");
		const around = patterned(schema.pattern);
		if (around) out.push(around.valid, ...around.others);
		for (const limit of [schema.minLength, schema.maxLength]) {
			if (typeof limit !== "number" || limit > 100_000) continue;
			for (const n of [limit - 1, limit, limit + 1]) {
				if (n < 0) continue;
				out.push("a".repeat(n), EMOJI.repeat(n), ` ${"a".repeat(n)} `);
			}
		}
	}
	if (type === "integer" || type === "number") {
		out.push(0, -1, 1, 2, 0.5, -0.5, 2 ** 53, -(2 ** 53), 1e21, "1");
		for (const key of ["minimum", "maximum", "exclusiveMinimum"]) {
			const bound = schema[key];
			if (typeof bound === "number" && Math.abs(bound) < 2 ** 52)
				out.push(bound - 1, bound, bound + 1, bound + 0.5);
		}
	}
	if (type === "array") {
		const item = valid(schema.items as Json);
		out.push([item], [item, item], ["ab"], [5], [""], [" acme/app "], "acme/app");
		for (const limit of [schema.minItems, schema.maxItems]) {
			if (typeof limit !== "number") continue;
			for (const n of [limit - 1, limit, limit + 1]) {
				if (n >= 0) out.push(Array.from({ length: n }, () => item));
			}
			// Over the maximum with bad items too: zod named only the length.
			if (limit === schema.maxItems) out.push(Array.from({ length: limit + 1 }, () => ""));
		}
	}
	return out;
}

/** A valid value for a property, to start each case from. */
function valid(schema: Json): unknown {
	if (Array.isArray(schema.anyOf)) return valid((schema.anyOf as Json[])[0] as Json);
	if (Array.isArray(schema.enum)) return schema.enum[0];
	const around = patterned(schema.pattern);
	if (around) return around.valid;
	if (schema.type === "string") return "a".repeat(Math.max(3, Number(schema.minLength ?? 1)));
	if (schema.type === "integer" || schema.type === "number") return 1;
	if (schema.type === "array") return [];
	return {};
}

export type McpCase = { server: string; tool: string; input: unknown };

/**
 * Tools added since the move. They are made after all the others, so the seeded generator gives
 * every tool from before it the inputs zod's answers were recorded for.
 */
const SINCE = ["list_pull_requests", "list_tree"];

/** Each case: a tool and an input, a valid one changed in one or two places. */
export function mcpCases(
	schemas: Record<string, Record<string, { inputSchema?: Json }>>,
	perTool: number,
): McpCase[] {
	seed = 391;
	const out: McpCase[] = [];
	const tools = Object.keys(schemas)
		.sort()
		.flatMap((server) =>
			Object.keys(schemas[server] ?? {})
				.sort()
				.map((tool) => [server, tool] as const),
		);
	const added = ([, tool]: readonly [string, string]) => Number(SINCE.includes(tool));
	for (const [server, tool] of tools.sort((a, b) => added(a) - added(b))) {
		const schema = schemas[server]?.[tool]?.inputSchema ?? {};
		const properties = (schema.properties ?? {}) as Record<string, Json>;
		const required = new Set((schema.required ?? []) as string[]);
		const keys = Object.keys(properties);
		const add = (input: unknown) => out.push({ server, tool, input });
		const base = () =>
			Object.fromEntries([...required].map((key) => [key, valid(properties[key] as Json)]));
		add(base());
		for (const key of keys) {
			for (const value of values(properties[key] as Json)) add({ ...base(), [key]: value });
			add(Object.fromEntries(Object.entries(base()).filter(([k]) => k !== key)));
		}
		for (let i = 0; keys.length > 0 && i < perTool; i++) {
			const input: Json = base();
			for (let c = 0; c < 2; c++) {
				const key = pick(keys);
				input[key] = pick(values(properties[key] as Json));
			}
			if (next() < 0.1) input.extra = 1;
			add(input);
		}
		add(null);
		add([]);
		add("x");
		add({ extra: 1 });
	}
	return out;
}

/** A short, stable name for an accepted input's output. */
export function digest(value: unknown): string {
	let hash = 2_166_136_261;
	for (const char of JSON.stringify(value) ?? "undefined") {
		hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16_777_619) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

/** The SDK's own words for one problem: its path's keys, then its message. */
function formatIssue(issue: StandardSchemaV1.Issue): string {
	if (!issue.path?.length) return issue.message;
	const keys = issue.path.map((item) => String(typeof item === "object" ? item.key : item));
	return `${keys.join(".")}: ${issue.message}`;
}

/**
 * What a tool's input check answers, in the form the cases file keeps: a digest of what it gave
 * back, or the problems as the client reads them after "Invalid arguments for tool …:". The SDK
 * checks `args ?? {}`.
 */
export async function mcpAnswer(
	check: StandardSchemaV1<unknown, unknown> | undefined,
	input: unknown,
): Promise<unknown> {
	if (!check) return { unchecked: true };
	const result = await check["~standard"].validate(input ?? {});
	if (!result.issues) return { ok: digest(result.value) };
	return { refused: result.issues.map(formatIssue).join(", ") };
}
