import * as v from "valibot";
import { expect, it, vi } from "vitest";
import recordings from "./flow-state.cases.json";
import { FLOW_STATES } from "./flow-state.corpus";

vi.mock("cloudflare:workers", () => ({ env: {} }));
const { flowStateForTest } = await import("./state");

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

// A refused state ends the flow, so only what is kept, and whether it is, are compared.
it("reads a connect flow's state back as zod did", () => {
	const kept = FLOW_STATES.map((value) => {
		const read = v.safeParse(flowStateForTest, value);
		return { kept: read.success ? deep(read.output) : false };
	});
	const plain = JSON.parse(JSON.stringify(kept)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
