import { zodParse } from "@gateweave/agents-model/schema";
import { expect, it } from "vitest";
import { tokenResponseSchema } from "../src/oauth";
import recordings from "./oauth-token.cases.json";
import { TOKEN_ANSWERS } from "./oauth-token.corpus";

// A refused answer throws to the sign-in's caller, so its error's name and words are compared too.
it("reads GitHub's answer to a code as zod did", () => {
	const answers = TOKEN_ANSWERS.map((value) => {
		try {
			const kept = zodParse(tokenResponseSchema, value);
			return { kept: { keys: Object.keys(kept), ...kept } };
		} catch (error) {
			return { thrown: { name: (error as Error).name, message: (error as Error).message } };
		}
	});
	const plain = JSON.parse(JSON.stringify(answers)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
