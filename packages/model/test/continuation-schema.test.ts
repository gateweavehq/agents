import * as v from "valibot";
import { expect, it } from "vitest";
import {
	canonicalGitHubId,
	githubReviewSubmissionTime,
	reviewContinuationReviewers,
	reviewTimestamp,
	runPullRequest,
} from "../src";
import cases from "./continuation-schema.cases.json" with { type: "json" };
import { continuationCases, digest, type SchemaName } from "./continuation-schema.corpus";

const SCHEMAS: Record<SchemaName, v.GenericSchema> = {
	canonicalGitHubId,
	githubReviewSubmissionTime,
	reviewContinuationReviewers,
	reviewTimestamp,
	runPullRequest,
};

// continuation-schema.cases.json holds what the zod schemas answered before the move (AGT-391):
// the value each gave back, by digest, or each problem's path and words, in order.
it("reads 1,501 continuation ids, times, reviewer lists and pull requests as zod did", () => {
	const inputs = continuationCases(700);
	expect(inputs).toHaveLength(cases.length);
	const wrong = [];
	for (const [index, { schema, input }] of inputs.entries()) {
		const read = v.safeParse(SCHEMAS[schema], input);
		const got = read.success
			? { ok: digest(read.output) }
			: {
					problems: read.issues.map((issue) => [
						(issue.path ?? []).map((item) => String(item.key)).join("."),
						issue.message,
					]),
				};
		if (JSON.stringify(got) !== JSON.stringify(cases[index]))
			wrong.push({ index, schema, input, got, zod: cases[index] });
	}
	expect(wrong.length).toBe(0);
});
