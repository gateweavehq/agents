import { array, zodIssue } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { providerRepository } from "../src/provider-id";
import { admissionPull, permissionAnswer, reviewPage } from "../src/review-admission";
import {
	changedFilesSchema,
	commitSchema,
	compareSchema,
	convertSchema,
	objectId,
	observedPull,
	openPullRow,
	pullRepositories,
	pullReviewSchema,
	pullSchema,
	refSchema,
	shaSchema,
} from "../src/writes";
import recordings from "./answers.cases.json";
import { ANSWERS, type AnswerName } from "./answers.corpus";

const SCHEMAS: Record<AnswerName, v.GenericSchema> = {
	objectId,
	shaSchema,
	refSchema,
	commitSchema,
	compareSchema,
	pullSchema,
	pullRepositories,
	pullReviews: array(pullReviewSchema),
	openPullRow,
	observedPull,
	changedFilesSchema,
	convertSchema,
	admissionPull,
	reviewPage,
	permissionAnswer,
	providerRepository,
};

describe("GitHub's answers", () => {
	it("are read as zod read them, word for word", () => {
		const answers = (Object.entries(ANSWERS) as [AnswerName, unknown[]][]).flatMap(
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
