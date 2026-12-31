import { describe, expect, it } from "vitest";
import { noCostText, replyEnding } from "./run-labels";

describe("what is said of a run", () => {
	it("names an ending a chat reply would otherwise hide", () => {
		expect(replyEnding("step-limit")).toBe("Step limit reached");
		expect(replyEnding("running")).toBeNull();
		expect(replyEnding("succeeded")).toBeNull();
	});

	it("does not blame missing prices for a cost that is not known yet", () => {
		expect(noCostText("running")).toBe("Pending");
		expect(noCostText("interrupted")).toBe("Not reported");
		expect(noCostText("succeeded")).toBe("No prices for this model");
	});
});
