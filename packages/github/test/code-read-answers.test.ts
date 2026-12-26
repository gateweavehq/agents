import { zodParse } from "@gateweave/agents-model/schema";
import { expect, it } from "vitest";
import { codeReadSchemas } from "../src/code-read";
import recordings from "./code-read-answers.cases.json";
import { CODE_READ_ANSWERS, type CodeReadAnswer } from "./code-read-answers.corpus";

/** Each object with the order of its keys, which JSON alone would not show for one left undefined. */
const deep = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(deep)
		: typeof value === "object" && value !== null
			? {
					keys: Object.keys(value),
					...Object.fromEntries(Object.entries(value).map(([key, each]) => [key, deep(each)])),
				}
			: value;

// A refused answer throws to the caller, so its error's name and words are compared too.
it("reads GitHub's answers about refs and trees, and the ids it is given, as zod did", () => {
	const answers = (Object.entries(CODE_READ_ANSWERS) as [CodeReadAnswer, unknown[]][]).flatMap(
		([name, values]) =>
			values.map((value) => {
				try {
					return { kept: deep(zodParse(codeReadSchemas[name], value)) };
				} catch (error) {
					return { thrown: { name: (error as Error).name, message: (error as Error).message } };
				}
			}),
	);
	const plain = JSON.parse(JSON.stringify(answers)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
