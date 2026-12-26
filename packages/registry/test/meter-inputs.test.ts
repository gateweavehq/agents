import { zodParse } from "@gateweave/agents-model/schema";
import { expect, it } from "vitest";
import { meterInputs } from "../src/sandbox-meter";
import recordings from "./meter-inputs.cases.json";
import { METER_INPUTS, type MeterInput } from "./meter-inputs.corpus";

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
it("reads what registries hand the sandbox meter as zod did", () => {
	const answers = (Object.entries(METER_INPUTS) as [MeterInput, unknown[]][]).flatMap(
		([name, values]) =>
			values.map((value) => {
				try {
					return { kept: deep(zodParse(meterInputs[name], value)) };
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
