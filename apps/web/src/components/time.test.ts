import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

/**
 * A component that writes a time or a number in the reader's zone or language itself makes the
 * browser's first render differ from the server's, and React then throws the server's page away.
 * Times go through `time.tsx`; numbers name their language.
 */
const SOURCE = join(import.meta.dirname, "..");
const LEFT_TO_THE_READER =
	/\bformat(Relative|DateTime|ShortDate)\(|\.toLocale(Date|Time)?String\(\s*(undefined\b|\))|\.(Number|DateTime)Format\(undefined\b/;

it("keeps the reader's zone and language out of the other components", () => {
	const found = readdirSync(SOURCE, { recursive: true, encoding: "utf8" })
		.filter((path) => path.endsWith(".tsx") && !path.endsWith(".test.tsx"))
		.filter((path) => LEFT_TO_THE_READER.test(readFileSync(join(SOURCE, path), "utf8")))
		.map((path) => relative("", path).replaceAll("\\", "/"));
	expect(found).toEqual(["components/time.tsx"]);
});
