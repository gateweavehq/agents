import { ZodShapedError, zodParse } from "@gateweave/agents-model/schema";
import { expect, it } from "vitest";
import { externalRepositoryId, registryKey } from "../src/registry-keys";
import cases from "./registry-keys.cases.json" with { type: "json" };
import { REGISTRY_KEY_VALUES } from "./registry-keys.corpus";

const SCHEMAS = { key: registryKey, external: externalRepositoryId } as const;

// registry-keys.cases.json holds what zod's .parse made of each value before the move (AGT-391):
// the value back, or the message of the ZodError it threw.
it("reads the registry's keys as zod's parse did, refusals word for word", () => {
	const answers = Object.entries(SCHEMAS).flatMap(([name, schema]) =>
		REGISTRY_KEY_VALUES.map((value) => {
			try {
				return { schema: name, value: zodParse(schema, value) };
			} catch (error) {
				if (!(error instanceof ZodShapedError)) throw error;
				return { schema: name, message: error.message };
			}
		}),
	);
	expect(answers).toHaveLength(cases.length);
	// Indices only: a lone surrogate in a value cannot cross the Workers pool's report as UTF-8.
	const differ = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differ).toEqual([]);
});
