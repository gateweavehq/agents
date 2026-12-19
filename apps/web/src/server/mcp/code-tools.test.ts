import { describe, expect, it } from "vitest";
import { linesOf } from "./code-tools";

describe("a file's lines, one answer at a time", () => {
	it("returns the lines asked for, and where the rest starts", () => {
		expect(linesOf("a\nb\nc\n", 2, 2)).toEqual({
			text: "b\n",
			startLine: 2,
			endLine: 2,
			totalLines: 3,
			nextLine: null,
		});
		expect(linesOf("a\nb\nc")).toMatchObject({ text: "a\nb\nc\n", totalLines: 3, nextLine: null });
	});

	it("stops at the byte limit on a line boundary and says where to go on", () => {
		const part = linesOf("aaaa\nbbbb\ncccc\n", 1, undefined, 10);
		expect(part).toMatchObject({ text: "aaaa\nbbbb\n", endLine: 2, nextLine: 3 });
		expect(linesOf("aaaa\nbbbb\ncccc\n", 3, undefined, 10)).toMatchObject({
			text: "cccc\n",
			nextLine: null,
		});
	});

	it("never cuts a line: one longer than the limit is named, with no part of it sent", () => {
		const text = `${"x".repeat(20)}\nnext\n`;
		expect(linesOf(text, 1, undefined, 8)).toEqual({
			text: "",
			startLine: 1,
			endLine: 0,
			totalLines: 2,
			nextLine: 2,
			tooLong: { line: 1, bytes: 21 },
		});
		// Lines before it come whole, and the answer stops in front of it.
		expect(linesOf(`ok\n${text}`, 1, undefined, 8)).toMatchObject({
			text: "ok\n",
			endLine: 1,
			nextLine: 2,
		});
		expect(linesOf(text, 2, undefined, 8)).toMatchObject({ text: "next\n", nextLine: null });
	});

	it("does not split a character of several bytes", () => {
		const part = linesOf("ğğğğ\n", 1, undefined, 5);
		expect(part.text).toBe("");
		expect(part.tooLong).toEqual({ line: 1, bytes: 9 });
	});

	it("is empty past the end", () => {
		expect(linesOf("a\n", 5)).toMatchObject({ text: "", totalLines: 1, nextLine: null });
	});
});
