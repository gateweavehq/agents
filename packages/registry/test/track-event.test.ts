import * as v from "valibot";
import { expect, it } from "vitest";
import { trackEventForTest } from "../src/track-reports";
import recordings from "./track-event.cases.json";
import { TRACK_EVENTS } from "./track-event.corpus";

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

// A refused delivery starts nothing, so only what is kept, and whether it is, are compared.
it("reads Track's deliveries to a trigger as zod did", () => {
	const kept = TRACK_EVENTS.map((value) => {
		const read = v.safeParse(trackEventForTest, value);
		return { kept: read.success ? deep(read.output) : false };
	});
	const plain = JSON.parse(JSON.stringify(kept)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
