/**
 * Every tool the runtime offers a model, built from its real factory with ports that do nothing,
 * and the JSON Schema of its input as the ai SDK writes it into the request. tool-schemas.test.ts
 * compares them with tool-schemas.json, recorded from the zod schemas before the move (AGT-391):
 * a change here is a change in what every model reads.
 */
import { asSchema, type ToolSet } from "ai";
import { edgeTools } from "../src/edges";
import { memoryTools } from "../src/memory-tools";
import { pullRequestTools } from "../src/pull-requests";
import { reviewTools } from "../src/review";
import { deletingFileTools, fileTools, sandboxTools } from "../src/sandbox-tools";

/** A port that answers every property with a function that does nothing. */
const inert: never = new Proxy(() => undefined, {
	get: (_target, key) => (key === "then" ? undefined : inert),
	apply: () => undefined,
}) as never;

function edge(kind: "delegate" | "ask" | "report", name: string) {
	return { kind, name, lead: null, description: null } as never;
}

export function runtimeTools(): ToolSet {
	return {
		...sandboxTools(inert, inert),
		...fileTools(inert, inert),
		...deletingFileTools(inert, inert),
		...memoryTools(inert, inert),
		...edgeTools(inert, [edge("delegate", "a"), edge("ask", "b"), edge("report", "c")], inert),
		...pullRequestTools({
			sandbox: inert,
			github: inert,
			repository: { owner: "o", name: "r" },
			branch: "b",
			runId: "r",
			agentName: "a",
			model: "m",
			author: inert,
			record: inert,
			run: inert,
		} as never),
		...reviewTools({ sandbox: inert, base: "a", head: "b", record: inert, run: inert } as never),
	};
}

/** Each tool's input as JSON Schema, by name, in the order the names sort. */
export async function toolSchemas(tools: ToolSet): Promise<Record<string, unknown>> {
	const out: Record<string, unknown> = {};
	for (const name of Object.keys(tools).sort()) {
		out[name] = await asSchema(tools[name]?.inputSchema).jsonSchema;
	}
	return out;
}
