import * as v from "valibot";
import { describe, expect, it } from "vitest";
import recorded from "./model-plan.cases.json" with { type: "json" };
import { MODEL_PLANS } from "./model-plan.corpus";
import { modelPlanForTest } from "./write";

/** The value with each object's keys named, in order, and left-out values marked. */
const deep = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(deep)
		: value && typeof value === "object"
			? {
					keys: Object.keys(value),
					...Object.fromEntries(Object.entries(value).map(([k, x]) => [k, deep(x)])),
				}
			: value === undefined
				? "(undefined)"
				: value;

describe("the model's wiki plan", () => {
	it("is read as zod read it, defaults and key order included", () => {
		const got = MODEL_PLANS.map((value) => {
			const parsed = v.safeParse(modelPlanForTest, value);
			return { kept: parsed.success ? deep(parsed.output) : false };
		});
		expect(got).toEqual(recorded);
	});
});
