import { zodIssue } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { anthropicEvent, googleChunk, meteredRequest, openAIEvent } from "../src/meter";
import recordings from "./meter-schemas.cases.json";
import { SCHEMA_CASES, type SchemaName } from "./meter-schemas.corpus";

const SCHEMAS: Record<SchemaName, v.GenericSchema> = {
	meteredRequest,
	anthropicEvent,
	openAIEvent,
	googleChunk,
};

describe("the meter's schemas", () => {
	it("read each recorded value as zod did, word for word", () => {
		const answers = (Object.entries(SCHEMA_CASES) as [SchemaName, unknown[]][]).flatMap(
			([name, values]) =>
				values.map((value) => {
					const result = v.safeParse(SCHEMAS[name], value);
					return result.success
						? { output: result.output }
						: { issues: result.issues.map(zodIssue) };
				}),
		);
		// -0, NaN and undefined read as JSON reads them, as the recordings were written.
		const plain = JSON.parse(JSON.stringify(answers)) as unknown[];
		expect(plain.length).toBe(recordings.length);
		const differing = plain.flatMap((answer, index) =>
			JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
		);
		expect(differing).toEqual([]);
		expect(plain).toEqual(recordings);
	});
});
