import * as v from "valibot";
import { expect, it } from "vitest";
import {
	trackAgentKey,
	trackConnectVerifier,
	trackExchangeAnswer,
	trackPendingInput,
	trackSourceAnswer,
	trackSourceLocator,
	trackSourceOrigin,
	trackSourceSave,
	trackSourceUndo,
	trackTriagePlan,
	trackWorkPlan,
} from "../src";
import { zodIssue } from "../src/schema";
import cases from "./track.cases.json" with { type: "json" };
import { TRACK_ORIGIN, type TrackSchema, trackCases } from "./track.corpus";

const SCHEMAS: Record<TrackSchema, v.GenericSchema> = {
	trackSourceOrigin,
	trackAgentKey,
	trackConnectVerifier,
	trackSourceUndo,
	trackPendingInput,
	trackTriagePlan,
	trackWorkPlan,
	trackExchangeAnswer,
	trackSourceAnswer: trackSourceAnswer(TRACK_ORIGIN),
	trackSourceSave,
	trackSourceLocator,
};

// track.cases.json holds zod's answers before the move (AGT-391): every problem in zod's words and
// order, which the registry throws and a page may show, or the value it kept.
it("reads the Track setups, the reporting source and Track's answers as zod did", () => {
	const answers = trackCases().map(({ schema, value }) => {
		const result = v.safeParse(SCHEMAS[schema], value);
		return result.success
			? { schema, output: JSON.parse(JSON.stringify(result.output) ?? "null") }
			: { schema, issues: result.issues.map(zodIssue) };
	});
	const differ = answers.flatMap((answer, n) =>
		JSON.stringify(answer) === JSON.stringify(cases[n]) ? [] : [n],
	);
	expect(answers).toHaveLength(cases.length);
	expect(differ).toEqual([]);
});
