import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * When a server function's validator refuses its input, TanStack Start sends the problems as the
 * error's message. A bare Valibot schema would send Valibot's problems, which carry the whole
 * input and are not in the words the pages had from zod; zodShapedValidator sends zod's. So every
 * validator in apps/web is either zod, while it lasts, or goes through zodShapedValidator.
 */

const SOURCE = join(import.meta.dirname, "..");
const VALIDATOR = ".validator(";
const ZOD = /^z\./;
const IDENTIFIER = /^([A-Za-z_$][\w$]*)/;

const SOURCE_FILE = /\.tsx?$/;
/** Tests, corpora and generated files, such as the router's routeTree.gen.ts. */
const NOT_SOURCE = /\.(test|corpus|gen)\.tsx?$/;

function sources(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return sources(path);
		return SOURCE_FILE.test(entry.name) && !NOT_SOURCE.test(entry.name) ? [path] : [];
	});
}

/**
 * The files' text. A file another process removes between the listing and the read, such as an
 * editor's or a generator's temporary file while the suite runs, is left out: it holds no
 * validator anyone wrote.
 */
function read(paths: string[]): [path: string, text: string][] {
	return paths.flatMap((path): [string, string][] => {
		try {
			return [[path, readFileSync(path, "utf8")]];
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
			throw error;
		}
	});
}

/** The text inside the brackets that open at `start`. */
function argument(text: string, start: number): string {
	let depth = 1;
	for (let at = start; at < text.length; at++) {
		const char = text[at];
		if (char === "(" || char === "{" || char === "[") depth++;
		else if (char === ")" || char === "}" || char === "]") depth--;
		if (depth === 0) return text.slice(start, at).trim();
	}
	return text.slice(start).trim();
}

/** Whether a validator's text is zod or goes through zodShapedValidator. */
function allowed(text: string, file: string, seen = new Set<string>()): boolean {
	if (text.startsWith("zodShapedValidator(") || ZOD.test(text)) return true;
	const name = IDENTIFIER.exec(text)?.[1];
	if (!name || seen.has(name)) return false;
	seen.add(name);
	const declared = new RegExp(`(?:^|\\n)(?:export )?const ${name}\\b[^=]*=\\s*`).exec(file);
	if (!declared) return false;
	return allowed(file.slice(declared.index + declared[0].length), file, seen);
}

function bareValidators(): string[] {
	const found: string[] = [];
	for (const [path, file] of read(sources(SOURCE))) {
		let at = file.indexOf(VALIDATOR);
		while (at !== -1) {
			const text = argument(file, at + VALIDATOR.length);
			if (!allowed(text, file)) {
				const line = file.slice(0, at).split("\n").length;
				found.push(`${relative(SOURCE, path)}:${line} ${text.split("\n")[0]}`);
			}
			at = file.indexOf(VALIDATOR, at + VALIDATOR.length);
		}
	}
	return found;
}

describe("server function validators", () => {
	it("finds the validators it checks", () => {
		const count = read(sources(SOURCE))
			.map(([, file]) => file.split(VALIDATOR).length - 1)
			.reduce((sum, n) => sum + n, 0);
		expect(count).toBeGreaterThan(50);
	});

	it("passes no bare Valibot schema to a server function", () => {
		expect(bareValidators()).toEqual([]);
	});

	it("leaves out a file that is gone by the time it is read", () => {
		const gone = join(SOURCE, "lib", "removed-while-listing.ts");
		expect(read([gone])).toEqual([]);
		expect(() => read([SOURCE])).toThrow();
	});

	it("refuses a bare schema, a builder object and a name that stands for one", () => {
		const file = [
			"const slug = pipe(string(), minLength(1));",
			"const ok = z.object({ slug: z.string() });",
			"const wrapped = zodShapedValidator(object({ slug }));",
		].join("\n");
		expect(allowed("v.pipe(v.string())", file)).toBe(false);
		expect(allowed("object({ slug })", file)).toBe(false);
		expect(allowed("slug", file)).toBe(false);
		expect(allowed("missing", file)).toBe(false);
		expect(allowed("ok", file)).toBe(true);
		expect(allowed("ok.extend({ subject })", file)).toBe(true);
		expect(allowed("wrapped", file)).toBe(true);
		expect(allowed("zodShapedValidator(slug)", file)).toBe(true);
		expect(allowed("z.string().min(1)", file)).toBe(true);
	});
});
