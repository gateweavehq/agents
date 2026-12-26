import { zodParse } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { expect, it } from "vitest";
import { mcpServerReaders } from "../src/registry-mcp-servers";
import recordings from "./mcp-server-inputs.cases.json";
import { MCP_SERVER_INPUTS, type McpServerInput, OAUTH_JSON } from "./mcp-server-inputs.corpus";

/** Each object with the order of its keys, which JSON alone would not show for one left undefined. */
const deep = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(deep)
		: typeof value === "object" && value !== null
			? {
					keys: Object.keys(value),
					...Object.fromEntries(Object.entries(value).map(([key, each]) => [key, deep(each)])),
				}
			: value;

// What the OAuth client kept is only used when it is read, so only what is kept, and whether it is,
// are compared. The other readers throw to the caller, so their errors' names and words are too.
it("reads what the MCP servers are handed as zod did", () => {
	const kept = OAUTH_JSON.map((value) => {
		const read = v.safeParse(mcpServerReaders.mcpOAuthJson, value);
		return { kept: read.success ? deep(read.output) : false };
	});
	const answers = (Object.entries(MCP_SERVER_INPUTS) as [McpServerInput, unknown[]][]).flatMap(
		([name, values]) =>
			values.map((value) => {
				try {
					return { kept: deep(zodParse(mcpServerReaders[name], value)) };
				} catch (error) {
					return { thrown: { name: (error as Error).name, message: (error as Error).message } };
				}
			}),
	);
	const plain = JSON.parse(JSON.stringify([...kept, ...answers])) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
