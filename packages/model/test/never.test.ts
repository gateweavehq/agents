import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { never, object, string, zodParse } from "../src/schema";
import recorded from "./never.cases.json" with { type: "json" };
import { NEVER_VALUES } from "./never.corpus";

const SCHEMAS: Record<string, v.GenericSchema> = {
	bare: never(),
	optional: v.optional(never()),
	key: object({ a: string(), nonce: v.optional(never()) }),
};
const thrown = (run: () => unknown) => {
	try {
		return { kept: JSON.parse(JSON.stringify(run()) ?? '"(undefined)"') };
	} catch (error) {
		return { thrown: { name: (error as Error).name, message: (error as Error).message } };
	}
};

describe("never", () => {
	it("refuses what zod refused, in zod's words, and lets an optional one be left out", () => {
		const got = Object.entries(SCHEMAS).flatMap(([name, schema]) =>
			NEVER_VALUES.map((value) => ({
				name,
				...thrown(() => zodParse(schema, name === "key" ? { a: "x", nonce: value } : value)),
			})),
		);
		expect(got).toEqual(recorded);
	});
});
