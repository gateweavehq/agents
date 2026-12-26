import * as v from "valibot";
import { expect, it } from "vitest";
import { turnVia } from "../src/inputs";
import { zodIssue } from "../src/schema";
import cases from "./turn-via.cases.json" with { type: "json" };
import { turnVias } from "./turn-via.corpus";

// turn-via.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's words
// and order, or the value it kept.
it("reads the edge a nested turn comes through as zod did", () => {
	const answers = turnVias().map((value) => {
		const result = v.safeParse(turnVia, value);
		return result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) };
	});
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
});
