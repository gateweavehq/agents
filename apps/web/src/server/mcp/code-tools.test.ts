import { describe, expect, it } from "vitest";
import { CODE_ANSWER_BYTES } from "./code-audit";
import { linesOf, packPatches } from "./code-tools";

describe("a file's lines, one answer at a time", () => {
	it("returns the lines asked for, and where the rest starts", () => {
		expect(linesOf("a\nb\nc\n", 2, 2)).toEqual({
			text: "b\n",
			startLine: 2,
			endLine: 2,
			totalLines: 3,
			nextLine: null,
		});
		// As the file holds it: no newline is added after a last line that has none.
		expect(linesOf("a\nb\nc")).toMatchObject({ text: "a\nb\nc", totalLines: 3, nextLine: null });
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

	it("measures a last line with no newline after it as the file holds it", () => {
		// Exactly the limit, unterminated: it fits whole and gains no newline.
		expect(linesOf("ab\ncde", 2, undefined, 3)).toEqual({
			text: "cde",
			startLine: 2,
			endLine: 2,
			totalLines: 2,
			nextLine: null,
		});
		expect(linesOf("x".repeat(CODE_ANSWER_BYTES))).toMatchObject({
			text: "x".repeat(CODE_ANSWER_BYTES),
			endLine: 1,
			nextLine: null,
		});
		// The same line with its newline is one byte over.
		expect(linesOf("cde\n", 1, undefined, 3).tooLong).toEqual({ line: 1, bytes: 4 });
		expect(linesOf("ab\ncde", 1, undefined, 6).text).toBe("ab\ncde");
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

describe("a diff's patches, one answer at a time", () => {
	const file = (path: string, patch?: string, changed = 1) => ({
		path,
		status: "modified",
		additions: changed,
		deletions: 0,
		...(patch === undefined ? {} : { patch }),
	});

	it("never cuts a patch, and goes on from the first that does not fit", () => {
		const part = packPatches([file("a", "12345"), file("b", "123456"), file("c", "1")], 0, 10);
		expect(part.files.map((each) => each.path)).toEqual(["a"]);
		expect(part).toMatchObject({ bytes: 5, next: 1 });
		expect(
			packPatches([file("a", "12345"), file("b", "123456"), file("c", "1")], 1, 10),
		).toMatchObject({
			bytes: 7,
			next: null,
		});
	});

	it("says why a file has no patch: binary when it changes no lines, too large otherwise", () => {
		const part = packPatches(
			[file("logo.png", undefined, 0), file("big", undefined), file("huge", "x".repeat(11))],
			0,
			10,
		);
		expect(part.files).toEqual([
			{ path: "logo.png", status: "modified", patch: null, reason: "binary" },
			{ path: "big", status: "modified", patch: null, reason: "too_large" },
			{ path: "huge", status: "modified", patch: null, reason: "too_large" },
		]);
		expect(part.next).toBeNull();
	});
});
