import { expect, it } from "vitest";
import cases from "./review-inputs.cases.json" with { type: "json" };
import { reviewCases } from "./review-inputs.corpus";
import { answer } from "./tool-inputs.corpus";
import { runtimeTools } from "./tool-schemas";

// review-inputs.cases.json holds what submit_review's zod check answered before the move
// (AGT-391): findings with each field at and past its limits, in plain text and emoji, commands
// with control characters, wrong types, missing and extra keys, and lists of findings past 20. The
// Valibot check must accept the same inputs, give back the same values (defaults and trimming
// included), and refuse the rest with the text the model read.
it("checks 1,426 submit_review inputs as zod did", async () => {
	const tools = runtimeTools();
	const inputs = reviewCases(1200);
	expect(inputs).toHaveLength(cases.length);
	const wrong = [];
	for (const [index, input] of inputs.entries()) {
		const got = await answer(tools, "submit_review", input);
		if (JSON.stringify(got) !== JSON.stringify(cases[index]))
			wrong.push({ index, input, got, want: cases[index] });
	}
	expect(wrong.slice(0, 3)).toEqual([]);
	expect(wrong).toHaveLength(0);
});
