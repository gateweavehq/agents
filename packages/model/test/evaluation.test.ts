import * as v from "valibot";
import { expect, it } from "vitest";
import * as e from "../src/evaluation-draft";
import { zodIssue } from "../src/schema";
import cases from "./evaluation.cases.json" with { type: "json" };
import { evaluationCases } from "./evaluation.corpus";

const SCHEMAS = {
	expectation: e.evaluationExpectationStatus,
	revision: e.runStartingRevision,
	policy: e.evaluationRuntimePolicy,
	manifest: e.evaluationSetupManifest,
};

// evaluation.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's
// words and order, or the value it kept.
it("reads what an evaluation keeps of a run as zod did", () => {
	const answers = evaluationCases().map(({ schema, value }) => {
		const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, value);
		return result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) };
	});
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
});
