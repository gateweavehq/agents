// @vitest-environment happy-dom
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
const page = new DOMParser().parseFromString(html, "text/html");

describe("EvaluationIntro", () => {
	it("says in two sentences what an evaluation is for", () => {
		const intro = page.querySelector("p")?.textContent ?? "";
		expect(intro).toContain("An evaluation keeps this run's task as a test that code checks");
		expect(intro).toContain("compare models and instructions");
		expect(intro.trim().split(/(?<=\.)\s+/)).toHaveLength(2);
	});

	it("shows one example to copy: a file path and what the file holds", () => {
		expect(page.querySelector("summary")?.textContent).toBe("Example expected result");
		expect(page.querySelector("details p code")?.textContent).toBe(EXAMPLE_EXPECTED_PATH);
		const example = page.querySelector("pre code")?.textContent;
		expect(example).toBe(EXAMPLE_EXPECTED_RESULT);
		expect(example).toContain("export function greeting(name: string): string {");
		expect(EXAMPLE_EXPECTED_RESULT.endsWith("\n")).toBe(true);
		expect(page.querySelector('button[type="button"]')?.textContent?.trim()).toBe("Copy example");
	});

	it("is text and a copy button only: no form, field or link", () => {
		expect(page.querySelector("form, input, textarea, a")).toBeNull();
	});
});
