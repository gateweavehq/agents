import * as v from "valibot";
import { expect, it } from "vitest";
import {
	envName,
	envSecretInput,
	envSetContent,
	envSetEditInput,
	envSetInput,
} from "../src/inputs";
import { zodIssue } from "../src/schema";
import cases from "./env.cases.json" with { type: "json" };
import { envCases } from "./env.corpus";

const SCHEMAS = {
	name: envName,
	content: envSetContent,
	set: envSetInput,
	setEdit: envSetEditInput,
	secret: envSecretInput,
};

// env.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's words
// and order, or the value it kept.
it("reads environment sets and secrets as zod did", () => {
	const answers = envCases().map(({ schema, value }) => {
		const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, value);
		return result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) };
	});
	const differ = answers.flatMap((answer, n) =>
		JSON.stringify(answer) === JSON.stringify(cases[n]) ? [] : [n],
	);
	expect(differ).toEqual([]);
	expect(answers).toEqual(cases);
});
