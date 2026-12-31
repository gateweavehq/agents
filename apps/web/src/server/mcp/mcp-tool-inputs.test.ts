import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { type McpCase, mcpAnswer, mcpCases } from "./mcp-tool-inputs.corpus";
import { mcpToolInputs } from "./mcp-tool-schemas";

// Recorded from the zod tools before the move (AGT-391): for each input, what was accepted (by a
// digest of the output) or the problems in the words the client reads.
const recorded = JSON.parse(
	readFileSync(resolve(import.meta.dirname, "mcp-tool-inputs.cases.json"), "utf8"),
) as (McpCase & { answer: unknown })[];
const schemas = JSON.parse(
	readFileSync(resolve(import.meta.dirname, "mcp-tool-schemas.json"), "utf8"),
) as Parameters<typeof mcpCases>[0];

it("makes the same inputs as were recorded", () => {
	expect(mcpCases(schemas, 60)).toEqual(recorded.map(({ answer: _, ...rest }) => rest));
});

it("checks MCP tool inputs as recorded: 1,931 as zod did, the rest of tools added since", async () => {
	const inputs = mcpToolInputs();
	const wrong: unknown[] = [];
	for (const { server, tool, input, answer } of recorded) {
		const now = await mcpAnswer(inputs[server]?.[tool], input);
		if (JSON.stringify(now) !== JSON.stringify(answer))
			wrong.push({ server, tool, input, answer, now });
	}
	expect(wrong.slice(0, 5)).toEqual([]);
	expect(recorded).toHaveLength(2372);
});
