import * as v from "valibot";
import { expect, it } from "vitest";
import { reviewCounts, reviewSetupPlan } from "../src";
import { digest } from "./continuation-schema.corpus";
import cases from "./review-setup.cases.json" with { type: "json" };
import { reviewSetupCases } from "./review-setup.corpus";

const SCHEMAS = { plan: reviewSetupPlan, counts: reviewCounts } as const;

// review-setup.cases.json holds what the zod schemas answered before the move (AGT-391): the
// value each gave back, by digest, or each problem's path and words, in order.
it("reads review setups and review counts as zod did", () => {
	const inputs = reviewSetupCases();
	expect(inputs).toHaveLength(cases.length);
	const wrong = [];
	for (const [index, { schema, value }] of inputs.entries()) {
		const read = v.safeParse(SCHEMAS[schema], value);
		const got = read.success
			? { ok: digest(read.output) }
			: {
					problems: read.issues.map((issue) => [
						(issue.path ?? []).map((item) => String(item.key)).join("."),
						issue.message,
					]),
				};
		if (JSON.stringify(got) !== JSON.stringify(cases[index]))
			wrong.push({ index, schema, got, zod: cases[index] });
	}
	expect(wrong).toEqual([]);
});
