import { wikiStartInput } from "@gateweave/agents-model";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import cases from "./id-schema.cases.json" with { type: "json" };

// The server functions that take only a workspace slug or another plain id moved from zod to
// Valibot (AGT-391). id-schema.cases.json holds what zod 4.6.7 accepted, and gave back, for each
// shape on texts at and past each limit and on values that are not text, recorded before the
// move. zod counted text in code points, so the cases put emoji (one character, two UTF-16 units)
// and lone surrogates below, at and past each limit. Each schema below is the one in workspace.ts,
// derived-key-notice.ts, github.ts, members.ts or wiki.ts, and must accept and refuse the same.

const slug = v.pipe(v.string(), v.minCodePoints(1));
const wikiId = v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64));

const schemas: Record<string, v.GenericSchema> = {
	slug,
	member: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(128)),
	installation: v.object({
		slug,
		installationId: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(32)),
	}),
	wiki: v.object({
		slug,
		repositoryId: wikiId,
		page: v.optional(v.pipe(v.string(), v.maxCodePoints(64))),
	}),
	wikiStart: v.object({ slug, repositoryId: wikiId, choice: wikiStartInput }),
};

describe("a plain id reads as it did with zod", () => {
	it.each(cases.map((c, index) => [index, c.schema, c] as const))(
		"case %i (%s)",
		(_index, name, { input, ok, output }) => {
			const schema = schemas[name];
			if (!schema) throw new Error(`No schema named ${name}`);
			const result = v.safeParse(schema, input);
			expect(result.success).toBe(ok);
			if (ok) expect(result.output).toEqual(output);
		},
	);
});
