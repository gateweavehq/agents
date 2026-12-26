import * as v from "valibot";
import { expect, it } from "vitest";
import { gitlabConnectionInput, gitlabPush, keyAddedBy } from "../src/inputs";
import { zodIssue } from "../src/schema";
import cases from "./gitlab.cases.json" with { type: "json" };
import { gitlabCases } from "./gitlab.corpus";

const SCHEMAS = { connection: gitlabConnectionInput, creator: keyAddedBy, push: gitlabPush };

// gitlab.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's words
// and order, or the value it kept. The registry used only whether a push event was read, and what.
it("reads a GitLab's address and token, who connected it, and a push event as zod did", () => {
	const answers = gitlabCases().map(({ schema, value }) => {
		const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, value);
		if (schema === "push") return result.success ? { output: result.output } : { refused: true };
		return result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) };
	});
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
});
