import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SELECT_CLASS } from "#/lib/select-class";

// What every field and button in the app's source keeps to. Each is read where it is written, so a
// new one that forgets it is named here.

const src = join(import.meta.dirname, "..");
const files = readdirSync(src, { recursive: true, encoding: "utf8" })
	.filter((file) => file.endsWith(".tsx"))
	.map((file) => ({ file, text: readFileSync(join(src, file), "utf8") }));

/** The opening tags of `names` in a file's text, whole, and what follows each. */
function tags(text: string, names: string) {
	return [...text.matchAll(new RegExp(`<(?:${names})(?=[\\s/>])`, "g"))].map(({ index }) => {
		let depth = 0;
		let quote = "";
		let at = index;
		for (; at < text.length; at++) {
			const c = text[at] ?? "";
			if (quote) {
				if (c === quote) quote = "";
			} else if (c === '"' || c === "`") quote = c;
			else if (c === "{") depth++;
			else if (c === "}") depth--;
			else if (c === ">" && depth === 0) break;
		}
		return { tag: text.slice(index, at + 1), after: text.slice(at + 1) };
	});
}

it("reads whole tags", () => {
	const text = '<Input onChange={() => set("a > b")} id="x" />after';
	expect(tags(text, "Input")).toEqual([{ tag: text.slice(0, -5), after: "after" }]);
});

it("no field has text under 16px on a phone, which an iPhone zooms the page into", () => {
	const fields = files.flatMap(({ file, text }) =>
		tags(text, "select|textarea|input|Input|Textarea|CommandInput")
			.filter(({ tag }) => !/type="(file|radio|checkbox|hidden)"/.test(tag))
			.map(({ tag }) => ({ file, tag })),
	);
	expect(fields.length).toBeGreaterThan(50);
	const small = fields.filter(
		({ tag }) =>
			/[\s"`']text-(xs|sm|\[)/.test(tag) ||
			(/^<(select|textarea)/.test(tag) && !/SELECT_CLASS|text-base/.test(tag)),
	);
	expect(small).toEqual([]);
	// What these take their size from.
	for (const shared of [
		SELECT_CLASS,
		readFileSync(join(src, "components/ui/input.tsx"), "utf8"),
		readFileSync(join(src, "components/ui/textarea.tsx"), "utf8"),
		readFileSync(join(src, "components/ui/command.tsx"), "utf8"),
	])
		expect(shared).toMatch(/[\s"]text-base[\s"]/);
});

it("a button that only says what it does to a row says to which one", () => {
	const bare = files.flatMap(({ file, text }) =>
		tags(text, "Button|LiveButton")
			.filter(({ tag, after }) => {
				const words = /^\s*(Delete|Remove|Disconnect|Revoke)\s*<\//.test(after);
				return words && !tag.includes("aria-label=");
			})
			.map(({ tag }) => ({ file, tag })),
	);
	expect(bare).toEqual([]);
});
