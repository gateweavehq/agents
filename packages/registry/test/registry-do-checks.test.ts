import { zodIssue } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { sha256 } from "../../model/test/sha256";
import * as checks from "../src/registry-do-checks";
import recordings from "./registry-do-checks.cases.json";
import { OBJECTS, type ObjectName, recorded } from "./registry-do-checks.corpus";

const SCHEMAS: Record<ObjectName, v.GenericSchema> = {
	evidenceRetention: checks.evidenceRetention,
	pullRequestLifecycle: checks.pullRequestLifecycle,
	pullRequestObservation: checks.pullRequestObservation,
	pullRequestReconciliation: checks.pullRequestReconciliation,
	triggerHeaders: checks.triggerHeaders,
	triggerDelivery: checks.triggerDelivery,
	outsideTask: checks.outsideTask,
};

describe("the registry Durable Object's objects", () => {
	it("read each recorded value as zod did, word for word", () => {
		const answers = (Object.entries(OBJECTS) as [ObjectName, unknown[]][]).flatMap(
			([name, values]) =>
				values.map((value) => {
					const result = v.safeParse(SCHEMAS[name], value);
					return result.success
						? { output: recorded(result.output, sha256) }
						: { issues: result.issues.map(zodIssue) };
				}),
		);
		const plain = JSON.parse(JSON.stringify(answers)) as unknown[];
		expect(plain.length).toBe(recordings.length);
		const differing = plain.flatMap((answer, index) =>
			JSON.stringify(answer) === JSON.stringify(recordings[index]) ? [] : [index],
		);
		expect(differing).toEqual([]);
		expect(plain).toEqual(recordings);
	});
});
