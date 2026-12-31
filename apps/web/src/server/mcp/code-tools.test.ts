import type { PullSnapshot } from "@gateweave/agents-github";
import { describe, expect, it } from "vitest";
import { answerBytes, CODE_ANSWER_BYTES } from "./code-audit";
import {
	linesOf,
	packDiffPage,
	packPatches,
	pullAnswer,
	textAnswer,
	treeAnswer,
	UNTRUSTED_SOURCE,
} from "./code-tools";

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

	// As sent: the entry's JSON escaped once more inside the answer's text item.
	const json = (value: unknown) =>
		new TextEncoder().encode(JSON.stringify(JSON.stringify(value))).length - 2;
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

	it("says why a file has no patch: none when it changes no lines, too large otherwise", () => {
		const renamed = { ...file("new-name.ts", undefined, 0), status: "renamed" };
		const part = packPatches(
			[
				file("logo.png", undefined, 0),
				renamed,
				file("big", undefined),
				file("huge", "x".repeat(1000)),
			],
			0,
			700,
		);
		expect(part.files).toEqual([
			{ path: "logo.png", status: "modified", patch: null, reason: "no_patch" },
			// A text file renamed with its content kept: GitHub gives no patch, and it is not binary.
			{ path: "new-name.ts", status: "renamed", patch: null, reason: "no_patch" },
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

	it("counts a patch as sent, escaped twice, not as its raw text", () => {
		// 30 raw bytes take 60 once escaped in the answer's JSON and 120 once that JSON is escaped
		// again inside the text item.
		const quoted = '"'.repeat(30);
		const max = sized(sent("q", "")) + 90;
		expect(JSON.stringify(quoted).length - 2).toBeLessThan(90);
		expect(packPatches([file("q", quoted)], 0, max).files).toEqual([
			{ path: "q", status: "modified", patch: null, reason: "too_large" },
		]);
		expect(packPatches([file("q", '"'.repeat(20))], 0, max).files[0]?.patch).not.toBeNull();
	});

	it("keeps the whole tool result within one answer, as the byte budget charges it", () => {
		// A patch of 30,000 quotes: about 60 KB in the answer's JSON, about 120 KB as sent.
		const around = (files: unknown[]) => ({ repository: "acme/app", files, next_cursor: null });
		const envelope = answerBytes(textAnswer(around([])));
		const files = [file("quotes", '"'.repeat(30_000)), file("small", "@@ +1 @@")];
		const part = packPatches(files, 0, CODE_ANSWER_BYTES, envelope);
		expect(part.files[0]).toMatchObject({ path: "quotes", patch: null, reason: "too_large" });
		const result = answerBytes(textAnswer(around(part.files)));
		expect(result).toBeLessThanOrEqual(CODE_ANSWER_BYTES);
		// Counted to the byte, but for one comma too many.
		expect(part.bytes).toBe(result + 1);
		// 20,000 quotes fit as sent, and are sent.
		const fits = packPatches([file("quotes", '"'.repeat(20_000))], 0, CODE_ANSWER_BYTES, envelope);
		expect(fits.files[0]?.patch).not.toBeNull();
		expect(answerBytes(textAnswer(around(fits.files)))).toBeLessThanOrEqual(CODE_ANSWER_BYTES);
	});

	it("sizes a last page without a cursor, so a last patch that fits is sent", () => {
		const entry = sized(sent("a", "x".repeat(100)));
		const envelope = { last: 50, more: 150 };
		const max = 50 + entry;
		// Fits beside no cursor, not beside the longest one: the only file, so it is sent.
		const only = packDiffPage([file("a", "x".repeat(100))], 0, envelope, max);
		expect(only).toMatchObject({ next: null, bytes: max });
		expect(only.files[0]?.patch).not.toBeNull();
		// With a file after it the page needs a cursor, which leaves the patch no room.
		const more = packDiffPage([file("a", "x".repeat(100)), file("b", "y")], 0, envelope, max);
		expect(more.files[0]).toMatchObject({ path: "a", reason: "too_large" });
		expect(more.bytes).toBeLessThanOrEqual(max);
	});

	it("leaves room for the answer around the list", () => {
		const entry = sized(sent("a", "x"));
		expect(packPatches([file("a", "x"), file("b", "x")], 0, entry * 2, 0).next).toBeNull();
		expect(packPatches([file("a", "x"), file("b", "x")], 0, entry * 2, 1).next).toBe(1);
	});
});

describe("a pull request's answer", () => {
	const pull = (body: string, files = 2): PullSnapshot => ({
		number: 5,
		state: "open",
		draft: false,
		merged: false,
		head: "a".repeat(40),
		base: "b".repeat(40),
		mergeBase: "c".repeat(40),
		fromFork: false,
		title: "A title",
		body,
		changedFiles: files,
		files: Array.from({ length: files }, (_, index) => ({
			path: `src/file-${index}.ts`,
			status: "modified",
			additions: 1,
			deletions: 0,
			patch: "@@ +1 @@",
		})),
		filesComplete: true,
	});
	const snapshot = "s".repeat(600);

	it("lists every file and the whole description when they fit", () => {
		const read = pullAnswer("acme/app", pull("Fixes it."), snapshot);
		expect(read).toMatchObject({
			body: { untrusted: true, text: "Fixes it." },
			files_listed: 2,
			files_complete: true,
			snapshot,
		});
		expect(read).not.toHaveProperty("body_truncated");
	});

	it("counts the title, description and snapshot as sent, and cuts a description too long", () => {
		// 50,000 quotes take over 96 KiB after the first escaping alone, and twice that as sent.
		const body = '"'.repeat(50_000);
		const read = pullAnswer("acme/app", pull(body), snapshot);
		expect(answerBytes(textAnswer(read))).toBeLessThanOrEqual(CODE_ANSWER_BYTES);
		expect(read).toMatchObject({ body_truncated: true, snapshot, files_complete: false });
		expect(read.body.text.length).toBeGreaterThan(0);
		expect(body.startsWith(read.body.text)).toBe(true);
		// A description that fits leaves the files what is left.
		const many = pullAnswer("acme/app", pull("x".repeat(60_000), 3000), snapshot);
		expect(answerBytes(textAnswer(many))).toBeLessThanOrEqual(CODE_ANSWER_BYTES);
		expect(many).toMatchObject({ files_complete: false, snapshot });
		expect(many.files_listed).toBeGreaterThan(0);
		expect(many).not.toHaveProperty("body_truncated");
	});

	it("never splits a character of the description", () => {
		const read = pullAnswer("acme/app", pull("😀".repeat(40_000)), snapshot);
		expect(read.body_truncated).toBe(true);
		expect(read.body.text).toBe("😀".repeat(read.body.text.length / 2));
		expect(answerBytes(textAnswer(read))).toBeLessThanOrEqual(CODE_ANSWER_BYTES);
	});
});

describe("a folder's answer", () => {
	it("says how many entries did not fit, and keeps GitHub's truncated apart", () => {
		const entries = Array.from({ length: 4000 }, (_, index) => ({
			name: `file-${index}.ts`,
			type: "file" as const,
			size: index,
		}));
		const folder = { repository: "acme/app", ref: "main", path: "", snapshot: "s".repeat(500) };
		const read = treeAnswer(folder, entries, false);
		expect(answerBytes(textAnswer(read))).toBeLessThanOrEqual(CODE_ANSWER_BYTES);
		expect(read.truncated).toBe(false);
		expect(read.entries.length).toBeGreaterThan(0);
		expect(read.entries.length + (read.omitted ?? 0)).toBe(entries.length);
		expect(treeAnswer(folder, entries.slice(0, 2), true)).toEqual({
			...folder,
			entries: entries.slice(0, 2),
			truncated: true,
		});
	});
});
