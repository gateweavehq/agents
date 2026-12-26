import { REVIEW_MESSAGE_LIMIT } from "@gateweave/agents-model";
import { zodIssue } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { expect, it } from "vitest";
import { sha256 } from "../../model/test/sha256";
import * as checks from "../src/inline-checks";
import cases from "./inline-checks.cases.json" with { type: "json" };
import { type CheckName, inlineCases } from "./inline-checks.corpus";

const SCHEMAS: Record<CheckName, v.GenericSchema> = {
	setterName: checks.setterName,
	headerMap: checks.headerMap,
	wholeNumber: checks.wholeNumber,
	positiveWhole: checks.positiveWhole,
	flag: checks.flag,
	digestText: checks.digestText,
	text1000: checks.textUpTo(1000),
	text200: checks.textUpTo(200),
	text500: checks.textUpTo(500),
	setupLink: checks.setupLink,
	evidenceHead: checks.evidenceHead,
	evidencePullNumber: checks.evidencePullNumber,
	optionalVersion: checks.optionalVersion,
	text100AtMost: checks.textAtMost(100),
	reviewMessage: checks.textAtMost(REVIEW_MESSAGE_LIMIT),
	requestId: checks.requestId,
	applicationState: checks.applicationState,
	repositoryProvider: checks.repositoryProvider,
};

// inline-checks.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's
// words and order, or the value it kept.
it("reads the registry's plain values as zod did", () => {
	const answers = inlineCases().map(({ check, value }) => {
		const result = v.safeParse(SCHEMAS[check], value);
		if (!result.success) return { issues: result.issues.map(zodIssue) };
		const { output } = result;
		return typeof output === "string" && output.length > 4096
			? { output: { textOf: output.length, sha256: sha256(output) } }
			: { output };
	});
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	// As JSON, the form they were recorded in: -0 reads as 0, and a value left out (undefined) as none.
	expect(JSON.parse(JSON.stringify(answers))).toEqual(cases);
});
