import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	EvaluationIntro,
	EXAMPLE_EXPECTED_PATH,
	EXAMPLE_EXPECTED_RESULT,
} from "./evaluation-intro";

// What a run's page says about evaluations while nothing is saved (WEB-328): what one is for, in
// two sentences, and one expected result to copy. It reads and writes nothing.

const html = renderToString(createElement(EvaluationIntro));
const text = html
	.replace(/<[^>]+>/g, "")
	.replace(/&#x27;/g, "'")
	.replace(/&quot;/g, '"');

describe("EvaluationIntro", () => {
	it("says in two sentences what an evaluation is for", () => {
		const intro = text.slice(0, text.indexOf("Example expected result"));
		expect(intro).toContain("An evaluation keeps this run's task as a test that code checks");
		expect(intro).toContain("compare models and instructions");
		expect(intro.trim().split(/(?<=\.)\s+/)).toHaveLength(2);
	});

	it("shows one example to copy: a file path and what the file holds", () => {
		expect(text).toContain(EXAMPLE_EXPECTED_PATH);
		expect(text).toContain("export function greeting(name: string): string {");
		expect(EXAMPLE_EXPECTED_RESULT.endsWith("\n")).toBe(true);
		expect(html).toMatch(/<button[^>]*type="button"[^>]*>.*Copy example<\/button>/s);
	});

	it("is text and a copy button only: no form, field or link", () => {
		expect(html).not.toMatch(/<(?:form|input|textarea|a)\b/);
	});
});
