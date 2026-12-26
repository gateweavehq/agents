import { registryRowId } from "@gateweave/agents-model";
import { ZodShapedError, zodParse } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { expect, it } from "vitest";
import { rowIds } from "../src/registry-keys";
import cases from "./registry-id.cases.json" with { type: "json" };
import { REGISTRY_ID_LISTS, REGISTRY_ID_VALUES } from "./registry-id.corpus";

// As the registry reads them: a row id, one that may be missing, and projects' and scans' lists.
const SCHEMAS = {
	id: [registryRowId, REGISTRY_ID_VALUES],
	optional: [v.optional(registryRowId), REGISTRY_ID_VALUES],
	ids: [rowIds, REGISTRY_ID_LISTS],
} as const;

// registry-id.cases.json holds what zod's .parse made of each value before the move (AGT-391):
// the value back, or the message of the ZodError it threw.
it("reads a row id as zod's parse did, refusals word for word", () => {
	const answers = Object.entries(SCHEMAS).flatMap(([name, [schema, values]]) =>
		values.map((value) => {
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
