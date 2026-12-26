import * as v from "valibot";
import { expect, it } from "vitest";
import { openCodeServerSchemas } from "../src/opencode-server";
import recordings from "./opencode-server-events.cases.json";
import { OPENCODE_SERVER_INPUTS, type OpenCodeServerInput } from "./opencode-server-events.corpus";

/** Each object with the order of its keys, which JSON alone would not show for one left undefined. */
const deep = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(deep)
		: typeof value === "object" && value !== null
			? {
					keys: Object.keys(value),
					...Object.fromEntries(Object.entries(value).map(([key, each]) => [key, deep(each)])),
				}
			: value;

// The runner reads only whether an answer or event passed and what was kept, never why one failed.
it("keeps and refuses OpenCode server's answers and events as zod did", () => {
	const answers = (
		Object.entries(OPENCODE_SERVER_INPUTS) as [OpenCodeServerInput, unknown[]][]
	).flatMap(([name, values]) =>
		values.map((value) => {
			const result = v.safeParse(openCodeServerSchemas[name], value);
			return { kept: result.success ? deep(result.output) : false };
		}),
	);
	const plain = JSON.parse(JSON.stringify(answers)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
