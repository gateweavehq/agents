import { MEMORY_KINDS, MEMORY_LIMITS, MEMORY_SCOPES, MEMORY_STATES } from "@gateweave/agents-model";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { optionalOrDropped } from "./search-schema";
import cases from "./search-schema.cases.json" with { type: "json" };

// The pages' search params moved from zod to Valibot (AGT-391). search-schema.cases.json holds
// what zod 4.6.7 gave for each page's schema on 29 kinds of value, recorded before the move; each
// schema below is the route's, and must give the same. A long run of "q" is stored as its length.
// The memory cases include emoji and lone surrogates at and past the query's limit: zod counted
// text in code points, so an emoji is one character, though it is two UTF-16 units.

const text = optionalOrDropped(v.string());

const schemas: Record<string, v.GenericSchema> = {
	text: v.object({ part: text }),
	login: v.looseObject({
		redirect: text,
		email: text,
		mode: optionalOrDropped(v.picklist(["sign-in", "sign-up"])),
		error: text,
	}),
	consent: v.looseObject({
		client_id: v.optional(v.fallback(v.string(), ""), ""),
		redirect_uri: text,
	}),
	workspace: v.looseObject({}),
	members: v.object({ invite: optionalOrDropped(v.boolean()) }),
	github: v.object({
		github: optionalOrDropped(
			v.picklist(["connected", "denied", "taken", "requested", "failed", "forbidden"]),
		),
	}),
	mcp: v.object({
		oauth: optionalOrDropped(v.picklist(["connected", "denied", "failed", "forbidden", "expired"])),
	}),
	memory: v.object({
		q: optionalOrDropped(v.pipe(v.string(), v.maxCodePoints(MEMORY_LIMITS.query))),
		kind: optionalOrDropped(v.picklist(MEMORY_KINDS)),
		scope: optionalOrDropped(v.picklist(MEMORY_SCOPES)),
		state: optionalOrDropped(v.picklist(MEMORY_STATES)),
	}),
	asset: v.object({
		version: optionalOrDropped(v.pipe(v.number(), v.safeInteger(), v.minValue(1))),
	}),
};

/** Undoes the recording's two stand-ins: a run of "q" by its length, and a number JSON lacks. */
function revive(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(revive);
	if (value && typeof value === "object") {
		const record = value as Record<string, unknown>;
		if (typeof record.repeat === "string" && typeof record.times === "number") {
			return record.repeat.repeat(record.times);
		}
		if (typeof record.number === "string" && Object.keys(record).length === 1) {
			return Number(record.number);
		}
		return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, revive(item)]));
	}
	return value;
}

describe("a page's search params read as they did with zod", () => {
	it("covers every page's schema", () => {
		expect(new Set(cases.map((c) => c.schema))).toEqual(new Set(Object.keys(schemas)));
	});

	it.each(cases.map((c, index) => [index, c.schema, c] as const))(
		"case %i (%s)",
		(_index, name, { input, output }) => {
			const schema = schemas[name];
			if (!schema) throw new Error(`No schema named ${name}`);
			expect(v.parse(schema, revive(input))).toEqual(revive(output));
		},
	);
});
