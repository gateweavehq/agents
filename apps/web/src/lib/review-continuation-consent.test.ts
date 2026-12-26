import { expect, it } from "vitest";
import { differences } from "../../../../packages/model/test/continuation-objects.check";
import { reviewContinuationConsentInput } from "./registry";

it("reads an owner's review continuation consent as zod did", () => {
	const { checked, wrong } = differences({
		setReviewContinuationConsent: reviewContinuationConsentInput,
	});
	expect(checked).toBeGreaterThan(250);
	expect(wrong.slice(0, 3)).toEqual([]);
});
