import { ZodShapedError, zodParse } from "@gateweave/agents-model/schema";
import { expect, it } from "vitest";
import { codeReaderSubject } from "../src/code-readers";
import cases from "./code-reader-subject.cases.json" with { type: "json" };
import { CODE_READER_SUBJECTS } from "./code-reader-subject.corpus";

// code-reader-subject.cases.json holds what zod's .parse made of each value before the move
// (AGT-391): the value back, or the message of the ZodError it threw.
it("reads a code reader as zod's parse did, refusals word for word", () => {
	const answers = CODE_READER_SUBJECTS.map((value) => {
		try {
			return { value: zodParse(codeReaderSubject, value) };
		} catch (error) {
			if (!(error instanceof ZodShapedError)) throw error;
			return { message: error.message };
		}
	});
	expect(answers).toHaveLength(cases.length);
	const differ = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differ).toEqual([]);
});
