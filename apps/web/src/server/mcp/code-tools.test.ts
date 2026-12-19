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

	it("cuts one line longer than the limit, so a reader still moves forward", () => {
		const part = linesOf(`${"x".repeat(20)}\nnext\n`, 1, undefined, 8);
		expect(part).toMatchObject({ text: "xxxxxxxx", startLine: 1, endLine: 1, nextLine: 2 });
	});

	it("is empty past the end", () => {
		expect(linesOf("a\n", 5)).toMatchObject({ text: "", totalLines: 1, nextLine: null });
	});
});
