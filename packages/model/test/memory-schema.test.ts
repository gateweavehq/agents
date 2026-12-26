import * as v from "valibot";
import { expect, it } from "vitest";
import { memoryEditInput, memoryFilter, memoryInput, recallInput, rememberInput } from "../src";
import cases from "./memory-schema.cases.json" with { type: "json" };
import { digest, memoryCases } from "./memory-schema.corpus";

const SCHEMAS: Record<string, v.GenericSchema> = {
	memoryInput,
	memoryEditInput,
	memoryFilter,
	rememberInput,
	recallInput,
};

type Recorded = { s: string; ok: string } | { s: string; issues: [string, string][] };

/** What a schema answers, in the form the cases file keeps: a digest of the output, or each issue. */
function answer(schema: string, input: unknown): Recorded {
	const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, input);
	if (result.success) return { s: schema, ok: digest(result.output) };
	return {
		s: schema,
		issues: result.issues.map((issue) => [
			issue.path?.map((step) => String(step.key)).join(".") ?? "",
			issue.message,
		]),
	};
}

it("answers 2,000 memory inputs as zod did, output and refusal words alike", () => {
	const inputs = memoryCases(400);
	expect(inputs).toHaveLength(cases.length);
	const wrong = inputs
		.map(({ schema, input }, index) => ({
			index,
			input,
			got: answer(schema, input),
			want: cases[index],
		}))
		.filter(({ got, want }) => JSON.stringify(got) !== JSON.stringify(want));
	expect(wrong.slice(0, 5)).toEqual([]);
});
