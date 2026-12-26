import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { parseWikiSteering, wikiStartInput } from "../src/wiki";
import recorded from "./wiki-steering.cases.json" with { type: "json" };
import { digest, startInputs, steeringTexts } from "./wiki-steering.corpus";

// The wiki's steering file and its start request moved from zod to Valibot (AGT-391). The cases
// file holds zod 4.6.7's answers, recorded before the move, for the inputs wiki-steering.corpus.ts
// makes: a refusal word for word, and an accepted steering file by a digest of what it became.

describe("the wiki's checks answer as they did with zod", () => {
	const texts = steeringTexts(recorded.steering.length);

	it.each(texts.map((text, index) => [index, text] as const))("steering case %i", (index, text) => {
		const read = parseWikiSteering(text);
		expect("problem" in read ? read.problem : `ok ${digest(read)}`).toBe(recorded.steering[index]);
	});

	it.each(startInputs().map((input, index) => [index, input] as const))(
		"start case %i",
		(index, input) => {
			const read = v.safeParse(wikiStartInput, input);
			const answer = read.success
				? { ok: true, output: read.output }
				: {
						ok: false,
						problems: read.issues.map(
							(issue) =>
								`${(issue.path ?? []).map((step) => String(step.key)).join(".")} | ${issue.message}`,
						),
					};
			expect(answer).toEqual(recorded.start[index]);
		},
	);
});
