import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { mcpToolSchemas } from "./mcp-tool-schemas";

// Recorded from the zod schemas before the move (AGT-391). Every MCP client, and the model behind
// it, reads these, so they stay as zod wrote them: byte for byte, key order included.
const recorded = JSON.parse(
	readFileSync(resolve(import.meta.dirname, "mcp-tool-schemas.json"), "utf8"),
) as Record<string, Record<string, unknown>>;

it("offers the same tools as before the move", async () => {
	const now = (await mcpToolSchemas()) as Record<string, Record<string, unknown>>;
	expect(Object.keys(now)).toEqual(Object.keys(recorded));
	for (const server of Object.keys(recorded)) {
		expect(Object.keys(now[server] ?? {}).sort()).toEqual(
			Object.keys(recorded[server] ?? {}).sort(),
		);
	}
});

it("shows every tool's input and output schema as zod did, byte for byte", async () => {
	const now = (await mcpToolSchemas()) as Record<string, Record<string, unknown>>;
	for (const [server, tools] of Object.entries(recorded)) {
		for (const [name, schemas] of Object.entries(tools)) {
			expect(JSON.stringify(now[server]?.[name]), `${server} ${name}`).toBe(
				JSON.stringify(schemas),
			);
		}
	}
});
