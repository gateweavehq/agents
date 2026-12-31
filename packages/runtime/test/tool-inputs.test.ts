import { expect, it } from "vitest";
import cases from "./tool-inputs.cases.json" with { type: "json" };
import { answer, toolCases } from "./tool-inputs.corpus";
import { runtimeTools } from "./tool-schemas";

// tool-inputs.cases.json holds what each tool's zod input check answered before the move
// (AGT-391), on inputs made from its JSON Schema: lengths at and past each limit in plain text
// and in emoji, which zod counted as one character each, numbers at and past each bound, wrong
// types, missing and extra keys. The Valibot checks must accept the same inputs, give back the
// same values, and refuse the rest with the text the model read: zod's list of problems, each with
// its path and words. `remember` was recorded again from Valibot when it got its evidence field
// (AGT-385); the answers of every other tool are still zod's.
it("checks 1,838 tool inputs as recorded", async () => {
	const tools = runtimeTools();
	const inputs = await toolCases(tools, 60);
	expect(inputs).toHaveLength(cases.length);
	const wrong = [];
	for (const [index, { tool, input }] of inputs.entries()) {
		const got = { t: tool, ...((await answer(tools, tool, input)) as object) };
		if (JSON.stringify(got) !== JSON.stringify(cases[index]))
			wrong.push({ index, input, got, want: cases[index] });
	}
	expect(wrong.slice(0, 3)).toEqual([]);
	expect(wrong).toHaveLength(0);
});
