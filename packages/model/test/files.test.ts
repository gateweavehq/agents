import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
	agentDefinitionInput,
	agentModelId,
	FILES_WITH_SANDBOX,
	filesOffered,
	MAX_SANDBOX_STEPS,
	MAX_STEPS,
	modelIdInput,
} from "../src";

const agent = (fields: object = {}) => ({
	name: "Builder",
	description: null,
	provider: "anthropic",
	model: "claude-sonnet-5-5",
	instructions: null,
	...fields,
});

describe("an agent's files setting", () => {
	it("is off unless it is sent, and each later setting comes last, after what an agent had before it", () => {
		const parsed = v.parse(agentDefinitionInput, agent());
		expect(parsed.files).toBe(false);
		expect(parsed.outsideTasks).toBe(false);
		expect(Object.keys(parsed).slice(-3)).toEqual(["outsideTasks", "allowedTargets", "anyTarget"]);
		expect(v.parse(agentDefinitionInput, agent({ files: true })).files).toBe(true);
		expect(v.safeParse(agentDefinitionInput, agent({ files: "yes" })).success).toBe(false);
		expect(v.safeParse(agentDefinitionInput, agent({ outsideTasks: "yes" })).success).toBe(false);
	});

	it("validates and normalises an agent's target settings", () => {
		expect(v.parse(agentDefinitionInput, agent())).toMatchObject({
			allowedTargets: [],
			anyTarget: false,
		});
		expect(
			v.parse(
				agentDefinitionInput,
				agent({ allowedTargets: ["Evil@Exämple.NET.", "@EXAMPLE.NET.", "Reports.EXAMPLE.NET."] }),
			).allowedTargets,
		).toEqual(["evil@xn--exmple-cua.net", "@example.net", "reports.example.net"]);
		for (const entry of ["https://example.net/x", "*.example.net", "@", "a@b@c"]) {
			expect(v.safeParse(agentDefinitionInput, agent({ allowedTargets: [entry] })).success).toBe(
				false,
			);
		}
		expect(
			v.safeParse(agentDefinitionInput, agent({ allowedTargets: Array(101).fill("example.net") }))
				.success,
		).toBe(false);
		expect(v.safeParse(agentDefinitionInput, agent({ anyTarget: "true" })).success).toBe(false);
	});

	it("is never had with a sandbox", () => {
		const both = v.safeParse(agentDefinitionInput, agent({ files: true, sandbox: true }));
		expect(both.success).toBe(false);
		expect(both.issues?.map((issue) => [issue.message, v.getDotPath(issue)])).toEqual([
			[FILES_WITH_SANDBOX, "files"],
		]);
		expect(FILES_WITH_SANDBOX).toBe(
			"An agent works on files without a sandbox or has a sandbox, not both",
		);
		// Either alone is the registry's to judge, with the repository it knows.
		expect(v.safeParse(agentDefinitionInput, agent({ files: true })).success).toBe(true);
		expect(v.safeParse(agentDefinitionInput, agent({ sandbox: true })).success).toBe(true);
		expect(v.safeParse(agentDefinitionInput, agent({ files: false, sandbox: true })).success).toBe(
			true,
		);
	});

	it("is not judged against a sandbox after a problem that stopped zod", () => {
		// What zod answered at f63aa0e: a target the transform refused, or a list over its maximum,
		// stopped it before the object's rule; a failed length check did not.
		const paths = (fields: object) =>
			v
				.safeParse(agentDefinitionInput, agent({ files: true, sandbox: true, ...fields }))
				.issues?.map((issue) => v.getDotPath(issue));
		expect(paths({ allowedTargets: ["bad target"] })).toEqual(["allowedTargets.0"]);
		expect(paths({ allowedTargets: Array(101).fill("example.net") })).toEqual(["allowedTargets"]);
		expect(paths({ name: "x".repeat(101) })).toEqual(["name", "files"]);
	});

	it("checks a model id the same way for the zod forms that still compose it", () => {
		for (const model of ["claude-sonnet-5-5", " @cf/meta/llama-4 ", "", "a b", "x".repeat(201)]) {
			const own = v.safeParse(agentModelId, model);
			const zod = modelIdInput.safeParse(model);
			expect(zod.success, model).toBe(own.success);
			expect(zod.data, model).toEqual(own.success ? own.output : undefined);
			expect(
				zod.error?.issues.map((issue) => issue.message),
				model,
			).toEqual(own.issues?.map((issue) => issue.message));
		}
	});
});

describe("a deployment's files setting", () => {
	it("is on only as 1, so a mistyped value never turns it on", () => {
		expect(filesOffered({})).toBe(false);
		for (const value of ["", "0", "true", "yes", "on", "11", "1.0", "1,1", 0, true, null]) {
			expect(filesOffered({ FILES_ONLY_RUNS: value })).toBe(false);
		}
		// Only text is read: a number or a list that reads as `1` once made text is off.
		for (const value of [1, ["1"], [1], { toString: () => "1" }, new String("1")]) {
			expect(filesOffered({ FILES_ONLY_RUNS: value })).toBe(false);
		}
		// Space around it is trimmed, as around the other settings.
		for (const value of ["1", " 1", "1 ", "1\n", "\t1 "]) {
			expect(filesOffered({ FILES_ONLY_RUNS: value })).toBe(true);
		}
	});
});

describe("a turn's steps", () => {
	it("are ten, and forty where the work goes in many small steps", () => {
		expect(MAX_STEPS).toBe(10);
		expect(MAX_SANDBOX_STEPS).toBe(40);
	});
});
