import * as v from "valibot";
import { expect, it } from "vitest";
import { trackAdmissionSchemas } from "../src/track-admission-read";
import recordings from "./track-admission-schemas.cases.json";
import { ADMISSION_INPUTS, type AdmissionInput } from "./track-admission-schemas.corpus";

// The admission read uses only whether a value passed and what was kept, never why one failed.
it("keeps and refuses what the Track admission read sees as zod did", () => {
	const answers = (Object.entries(ADMISSION_INPUTS) as [AdmissionInput, unknown[]][]).flatMap(
		([name, values]) =>
			values.map((value) => {
				const result = v.safeParse(trackAdmissionSchemas[name], value);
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
