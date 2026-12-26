import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { configReaders } from "./config";
import recorded from "./config-readers.cases.json" with { type: "json" };
import { CONFIG_READS } from "./config-readers.corpus";

describe("what the auth hooks read", () => {
	it("is what zod read, keys and all", () => {
		const got = CONFIG_READS.map(({ reader, value }) => {
			const parsed = v.safeParse(configReaders[reader as keyof typeof configReaders], value);
			return { reader, kept: parsed.success ? JSON.parse(JSON.stringify(parsed.output)) : false };
		});
		expect(got).toEqual(recorded);
		expect(
			got.map((c) => (c.kept && typeof c.kept === "object" ? Object.keys(c.kept) : c.kept)),
		).toEqual(
			recorded.map((c) => (c.kept && typeof c.kept === "object" ? Object.keys(c.kept) : c.kept)),
		);
	});
});
