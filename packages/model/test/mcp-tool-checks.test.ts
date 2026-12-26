import * as v from "valibot";
import { expect, it } from "vitest";
import { mcpCheckResult, mcpToolDefinition, mcpToolObservation } from "../src/inputs";
import { zodIssue } from "../src/schema";
import cases from "./mcp-tools.cases.json" with { type: "json" };
import { mcpToolsCases } from "./mcp-tools.corpus";
import { brief } from "./scans.corpus";

const SCHEMAS = {
	definition: mcpToolDefinition,
	observation: mcpToolObservation,
	check: mcpCheckResult,
};

// mcp-tools.cases.json holds zod's answers before the move (AGT-391): every problem, in zod's words
// and order, or the value it kept.
it("reads MCP tool definitions, observations and check results as zod did", () => {
	const answers = mcpToolsCases().map(({ schema, value }) => {
		const result = v.safeParse(SCHEMAS[schema] as v.GenericSchema, value);
		return brief(
			result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) },
		);
	});
	const differing = answers.flatMap((answer, index) =>
		JSON.stringify(answer) === JSON.stringify(cases[index]) ? [] : [index],
	);
	expect(differing).toEqual([]);
	expect(answers).toEqual(cases);
});
