import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { array, maxLength, minLength, pipe, strictObject, string, zodIssue } from "../src/schema";
import lengthRecord from "./text-length.cases.json" with { type: "json" };

/** The messages a schema gives, read through Standard Schema as better-call and TanStack do. */
async function standardMessages(schema: v.GenericSchema, input: unknown) {
	const result = await schema["~standard"].validate(input);
	return (result.issues ?? []).map((issue) => issue.message);
}

const directMessages = (schema: v.GenericSchema, input: unknown) =>
	(v.safeParse(schema, input).issues ?? []).map((issue) => issue.message);

describe("the zod-shaped schemas, through Standard Schema", () => {
	// Valibot builds `~standard` with a closure over the schema it made; a wrapped copy needs its own.
	it("runs the same checks as a direct parse", async () => {
		const body = strictObject({ name: string() });
		const list = pipe(array(string()), maxLength(1));
		const cases: [v.GenericSchema, unknown][] = [
			[body, {}],
			[body, []],
			[body, { name: "a", extra: 1 }],
			[list, ["a", 1]],
		];
		for (const [schema, input] of cases) {
			expect(await standardMessages(schema, input)).toEqual(directMessages(schema, input));
		}
		expect(await standardMessages(body, {})).toEqual([
			"Invalid input: expected string, received undefined",
		]);
		expect(await standardMessages(body, [])).toEqual([
			"Invalid input: expected object, received array",
		]);
	});
});

describe("a strict object", () => {
	it("names an inherited name as an unknown key", () => {
		const body = strictObject({ name: string() });
		expect(directMessages(body, { name: "a", toString: 1, constructor: 2 })).toEqual([
			'Unrecognized keys: "toString", "constructor"',
		]);
		expect(v.safeParse(body, JSON.parse('{"name":"a","__proto__":1}')).success).toBe(false);
	});
});

type LengthCase = { check: string; n: number; text: string; zod: string };

/** zod 4.6.7's answer for each check on each text, recorded by text-length.cases.json's maker. */
const lengthCases = lengthRecord as LengthCase[];
const lengthSchemas: Record<string, (n: number) => v.GenericSchema> = {
	min: (n) => pipe(string(), minLength(n)),
	max: (n) => pipe(string(), maxLength(n)),
	trimmed: (n) => pipe(string(), v.trim(), minLength(n), maxLength(n)),
	codePoints: (n) => v.pipe(v.string(), v.minCodePoints(n), v.maxCodePoints(n)),
	list: (n) => pipe(array(string()), minLength(n), maxLength(n)),
};
const answer = (schema: v.GenericSchema, input: unknown) => {
	const result = v.safeParse(schema, input);
	return result.success ? "ok" : result.issues.map((issue) => issue.message).join(" / ");
};

describe("a text's length is counted in code points, as zod counted it", () => {
	it("covers each check", () => {
		expect(new Set(lengthCases.map((c) => c.check))).toEqual(new Set(Object.keys(lengthSchemas)));
	});

	it.each(lengthCases.map((c, index) => [index, c.check, c.n, c] as const))(
		"case %i: %s(%i)",
		(_index, check, n, { text, zod }) => {
			const schema = lengthSchemas[check]?.(n);
			if (!schema) throw new Error(`No check named ${check}`);
			// A list case stores its items joined by "|", and codePoints records only pass or fail.
			const input = check === "list" ? text.split("|").filter(Boolean) : text;
			const ours = answer(schema, input);
			expect(check === "codePoints" ? (ours === "ok" ? "ok" : "refused") : ours).toBe(zod);
		},
	);
});

describe("an unknown key is reported under its own name, as zod reported it", () => {
	const ours = strictObject({ name: string() });
	const zod = z.strictObject({ name: z.string() });

	it.each([
		[["extra"]],
		[['a"b']],
		[["a | b"]],
		[['a" | "b']],
		[["a\\b"]],
		[["C:\\new"]],
		[["line\nbreak"]],
		[[""]],
		[["constructor"]],
		[["one", 'two"', "three | four", ""]],
	])("%j", (keys) => {
		const input = { name: "a", ...Object.fromEntries(keys.map((key) => [key, 1])) };
		const issues = v.safeParse(ours, input).issues?.map(zodIssue);
		expect(JSON.stringify(issues)).toBe(JSON.stringify(zod.safeParse(input).error?.issues));
	});
});
