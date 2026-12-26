/**
 * A tool's input for the ai SDK from a Valibot schema: checked by Valibot, and described to the
 * model by a JSON Schema the same, byte for byte, as the one zod wrote (AGT-391). The JSON Schema is
 * part of every tool's prompt, so tool-schemas.test.ts compares each tool's with the one recorded
 * from zod before the move.
 */
import { type JsonSchema, toJsonSchema } from "@valibot/to-json-schema";
import { jsonSchema, type Schema } from "ai";
import * as v from "valibot";

type Json = { [key: string]: unknown };

/**
 * The order zod wrote a schema's keys in. A description given to an optional, nullable or default
 * value comes first; one given to the value inside comes last.
 */
const ORDER = [
	"$schema",
	"default",
	"description:outer",
	"anyOf",
	"minItems",
	"maxItems",
	"type",
	"enum",
	"minLength",
	"maxLength",
	"pattern",
	"minimum",
	"exclusiveMinimum",
	"maximum",
	"exclusiveMaximum",
	"items",
	"properties",
	"required",
	"additionalProperties",
	"description:inner",
] as const;

const WRAPPERS = new Set(["optional", "exact_optional", "nullable", "nullish", "undefinedable"]);

type Node = v.GenericSchema & {
	pipe?: readonly { kind: string; type: string }[];
	wrapped?: Node;
	entries?: Record<string, Node>;
	item?: Node;
};

/** Whether the schema is a wrapper whose own pipe gives the description. */
function describesWrapper(schema: Node): boolean {
	return (
		WRAPPERS.has(schema.type) && (schema.pipe ?? []).some((item) => item.type === "description")
	);
}

/** The schema inside wrappers and pipes, where its entries or items are. */
function inner(schema: Node): Node {
	let at = schema;
	while (WRAPPERS.has(at.type) && at.wrapped) at = at.wrapped;
	return at;
}

/** zod's layout of one node: its keys in zod's order, and what zod added that Valibot does not. */
function zodLayout(json: Json, schema: Node): Json {
	const base = inner(schema);
	const node: Json = { ...json };
	if (node.anyOf && base !== schema) {
		const [first, ...rest] = node.anyOf as Json[];
		node.anyOf = [zodLayout(first as Json, base), ...rest];
	}
	if (node.type === "object" && base.entries) {
		const properties = node.properties as Record<string, Json>;
		node.properties = Object.fromEntries(
			Object.entries(base.entries).map(([key, entry]) => [
				key,
				zodLayout(properties[key] as Json, entry),
			]),
		);
		node.additionalProperties ??= false;
		// zod wrote no list of required keys when none was.
		if (Array.isArray(node.required) && node.required.length === 0) delete node.required;
	}
	if (node.type === "array" && base.item) node.items = zodLayout(node.items as Json, base.item);
	if (node.type === "integer") {
		// zod kept an int within the safe range, and wrote only the bound that holds.
		if (node.exclusiveMinimum !== undefined) delete node.minimum;
		if (node.exclusiveMaximum !== undefined) delete node.maximum;
	}
	const outer = describesWrapper(schema);
	const out: Json = {};
	for (const slot of ORDER) {
		const [key, place] = slot.split(":") as [string, string | undefined];
		if (place && (place === "outer") !== outer) continue;
		if (key in node) out[key] = node[key];
	}
	for (const key of Object.keys(node)) if (!(key in out)) out[key] = node[key];
	return out;
}

/** The JSON Schema zod wrote for a tool's input. */
export function zodShapedJsonSchema(schema: v.GenericSchema): JsonSchema {
	const json = toJsonSchema(schema, { target: "draft-07", errorMode: "ignore" }) as Json;
	return zodLayout(json, schema as Node) as JsonSchema;
}

const SAFE = "Integers must be within the safe integer range.";
const OPTIONS = /^\(|\)$/g;
const EXPECTED = /^Invalid input: expected (\w+),/;

/**
 * A problem as zod reported it, fields in its order. The model reads this list, as JSON, when the
 * ai SDK refuses a tool call, so it says what zod said for the checks the tools use.
 */
function zodIssue(issue: v.BaseIssue<unknown>): Json {
	const path = issue.path?.map((step) => step.key) ?? [];
	const tail = { path, message: issue.message };
	const n = issue.requirement as number;
	switch (issue.type) {
		case "integer":
			return { expected: "int", format: "safeint", code: "invalid_type", ...tail };
		// The builder measures text in code points, as zod did, and lists in items.
		case "min_length":
		case "max_length":
		case "min_code_points":
		case "max_code_points": {
			const origin = Array.isArray(issue.input) ? "array" : "string";
			return issue.type.startsWith("min_")
				? { origin, code: "too_small", minimum: n, inclusive: true, ...tail }
				: { origin, code: "too_big", maximum: n, inclusive: true, ...tail };
		}
		case "min_value":
			return n === Number.MIN_SAFE_INTEGER
				? { code: "too_small", minimum: n, note: SAFE, origin: "int", inclusive: true, ...tail }
				: { origin: "number", code: "too_small", minimum: n, inclusive: true, ...tail };
		case "max_value":
			return n === Number.MAX_SAFE_INTEGER
				? { code: "too_big", maximum: n, note: SAFE, origin: "int", inclusive: true, ...tail }
				: { origin: "number", code: "too_big", maximum: n, inclusive: true, ...tail };
		case "gt_value":
			return { origin: "number", code: "too_small", minimum: n, inclusive: false, ...tail };
		case "picklist":
			return {
				code: "invalid_value",
				// Valibot names the options as `("a" | "b")`, each as JSON.
				values: issue.expected
					?.replace(OPTIONS, "")
					.split(" | ")
					.map((option) => JSON.parse(option) as unknown),
				...tail,
			};
		default: {
			// A wrong type, in the builder's words, which name the type zod expected.
			const expected = EXPECTED.exec(issue.message)?.[1] ?? issue.type;
			return { expected, code: "invalid_type", ...tail };
		}
	}
}

/** What the ai SDK puts after "Error message:": the problems, as zod's error wrote them. */
class ToolInputError extends Error {
	constructor(issues: readonly v.BaseIssue<unknown>[]) {
		super(JSON.stringify(issues.map(zodIssue), null, 2));
		this.name = "ToolInputError";
	}

	override toString(): string {
		return this.message;
	}
}

/** A tool's `inputSchema`. */
export function toolInput<T extends v.GenericSchema>(schema: T): Schema<v.InferOutput<T>> {
	return jsonSchema<v.InferOutput<T>>(() => zodShapedJsonSchema(schema) as never, {
		validate: (value) => {
			const result = v.safeParse(schema, value);
			return result.success
				? { success: true, value: result.output }
				: { success: false, error: new ToolInputError(result.issues) };
		},
	});
}
