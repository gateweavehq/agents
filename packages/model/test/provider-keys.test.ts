import * as v from "valibot";
import { expect, it } from "vitest";
import { keyAddedBy, modelKeyCapsInput, providerKeyInput } from "../src/inputs";
import { zodIssue } from "../src/schema";
import cases from "./provider-keys.cases.json" with { type: "json" };
import { providerKeyCases } from "./provider-keys.corpus";

const SCHEMAS = {
	providerKey: providerKeyInput,
	modelKeyCaps: modelKeyCapsInput,
	addedBy: keyAddedBy,
};

// provider-keys.cases.json holds zod's answers before the move (AGT-391): every problem, in
// zod's words and order, or the value it kept.
it("reads a provider's key, the spending caps and who saved a key as zod did", () => {
	const answers = providerKeyCases().map(({ schema, value }) => {
		const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, value);
		return result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) };
	});
	expect(answers).toEqual(cases);
});
