import * as v from "valibot";
import { expect, it } from "vitest";
import { setupImportInput, setupManifest } from "../src/inputs";
import { zodIssue } from "../src/schema";
import { shrink } from "./library.corpus";
import cases from "./setup-files.cases.json" with { type: "json" };
import { setupFilesCases } from "./setup-files.corpus";

const SCHEMAS = { manifest: setupManifest, import: setupImportInput };

// setup-files.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's
// words and order, or the value it kept.
it("reads a setup's files and an imported setup as zod did", () => {
	const answers = setupFilesCases().map(({ schema, value }) => {
		const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, value);
		return shrink(
			result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) },
		);
	});
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
});
