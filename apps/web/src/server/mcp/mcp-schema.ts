/**
 * A tool's input or output schema for the MCP server from a Valibot schema: checked by Valibot,
 * and shown in tools/list as the same JSON Schema, byte for byte, as zod's (AGT-391). Every MCP
 * client, and the model behind it, reads that JSON Schema, so tool-schemas.test.ts compares each
 * tool's with the one recorded from zod before the move. A refusal reaches the client as each
 * problem's path and words, which the builder keeps as zod's.
 */
import type { StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { toJsonSchema } from "@valibot/to-json-schema";
import * as v from "valibot";

type Json = { [key: string]: unknown };
type Io = "input" | "output";

/**
 * The order zod wrote a schema's keys in for the MCP server. A description given to an optional,
 * nullable or default value comes first; one given to the value inside comes last.
 */
const ORDER = [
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
	"items",
	"properties",
	"required",
	"$schema",
	"additionalProperties",
	"description:inner",
] as const;

const WRAPPERS = new Set(["optional", "exact_optional", "nullable", "nullish", "undefinedable"]);

type Node = v.GenericSchema & {
	pipe?: readonly { kind: string; type: string }[];
	wrapped?: Node;
	entries?: Record<string, Node>;
	item?: Node;
	options?: readonly Node[];
};

function describesWrapper(schema: Node): boolean {
	return (
		WRAPPERS.has(schema.type) && (schema.pipe ?? []).some((item) => item.type === "description")
	);
}

function inner(schema: Node): Node {
	let at = schema;
	while (WRAPPERS.has(at.type) && at.wrapped) at = at.wrapped;
	return at;
}

/** zod's layout of one node for the MCP server's draft 2020-12 JSON Schema. */
function zodLayout(json: Json, schema: Node, io: Io): Json {
	const base = inner(schema);
	let node: Json = { ...json };
	if (Array.isArray(node.anyOf)) {
		const options = node.anyOf as Json[];
		const nullable = base !== schema && options.length === 2 && options[1]?.type === "null";
		node.anyOf = nullable
			? [zodLayout(options[0] as Json, base, io), options[1]]
			: options.map((option, at) => zodLayout(option, base.options?.[at] ?? base, io));
		const [first] = node.anyOf as Json[];
		// zod wrote a nullable value of one plain type as a list of two types.
		if (nullable && first && Object.keys(first).length === 1 && typeof first.type === "string") {
			const { anyOf: _, ...rest } = node;
			node = { ...rest, type: [first.type, "null"] };
		}
	}
	if (node.type === "object" && base.entries) {
		const properties = node.properties as Record<string, Json>;
		node.properties = Object.fromEntries(
			Object.entries(base.entries).map(([key, entry]) => [
				key,
				zodLayout(properties[key] as Json, entry, io),
			]),
		);
		if (Array.isArray(node.required) && node.required.length === 0) delete node.required;
		// zod's input schemas say nothing of other keys; its output schemas refuse them unless the
		// object is loose, which lets anything through.
		if (base.type === "loose_object") node.additionalProperties = {};
		else if (io === "output") node.additionalProperties = false;
		else delete node.additionalProperties;
	}
	if (node.type === "array" && base.item) node.items = zodLayout(node.items as Json, base.item, io);
	if (node.type === "integer") {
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

/** The JSON Schema zod gave the MCP server for a tool's input or output. */
export function zodShapedMcpSchema(schema: v.GenericSchema, io: Io): Json {
	const json = toJsonSchema(schema, { target: "draft-2020-12", errorMode: "ignore" }) as Json;
	return zodLayout(json, schema as Node, io);
}

/** A Standard Schema with its JSON Schema, as `registerTool` takes for `inputSchema` and `outputSchema`. */
export function mcpSchema<T extends v.GenericSchema>(
	schema: T,
	io: Io,
): StandardSchemaWithJSON<v.InferInput<T>, v.InferOutput<T>> {
	const json = () => zodShapedMcpSchema(schema, io);
	return {
		"~standard": {
			version: 1,
			vendor: "valibot",
			validate: (value: unknown) => {
				const result = v.safeParse(schema, value);
				if (result.success) return { value: result.output as v.InferOutput<T> };
				// The SDK writes each problem as its path's keys and its words.
				return {
					issues: result.issues.map((issue) => ({
						message: issue.message,
						path: issue.path?.map((item) => ({ key: item.key as PropertyKey })),
					})),
				};
			},
			jsonSchema: { input: json, output: json },
		},
	};
}
