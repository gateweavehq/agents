import * as v from "valibot";
import { expect, it } from "vitest";
import { refreshResponseSchema } from "../src/mcp-oauth";
import recordings from "./mcp-refresh.cases.json";
import { REFRESH_ANSWERS } from "./mcp-refresh.corpus";

// A refresh reads only whether the answer was taken, never what was kept or why one was not.
it("takes and refuses a token refresh's answers as zod did", () => {
	const answers = REFRESH_ANSWERS.map((value) => v.safeParse(refreshResponseSchema, value).success);
	expect(answers.length).toBe(recordings.length);
	const differing = answers.flatMap((taken, index) => (taken === recordings[index] ? [] : [index]));
	expect(differing).toEqual([]);
});
