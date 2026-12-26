import { expect, it } from "vitest";
import { runtimeTools, toolSchemas } from "./tool-schemas";
import recorded from "./tool-schemas.json" with { type: "json" };

// tool-schemas.json holds the JSON Schema of each tool's input as the ai SDK wrote it from the zod
// schemas before the move (AGT-391), keys in the order they were sent. It is part of what every
// model reads, so the Valibot schemas must give it byte for byte.
it.each(Object.keys(recorded))(
	"tells the model about %s's input as it did with zod",
	async (name) => {
		const schemas = await toolSchemas(runtimeTools());
		expect(JSON.stringify(schemas[name])).toBe(
			JSON.stringify((recorded as Record<string, unknown>)[name]),
		);
	},
);

it("has a recorded JSON Schema for every tool, and no other", async () => {
	expect(Object.keys(await toolSchemas(runtimeTools()))).toEqual(Object.keys(recorded).sort());
});
