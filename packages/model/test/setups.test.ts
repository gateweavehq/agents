import * as v from "valibot";
import { expect, it } from "vitest";
import { setupInput, setupPins } from "../src/inputs";
import { zodIssue } from "../src/schema";
import cases from "./setups.cases.json" with { type: "json" };
import { setupsCases } from "./setups.corpus";

const SCHEMAS = { setup: setupInput, pins: setupPins };

// setups.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's words
// and order, or the value it kept.
it("reads a setup and the assets it pins as zod did", () => {
	const answers = setupsCases().map(({ schema, value }) => {
		const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, value);
		return result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) };
	});
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
});
