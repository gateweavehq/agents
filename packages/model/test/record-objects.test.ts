import { expect, it } from "vitest";
import { minLength, number, pipe, record, string, zodParse } from "../src/schema";
import recordings from "./record-objects.cases.json" with { type: "json" };
import { RECORD_OBJECTS } from "./record-objects.corpus";

const SCHEMAS = [record(string(), number()), record(pipe(string(), minLength(2)), number())];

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

it("reads every kind of object as zod's record read it", () => {
	const answers = SCHEMAS.flatMap((schema) =>
		RECORD_OBJECTS.map((value) => {
			try {
				return { kept: deep(zodParse(schema, value)) };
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
