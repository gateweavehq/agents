/**
 * What owners and admins send to the library: where "Add to library" puts a repository asset, an
 * asset written in the app, and new text for a library asset's files. What zod's libraryTarget,
 * writtenAssetInput and libraryEditInput made of each (their problems, or the value kept, with
 * long texts as `shrink` writes them) was recorded on the parent of the commit that added this file
 * (AGT-391) in library.cases.json, in this order. The web forms reuse these.
 */
import { WRITTEN_ASSET_KINDS } from "../src/inputs";

const EMOJI = "\u{1F600}";
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const text = (n: number, char = "a") => char.repeat(n);
/** Text either side of a limit, counted in characters and in code points. */
const around = (limit: number): unknown[] => [
	text(limit),
	text(limit + 1),
	text(limit, EMOJI),
	text(limit + 1, EMOJI),
];
/** The most a written asset or a file holds, `MAX_WRITTEN_LENGTH`. */
const MOST = 256 * 1024;

export const LIBRARY_NAMES: readonly unknown[] = [
	"Review guide",
	"  Review guide  ",
	"",
	"   ",
	...around(200),
	` ${text(200)} `,
	...OTHER,
];
export const LIBRARY_ASSET_IDS: readonly unknown[] = [
	"a-1",
	"  a-1  ",
	"",
	...around(64),
	...OTHER,
];
export const WRITTEN_KINDS: readonly unknown[] = [
	...WRITTEN_ASSET_KINDS,
	"",
	"Prompt",
	"rule",
	...OTHER,
];
export const WRITTEN_TEXTS: readonly unknown[] = ["Be brief.", "", "  ", "  padded  ", ...OTHER];
const LONG_TEXTS: readonly unknown[] = [text(MOST), text(MOST + 1), text(MOST / 2, EMOJI)];
export const FILE_PATHS: readonly unknown[] = [
	"README.md",
	"docs/guide.md",
	"",
	"/etc/passwd",
	"a/../b",
	"./a",
	"a//b",
	"a/",
	"a\\b",
	"a\0b",
	"..",
	" spaced name.md ",
	"ü/ß.md",
	text(1024),
	text(1025),
	`/${text(1024)}`,
	...OTHER,
];
export const FILE_CONTENTS: readonly unknown[] = ["Hi", "", "  ", ...OTHER];

/**
 * The value with every text over 4,096 characters written as its length, its code points and its
 * start, so the recorded answers stay small.
 */
export function shrink(value: unknown): unknown {
	if (typeof value === "string" && value.length > 4096) {
		return { textOf: value.length, codePoints: Array.from(value).length, start: value.slice(0, 8) };
	}
	if (Array.isArray(value)) return value.map(shrink);
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shrink(item)]));
	}
	return value;
}

const file = (path: unknown, content: unknown = "Hi") => ({ path, content });
/** `n` files, f1.md to fn.md. */
const files = (n: number) => Array.from({ length: n }, (_, i) => file(`f${i + 1}.md`));

/** Targets "Add to library" might send, good and bad. */
export function targets(): unknown[] {
	const out: unknown[] = [];
	for (const name of LIBRARY_NAMES) out.push({ name });
	for (const libraryAssetId of LIBRARY_ASSET_IDS) out.push({ libraryAssetId });
	out.push({ name: "Review guide", libraryAssetId: "a-1" });
	out.push({ name: "", libraryAssetId: "a-1" });
	out.push({ name: "Review guide", libraryAssetId: "" });
	out.push({ name: "", libraryAssetId: "" });
	out.push({ name: 5, libraryAssetId: 5 });
	out.push({ name: text(201), libraryAssetId: text(65) });
	out.push({ name: "Review guide", extra: "kept out" });
	out.push({ libraryAssetId: "a-1", extra: "kept out" });
	out.push(...OTHER);
	return out;
}

/** Edits of a library asset's files, good and bad. */
export function edits(): unknown[] {
	const edit = () => ({ libraryAssetId: "a-1", files: [file("README.md")] });
	const out: unknown[] = [edit()];
	for (const libraryAssetId of LIBRARY_ASSET_IDS) out.push({ ...edit(), libraryAssetId });
	for (const path of FILE_PATHS) out.push({ ...edit(), files: [file(path)] });
	for (const content of [...FILE_CONTENTS, ...LONG_TEXTS]) {
		out.push({ ...edit(), files: [file("README.md", content)] });
	}
	out.push({ ...edit(), files: [] });
	out.push({ ...edit(), files: files(500) });
	out.push({ ...edit(), files: files(501) });
	out.push({ ...edit(), files: [...files(501), file("f1.md")] });
	out.push({ ...edit(), files: [file("a.md"), file("a.md")] });
	out.push({ ...edit(), files: [file("a.md"), file("b.md"), file("a.md", "other")] });
	// A failed check inside a file, with a file listed twice.
	out.push({ ...edit(), files: [file(text(1025)), file(text(1025))] });
	out.push({ ...edit(), files: [file("a.md", text(MOST + 1)), file("a.md")] });
	out.push({ ...edit(), files: [file("../a"), file("../a")] });
	// A wrong type inside a file, with a file listed twice.
	out.push({ ...edit(), files: [file("a.md"), file("a.md"), file(5)] });
	out.push({ ...edit(), files: [file("a.md"), file("a.md"), null] });
	out.push({ ...edit(), files: [file("a.md"), { path: "b.md" }] });
	out.push({ ...edit(), files: [{ ...file("a.md"), mode: "kept out" }] });
	out.push({ ...edit(), files: "README.md" });
	out.push({ libraryAssetId: "", files: [] });
	out.push({ files: edit().files });
	out.push({ libraryAssetId: "a-1" });
	out.push({ ...edit(), extra: "kept out" });
	out.push(...OTHER);
	return out;
}

export type LibraryCase = { schema: "target" | "written" | "edit"; value: unknown };

/** Each pool item in an otherwise good value, each key left out, a key not named, then the whole value replaced. */
export function libraryCases(): LibraryCase[] {
	const out: LibraryCase[] = [];
	for (const target of targets()) out.push({ schema: "target", value: target });
	const written = () => ({ kind: "prompt", name: "Review guide", text: "Be brief." });
	out.push({ schema: "written", value: written() });
	for (const kind of WRITTEN_KINDS) out.push({ schema: "written", value: { ...written(), kind } });
	for (const name of LIBRARY_NAMES) out.push({ schema: "written", value: { ...written(), name } });
	for (const text of [...WRITTEN_TEXTS, ...LONG_TEXTS]) {
		out.push({ schema: "written", value: { ...written(), text } });
	}
	for (const key of ["kind", "name", "text"]) {
		const value: Record<string, unknown> = written();
		delete value[key];
		out.push({ schema: "written", value });
	}
	out.push({ schema: "written", value: { ...written(), extra: "kept out" } });
	out.push({ schema: "written", value: { kind: "rule", name: "", text: "" } });
	for (const whole of OTHER) out.push({ schema: "written", value: whole });
	for (const edit of edits()) out.push({ schema: "edit", value: edit });
	return out;
}
