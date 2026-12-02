import { describe, expect, it } from "vitest";
import { consentSummaryFor } from "./oauth-consent-state";

describe("consentSummaryFor", () => {
	it("keeps a checked summary only for the query it validated", () => {
		const summary = { query: "signed=one", request: { workspaceName: "One" }, checked: true };
		expect(consentSummaryFor(summary, "signed=one")).toBe(summary);
	});

	it("makes a previous summary unavailable while a changed query is loading", () => {
		const summary = { query: "signed=one", request: { workspaceName: "One" }, checked: true };
		expect(consentSummaryFor(summary, "signed=two")).toEqual({
			query: "signed=two",
			request: null,
			checked: false,
		});
	});

	it("keeps an unsuccessful lookup unavailable after its own query finishes", () => {
		const failed = { query: "signed=bad", request: null, checked: true };
		expect(consentSummaryFor(failed, "signed=bad")).toEqual(failed);
		expect(consentSummaryFor(failed, "signed=bad").request).toBeNull();
	});
});
