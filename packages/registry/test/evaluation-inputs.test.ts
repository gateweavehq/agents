import { zodParse } from "@gateweave/agents-model/schema";
import { expect, it } from "vitest";
import {
	evaluationEditRevision,
	evaluationInstallationBinding,
} from "../src/evaluation-expectation";
import { observedOutcomeHashForTest } from "../src/registry-evaluations";
import recordings from "./evaluation-inputs.cases.json";
import { EVALUATION_INPUTS, type EvaluationInput } from "./evaluation-inputs.corpus";

const SCHEMAS = {
	evaluationEditRevision,
	evaluationInstallationBinding,
	observedOutcomeHash: observedOutcomeHashForTest,
};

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
it("reads what an evaluation run hands the registry as zod did", () => {
	const answers = (Object.entries(EVALUATION_INPUTS) as [EvaluationInput, unknown[]][]).flatMap(
		([name, values]) =>
			values.map((value) => {
				try {
					return { kept: deep(zodParse(SCHEMAS[name], value)) };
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
