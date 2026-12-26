import * as v from "valibot";
import { expect, it } from "vitest";
import * as inputs from "../src/inputs";
import { zodIssue } from "../src/schema";
import cases from "./runs.cases.json" with { type: "json" };
import { runsCases } from "./runs.corpus";
import { brief } from "./scans.corpus";

const SCHEMAS = {
	export: inputs.telemetryExportResult,
	refusals: inputs.wouldRefuseCounts,
	call: inputs.toolCallReport,
	batch: inputs.toolCallReportBatch,
	finish: inputs.runFinish,
	cursor: inputs.runCursor,
	filter: inputs.toolCallFilter,
};
const answerOf = (schema: v.GenericSchema, value: unknown) => {
	const result = v.safeParse(schema, value);
	return brief(
		result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) },
	);
};

// runs.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's words and
// order, or the value it kept. The tool-call cursor is the run cursor's shape, so it answers the same.
it("reads what the runtime reports of a run, and the Runs pages' cursors, as zod did", () => {
	const answers = runsCases().map(({ schema, value }) => answerOf(SCHEMAS[schema], value));
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
	const cursors = runsCases().filter(({ schema }) => schema === "cursor");
	for (const { value } of cursors) {
		expect(answerOf(inputs.toolCallCursor, value)).toEqual(answerOf(inputs.runCursor, value));
	}
});
