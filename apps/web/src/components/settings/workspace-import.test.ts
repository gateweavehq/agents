import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type ImportAnswer, ImportResult } from "./workspace-import";

const none = () => ({
	instructions: [],
	environmentSets: [],
	mcpServers: [],
	agents: [],
	teams: [],
	setups: [],
});

const shown = (answer: Partial<ImportAnswer>, plan: Partial<ImportAnswer["plan"]> = {}) =>
	renderToStaticMarkup(
		createElement(ImportResult, {
			answer: {
				later: {},
				applied: false,
				...answer,
				plan: { state: "new", create: none(), exists: none(), cannot: [], leftOff: [], ...plan },
			} as ImportAnswer,
		}),
	);

describe("what the import page says", () => {
	it("names what would come in, what cannot and what to set up again", () => {
		const said = shown(
			{ later: { audit_event: 3 } },
			{
				create: { ...none(), mcpServers: ["Docs"] },
				cannot: [{ type: "library", name: "Review skill", why: "Not imported yet" }],
				leftOff: [{ type: "mcpServers", name: "Docs", settings: ["the header X-Key"] }],
			},
		);
		expect(said).toContain("What would come in");
		expect(said).toContain("MCP servers (1)");
		expect(said).toContain("Other library items: Review skill. Not imported yet.");
		expect(said).toContain("MCP servers: Docs: the header X-Key");
		expect(said).toContain("audit event: 3");
	});

	it("says it was done, was done before, or that there is nothing to do", () => {
		expect(shown({ applied: true }, { create: { ...none(), agents: ["A"] } })).toContain(
			">Imported<",
		);
		expect(shown({}, { state: "already" })).toContain("already imported here");
		expect(shown({}, { state: "already" })).toContain("an earlier export");
		expect(shown({})).toContain("Nothing in this file can be imported");
	});
});
