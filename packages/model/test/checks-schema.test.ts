import * as v from "valibot";
import { expect, it } from "vitest";
import { repositoryChecksInput } from "../src";
import cases from "./checks-schema.cases.json" with { type: "json" };
import { checksCases, digest } from "./checks-schema.corpus";

// checks-schema.cases.json holds what the zod schema answered before the move (AGT-391): the list
// it gave back, by digest, or each problem's path and words, in order, since the repository's page
// shows the first.
it("reads 659 lists of checks as zod did", () => {
	const inputs = checksCases(600);
	expect(inputs).toHaveLength(cases.length);
	const wrong = [];
	for (const [index, input] of inputs.entries()) {
		const read = v.safeParse(repositoryChecksInput, input);
		const got = read.success
			? { ok: digest(read.output) }
			: {
					problems: read.issues.map((issue) => [
						(issue.path ?? []).map((item) => String(item.key)).join("."),
						issue.message,
					]),
				};
		if (JSON.stringify(got) !== JSON.stringify(cases[index])) wrong.push({ index, input, got });
	}
	expect(wrong.slice(0, 3)).toEqual([]);
});
