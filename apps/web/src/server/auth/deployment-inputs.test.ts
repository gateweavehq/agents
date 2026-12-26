import { zodSafeParse } from "@gateweave/agents-model/schema";
import { describe, expect, it, vi } from "vitest";
import recorded from "./deployment-inputs.cases.json" with { type: "json" };
import { DEPLOYMENT_INPUTS } from "./deployment-inputs.corpus";

vi.mock("cloudflare:workers", () => ({ env: {} }));
const { deploymentInputs } = await import("./deployment");

type Case = { input: string; kept?: unknown; issues?: unknown };

describe("the owner's deployment endpoints", () => {
	it("are recorded for every input", () => {
		expect((recorded as Case[]).map((c) => c.input)).toEqual(DEPLOYMENT_INPUTS.map((c) => c.input));
	});

	it("keep what zod kept and refuse with zod's problems, first message included", () => {
		const differ: string[] = [];
		for (const [n, { input, value }] of DEPLOYMENT_INPUTS.entries()) {
			const want = (recorded as Case[])[n] as Case;
			const schema = deploymentInputs[input as keyof typeof deploymentInputs];
			const parsed = zodSafeParse(schema, value);
			const got = parsed.success
				? { input, kept: JSON.parse(JSON.stringify(parsed.data) ?? "null") }
				: { input, issues: JSON.parse(JSON.stringify(parsed.error.issues)) };
			if (JSON.stringify(got) !== JSON.stringify(want)) {
				differ.push(
					`${n} ${input} ${JSON.stringify(value)?.slice(0, 80)}: ${JSON.stringify(got).slice(0, 300)}`,
				);
			}
		}
		expect(differ.slice(0, 15)).toEqual([]);
	});
});
