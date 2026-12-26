import * as v from "valibot";
import { expect, it } from "vitest";
import { newTeamInput, projectInput, projectPatch, teamGraphInput } from "../src/inputs";
import { zodIssue } from "../src/schema";
import cases from "./teams.cases.json" with { type: "json" };
import { teamsCases } from "./teams.corpus";

const SCHEMAS = {
	project: projectInput,
	patch: projectPatch,
	newTeam: newTeamInput,
	graph: teamGraphInput,
};

// teams.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's words
// and order, or the value it kept.
it("reads projects, their changes, new teams and a team's members and edges as zod did", () => {
	const answers = teamsCases().map(({ schema, value }) => {
		const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, value);
		return result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) };
	});
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
});
