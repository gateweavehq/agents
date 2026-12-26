import * as v from "valibot";
import { expect, it } from "vitest";
import * as inputs from "../src/inputs";
import { zodIssue } from "../src/schema";
import cases from "./scans.cases.json" with { type: "json" };
import { brief, scansCases } from "./scans.corpus";

const SCHEMAS = {
	path: inputs.repositoryPath,
	objectId: inputs.gitObjectId,
	metadata: inputs.metadata,
	file: inputs.scannedFile,
	treeFile: inputs.scannedTreeFile,
	asset: inputs.detectedAsset,
	agent: inputs.detectedAgent,
	problem: inputs.scanProblem,
	scan: inputs.scanResult,
};

// scans.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's words
// and order, or the value it kept.
it("reads a scan and its parts as zod did", () => {
	const answers = scansCases().map(({ schema, value }) => {
		const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, value);
		return brief(
			result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) },
		);
	});
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
});
