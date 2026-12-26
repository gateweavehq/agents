import { expect, it } from "vitest";
import { differences } from "../../model/test/continuation-objects.check";
import { runEvaluationExpectation } from "../src/evaluation-expectation";
import {
	reviewContinuationObservation,
	reviewContinuationRepositoryBinding,
	storedReviewContinuationConsent,
} from "../src/review-continuation-consent";
import {
	reviewContinuationInput,
	reviewContinuationSnapshot,
} from "../src/review-continuation-evidence";

it("reads review continuation's bindings, consent, receipts and evaluation expectations as zod did", () => {
	const { checked, wrong } = differences({
		reviewContinuationRepositoryBinding,
		reviewContinuationObservation,
		storedReviewContinuationConsent,
		reviewContinuationInput,
		reviewContinuationSnapshot,
		runEvaluationExpectation,
	});
	expect(checked).toBeGreaterThan(2000);
	expect(wrong.slice(0, 3)).toEqual([]);
});
