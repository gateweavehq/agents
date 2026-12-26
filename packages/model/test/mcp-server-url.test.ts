import * as v from "valibot";
import { expect, it } from "vitest";
import { mcpServerUrl, readMcpServerUrl } from "../src/inputs";
import { zodIssue } from "../src/schema";
import cases from "./mcp-server-url.cases.json" with { type: "json" };
import { MCP_URLS } from "./mcp-server-url.corpus";

// mcp-server-url.cases.json holds zod's answers before the move (AGT-391): every problem, in
// zod's words and order, or the address it kept. Setups and stored servers show the first.
it("reads an MCP server's address as zod did", () => {
	const answers = MCP_URLS.map((value) => {
		const result = v.safeParse(mcpServerUrl, value);
		return result.success ? { output: result.output } : { issues: result.issues.map(zodIssue) };
	});
	expect(answers).toEqual(cases);
});

it("gives a reader the address kept or the first problem", () => {
	const read = MCP_URLS.map(readMcpServerUrl);
	expect(read).toEqual(
		cases.map((answer) =>
			"output" in answer ? { url: answer.output } : { problem: answer.issues[0]?.message },
		),
	);
});
