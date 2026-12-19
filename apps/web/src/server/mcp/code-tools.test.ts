import { describe, expect, it } from "vitest";
import { CODE_ANSWER_BYTES } from "./code-audit";
import { linesOf, packPatches, UNTRUSTED_SOURCE } from "./code-tools";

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

	const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
	const sent = (path: string, text: string) => ({
		path,
		status: "modified",
		patch: { untrusted: true, source: UNTRUSTED_SOURCE, text },
	});
	// Each entry is counted as sent, with the comma after it.
	const sized = (entry: unknown) => json(entry) + 1;

	it("never cuts a patch, and goes on from the first that does not fit", () => {
		const files = [file("a", "12345"), file("b", "123456"), file("c", "1")];
		const max = sized(sent("a", "12345")) + sized(sent("b", "123456")) - 1;
		const part = packPatches(files, 0, max);
		expect(part.files.map((each) => each.path)).toEqual(["a"]);
		expect(part).toMatchObject({ bytes: sized(sent("a", "12345")), next: 1 });
		expect(packPatches(files, 1, max)).toMatchObject({
			bytes: sized(sent("b", "123456")) + sized(sent("c", "1")),
			next: null,
		});
	});

	it("says why a file has no patch: binary when it changes no lines, too large otherwise", () => {
		const part = packPatches(
			[file("logo.png", undefined, 0), file("big", undefined), file("huge", "x".repeat(300))],
			0,
			400,
		);
		expect(part.files).toEqual([
			{ path: "logo.png", status: "modified", patch: null, reason: "binary" },
			{ path: "big", status: "modified", patch: null, reason: "too_large" },
			{ path: "huge", status: "modified", patch: null, reason: "too_large" },
		]);
		expect(part.next).toBeNull();
	});

	it("pages files with no patch by what they take to send, and always moves on", () => {
		const files = Array.from({ length: 3000 }, (_, index) =>
			file(`assets/image-${index}.png`, undefined, 0),
		);
		let at: number | null = 0;
		let seen = 0;
		let pages = 0;
		while (at !== null) {
			const part = packPatches(files, at, CODE_ANSWER_BYTES, 500);
			expect(part.files.length).toBeGreaterThan(0);
			// What is sent stays within one answer, the envelope's bytes included.
			expect(500 + part.files.reduce((total, each) => total + sized(each), 0)).toBe(part.bytes);
			expect(part.bytes).toBeLessThanOrEqual(CODE_ANSWER_BYTES);
			seen += part.files.length;
			at = part.next;
			pages++;
		}
		expect(seen).toBe(3000);
		expect(pages).toBeGreaterThan(1);
	});

	it("counts a patch as escaped, not as its raw text", () => {
		// 60 raw bytes that take 120 once their quotes are escaped.
		const quoted = '"'.repeat(60);
		const max = sized(sent("q", "")) + 90;
		expect(new TextEncoder().encode(quoted).length).toBeLessThan(90);
		expect(packPatches([file("q", quoted)], 0, max).files).toEqual([
			{ path: "q", status: "modified", patch: null, reason: "too_large" },
		]);
		expect(packPatches([file("q", '"'.repeat(40))], 0, max).files[0]?.patch).not.toBeNull();
	});

	it("leaves room for the answer around the list", () => {
		const entry = sized(sent("a", "x"));
		expect(packPatches([file("a", "x"), file("b", "x")], 0, entry * 2, 0).next).toBeNull();
		expect(packPatches([file("a", "x"), file("b", "x")], 0, entry * 2, 1).next).toBe(1);
	});
});
