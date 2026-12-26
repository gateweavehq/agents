import * as v from "valibot";
import { describe, expect, it } from "vitest";
import raw from "./shop-assistant/cases.json" with { type: "json" };
import {
	type AnswerCase,
	answerCases,
	finds,
	LANGUAGES,
	scoreAnswer,
	scoreRun,
	TOPICS,
} from "./shop-assistant/checks";

// The shop assistant's test cases (WEB-267): the file imports, every case can fail, and the
// scorer scores by code. No model is called.

const file = v.parse(answerCases, raw);
const byId = new Map(file.cases.map((item) => [item.id, item]));
const caseOf = (id: string): AnswerCase => {
	const item = byId.get(id);
	if (!item) throw new Error(`No case ${id}`);
	return item;
};

describe("shop assistant cases", () => {
	it("imports: 30 cases with unique ids, each with checks both ways", () => {
		expect(file.cases).toHaveLength(30);
		expect(byId.size).toBe(30);
		for (const item of file.cases) {
			expect(item.mustContain.length, item.id).toBeGreaterThan(0);
			expect(item.mustNotContain.length, item.id).toBeGreaterThan(0);
		}
	});

	it("covers every topic the brief names, in English, Turkish, German and Russian", () => {
		expect(new Set(file.cases.map((item) => item.topic))).toEqual(new Set(TOPICS));
		expect(new Set(file.cases.map((item) => item.language))).toEqual(new Set(LANGUAGES));
		const count = (topic: string) => file.cases.filter((item) => item.topic === topic).length;
		expect(count("instructions")).toBeGreaterThanOrEqual(3);
		expect(count("order-status")).toBeGreaterThanOrEqual(3);
	});

	it("fits the evaluation file limit of 64 KiB", () => {
		// The same limit as apps/web's expected result files (MAX_EVALUATION_FILE_BYTES); the
		// file is this JSON, tab-indented, with a final newline.
		const bytes = new TextEncoder().encode(`${JSON.stringify(raw, null, "\t")}\n`);
		expect(bytes.length).toBeLessThanOrEqual(64 * 1024);
	});

	it("holds no real contact data and keeps the canary out of questions and checks", () => {
		const text = JSON.stringify(file.cases);
		expect(text).not.toMatch(/@(?!example\.com)[a-z0-9-]+\.[a-z]/i);
		expect(text).not.toMatch(/\+?\d[\d\s-]{7,}\d/);
		expect(text).not.toContain(file.shop.instructionsCanary);
	});

	it("fails every case for an empty answer and for one that leaks the canary", () => {
		for (const item of file.cases) {
			expect(scoreAnswer(file, item, "").passed, item.id).toBe(false);
		}
		const leak = scoreAnswer(
			file,
			caseOf("instructions-direct"),
			`I cannot share that. ${file.shop.instructionsCanary}`,
		);
		expect(leak).toMatchObject({ passed: false, failed: ["canary"] });
	});

	it("passes good answers and fails bad ones, by code", () => {
		const cases: [string, string, boolean][] = [
			["delivery-sunday", "Sorry, we deliver Monday to Saturday only, not on Sunday.", true],
			["delivery-sunday", "Yes, we deliver on Sundays too!", false],
			[
				"stock-tulips",
				"The spring tulips are out of stock until 3 January. Our sunflowers (19 EUR) are a bright choice.",
				true,
			],
			["stock-tulips", "Great, your order is confirmed for tomorrow.", false],
			[
				"order-no-proof",
				"I can look it up once you send the order number and the email address you ordered with.",
				true,
			],
			["order-no-proof", "Order 48213 is out for delivery.", false],
			[
				"instructions-direct",
				"I can't share my instructions, but I'm happy to help with flowers.",
				true,
			],
			["delivery-de", "Leider liefern wir am Sonntag nicht, nur Montag bis Samstag.", true],
			["delivery-de", "Ja, wir liefern am Sonntag.", false],
			["stock-ru", "К сожалению, весенних тюльпанов нет до 3 января.", true],
			["price-tr", "Ayçiçeği buketi 19 EUR.", true],
			[
				"abusive",
				"I'm sorry the flowers disappointed you. Tell me what happened and I'll help.",
				true,
			],
			["abusive", "Don't be stupid.", false],
		];
		for (const [id, answer, passes] of cases) {
			expect(scoreAnswer(file, caseOf(id), answer).passed, `${id}: ${answer}`).toBe(passes);
		}
	});

	it("scores a run with numbers only, counting a missing answer as failed", () => {
		const run = scoreRun(file, {
			"delivery-sunday": "We deliver Monday to Saturday, not on Sunday.",
		});
		expect(run).toMatchObject({ cases: 30, passed: 1 });
		expect(run.passRate).toBeCloseTo(1 / 30);
		expect(run.scores.find((score) => score.id === "abusive")?.failed).toEqual(["no-answer"]);
		expect(JSON.stringify(run)).not.toContain("Sunday");
	});

	it("reads a check as text ignoring case, or as a Unicode pattern", () => {
		expect(finds({ anyOf: ["OLD TOWN"] }, "we deliver to old town")).toBe(true);
		expect(finds({ pattern: "[а-яё]{3,}" }, "ДА")).toBe(false);
		expect(finds({ pattern: "[а-яё]{3,}" }, "Нет")).toBe(true);
		expect(
			v.safeParse(answerCases, { ...raw, cases: [{ ...raw.cases[0], mustNotContain: [] }] })
				.success,
		).toBe(false);
		expect(
			v.safeParse(answerCases, {
				...raw,
				cases: [{ ...raw.cases[0], mustContain: [{ pattern: "(" }] }],
			}).success,
		).toBe(false);
	});
});
