import { safeParse } from "valibot";
import { expect, it } from "vitest";
import { digest } from "../../../../../packages/model/test/continuation-schema.corpus";
import { codeTokenPayload } from "./code-token";
import cases from "./code-token.cases.json" with { type: "json" };
import { codeTokenPayloads } from "./code-token.corpus";

// code-token.cases.json holds what the zod schema answered before the move (AGT-391): whether it
// took each payload, and a digest of what it gave back. A refused token reads as null, so the
// problems themselves reach nobody.
it("takes and gives back the payloads zod took", () => {
	const payloads = codeTokenPayloads();
	expect(payloads).toHaveLength(cases.length);
	const wrong = [];
	for (const [index, value] of payloads.entries()) {
		const read = safeParse(codeTokenPayload, value);
		const got = read.success ? { ok: digest(read.output) } : { refused: true };
		if (JSON.stringify(got) !== JSON.stringify(cases[index]))
			wrong.push({ index, got, zod: cases[index] });
	}
	expect(wrong).toEqual([]);
});
