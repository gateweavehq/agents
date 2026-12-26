/**
 * Inputs for every runtime tool, made from its recorded JSON Schema by a seeded generator, so
 * tool-inputs.cases.json holds only the answers: what the zod schemas accepted, with a digest of
 * what they gave back, or each problem's path and words (AGT-391).
 */
import { asSchema, type ToolSet } from "ai";

type Json = { [key: string]: unknown };

const EMOJI = "\u{1F600}";

let seed = 391;
function next(): number {
	seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
	return seed / 2_147_483_648;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

const ODD: readonly unknown[] = [null, true, 5, "", [], {}, ["a"], 1.5];

/** Values for one property: around each limit it states, and of other types. */
function values(schema: Json): unknown[] {
	const out: unknown[] = [...ODD];
	const type = schema.type;
	if (Array.isArray(schema.enum)) out.push(...schema.enum, "other", ` ${String(schema.enum[0])}`);
	if (type === "string") {
		out.push("a", " ", "   ", " a ", "\t\n", EMOJI, "\uD83D");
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
	if (type === "boolean") out.push(false, true, "true", 0);
	if (type === "object")
		out.push({ why: "x" }, { why: " " }, { why: 5 }, { other: 1 }, { why: "a".repeat(2001) });
	return out;
}

/** A valid value for a property, to start each case from. */
function valid(schema: Json): unknown {
	if (Array.isArray(schema.enum)) return schema.enum[0];
	if (schema.type === "string") return "a".repeat(Math.max(1, Number(schema.minLength ?? 1)));
	if (schema.type === "integer" || schema.type === "number") return Number(schema.minimum ?? 1);
	if (schema.type === "boolean") return true;
	return {};
}

/** Each case: a tool's name and an input, a valid one changed in one or two places. */
export async function toolCases(
	tools: ToolSet,
	perTool: number,
): Promise<{ tool: string; input: unknown }[]> {
	seed = 391;
	const out: { tool: string; input: unknown }[] = [];
	for (const name of Object.keys(tools).sort()) {
		if (name === "submit_review") continue;
		const schema = (await asSchema(tools[name]?.inputSchema).jsonSchema) as Json;
		const properties = schema.properties as Record<string, Json>;
		const required = new Set(schema.required as string[]);
		const keys = Object.keys(properties);
		const base = () =>
			Object.fromEntries([...required].map((key) => [key, valid(properties[key] as Json)]));
		for (const key of keys) {
			for (const value of values(properties[key] as Json))
				out.push({ tool: name, input: { ...base(), [key]: value } });
			out.push({
				tool: name,
				input: Object.fromEntries(Object.entries(base()).filter(([k]) => k !== key)),
			});
		}
		for (let i = 0; i < perTool; i++) {
			const input: Json = base();
			for (let c = 0; c < 2; c++) {
				const key = pick(keys);
				input[key] = pick(values(properties[key] as Json));
			}
			if (next() < 0.1) input.extra = 1;
			out.push({ tool: name, input });
		}
		out.push({ tool: name, input: null }, { tool: name, input: [] }, { tool: name, input: "x" });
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

/**
 * What a tool's input check answers, in the form the cases file keeps: a digest of what it gave
 * back, or the text the model reads after "Error message:" when the ai SDK refuses the call.
 */
export async function answer(tools: ToolSet, tool: string, input: unknown): Promise<unknown> {
	const checked = await asSchema(tools[tool]?.inputSchema).validate?.(input);
	if (!checked) throw new Error(`${tool} has no check`);
	if (checked.success) return { ok: digest(checked.value) };
	return { refused: String(checked.error) };
}
