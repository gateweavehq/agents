import { REVIEW_GATE, reviewGateLine, reviewGatePassed } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";

describe("the review replay gate", () => {
	it("offers the ready-made card with the recorded gate", () => {
		expect(REVIEW_GATE.passed).not.toBeNull();
		expect(reviewGatePassed()).toBe(true);
	});

	it("hides the ready-made card for a gate with no passed run", () => {
		expect(reviewGatePassed({ passed: null })).toBe(false);
	});

	it("records the replay run and its blind precision check", () => {
		expect(REVIEW_GATE.passed).toEqual({
			date: "2026-11-27",
			engine: "claude-code",
			model: "claude-sonnet-5-5",
			hits: 14,
			findings: { total: 115, real: 115 },
			checked: { sample: 15, real: 15 },
		});
		expect(REVIEW_GATE.passed?.hits).toBeGreaterThanOrEqual(REVIEW_GATE.bar.hits);
	});

	it("shows counts for the model measured, never a bare percentage", () => {
		const pass = REVIEW_GATE.passed;
		if (!pass) throw new Error("The gate has no passed run.");
		const line = reviewGateLine(pass);
		expect(line).toBe(
			"The replay gate passed on 2026-11-27 with Claude Code on claude-sonnet-5-5: 14 of 35 seeded defects found, and 115 of 115 findings judged real by a reviewer from another model family (15 of 15 in a blind check). Other models have not been measured.",
		);
		expect(line).not.toContain("%");
	});

	it("takes the figures from the gate it is given", () => {
		const line = reviewGateLine({
			date: "2026-12-01",
			engine: "codex",
			model: "gpt-x",
			hits: 20,
			findings: { total: 40, real: 31 },
			checked: { sample: 10, real: 9 },
		});
		expect(line).toContain("2026-12-01 with Codex on gpt-x");
		expect(line).toContain("20 of 35 seeded defects found");
		expect(line).toContain("31 of 40 findings judged real");
		expect(line).toContain("(9 of 10 in a blind check)");
	});
});
