import * as v from "valibot";
import { expect, it } from "vitest";
import { devinDispatcherSchemas } from "../src/devin-dispatcher";
import recordings from "./devin-dispatcher-schemas.cases.json";
import { DISPATCHER_INPUTS, type DispatcherInput } from "./devin-dispatcher-schemas.corpus";

// The dispatcher reads only whether a value passed and what was kept, never why one failed.
it("keeps and refuses what the Devin dispatcher reads as zod did", () => {
	const answers = (Object.entries(DISPATCHER_INPUTS) as [DispatcherInput, unknown[]][]).flatMap(
		([name, values]) =>
			values.map((value) => {
				const result = v.safeParse(devinDispatcherSchemas[name], value);
				return { kept: result.success ? result.output : false };
			}),
	);
	const plain = JSON.parse(JSON.stringify(answers)) as unknown[];
	expect(plain.length).toBe(recordings.length);
	const differing = plain.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
});
