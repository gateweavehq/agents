import { array } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { expect, it } from "vitest";
import {
	gitlabBranchAnswer,
	gitlabProjectAnswer,
	gitlabTreeEntryAnswer,
	gitlabUserAnswer,
} from "../src/gitlab/client";
import cases from "./gitlab-answers.cases.json" with { type: "json" };
import { gitlabAnswerCases } from "./gitlab-answers.corpus";

const READS = {
	user: gitlabUserAnswer,
	projects: array(gitlabProjectAnswer),
	branch: gitlabBranchAnswer,
	tree: array(gitlabTreeEntryAnswer),
};

// gitlab-answers.cases.json holds whether zod took each answer before the move (AGT-391), and
// what it kept.
it("takes and drops GitLab's answers as zod did", () => {
	const answers = gitlabAnswerCases().map(({ read, value }) => {
		const result = v.safeParse(READS[read] as v.GenericSchema, value);
		return result.success ? { output: result.output } : { refused: true };
	});
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
});
