import { expect, it } from "vitest";
import { differences } from "../../model/test/continuation-objects.check";
import { reviewAdmissionExpected } from "../src/review-admission";

it("reads the coordinates a review admission expects as zod did", () => {
	const { checked, wrong } = differences({ reviewAdmissionExpected });
	expect(checked).toBeGreaterThan(300);
	expect(wrong.slice(0, 3)).toEqual([]);
});
