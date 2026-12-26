import * as v from "valibot";
import { expect, it } from "vitest";
import { libraryEditInput, libraryTarget, writtenAssetInput } from "../src/inputs";
import { zodIssue } from "../src/schema";
import cases from "./library.cases.json" with { type: "json" };
import { libraryCases, shrink } from "./library.corpus";

const SCHEMAS = { target: libraryTarget, written: writtenAssetInput, edit: libraryEditInput };

// library.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's words
// and order, or the value it kept, long texts as `shrink` writes them.
it("reads where an asset goes in the library, written assets and edits of files as zod did", () => {
	const answers = libraryCases().map(({ schema, value }) => {
		const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, value);
		return result.success
			? { output: shrink(result.output) }
			: { issues: result.issues.map(zodIssue) };
	});
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
});
