import type { ToolCall } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";
import { toolCallsCsv } from "./mcp-call-ledger";

function call(overrides: Partial<ToolCall> = {}): ToolCall {
	return {
		id: "span-1",
		runId: "run-1",
		agentId: "agent-1",
		agentName: "Reviewer",
		server: "tracker",
		tool: "search_issues",
		step: 0,
		status: "ok",
		startedAt: 1000,
		endedAt: 1010,
		inputBytes: 20,
		outputBytes: 30,
		...overrides,
	};
}

describe("toolCallsCsv", () => {
	it("exports metadata rows without making user-controlled names spreadsheet formulas", () => {
		const csv = toolCallsCsv([
			call({ agentName: "=cmd|' /C calc'!A0", server: 'docs, "internal"', tool: "@lookup" }),
		]);
		const [header, row] = csv.trimEnd().split("\n");
		expect(header).toContain("agent,server,tool");
		expect(row).toContain("'=cmd");
		expect(row).toContain('"docs, ""internal"""');
		expect(row).toContain("'@lookup");
		expect(row).not.toContain("argumen");
	});

	it("quotes carriage returns so they cannot become spreadsheet rows", () => {
		const csv = toolCallsCsv([call({ tool: "lookup\rdocument" })]);
		expect(csv).toContain('"lookup\rdocument"');
	});
});
