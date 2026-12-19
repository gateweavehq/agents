import { describe, expect, it } from "vitest";
import { AGENTS_READ_CODE, agentMark, readersIntro, readerWarning } from "./code-readers";

describe("the Readable over MCP copy", () => {
	it("promises reads to members alone while agents cannot read code", () => {
		// Reads over MCP resolve only `member:<id>` subjects today.
		expect(AGENTS_READ_CODE).toBe(false);
		const intro = readersIntro(AGENTS_READ_CODE);
		expect(intro).toContain("by the members named below, and nobody else");
		expect(intro).not.toMatch(/members and agents|members or agents/i);
		expect(intro).toContain("Agents can be named too, but read nothing until");
		expect(agentMark(AGENTS_READ_CODE)).toBe("agent, not reading yet");
		expect(readerWarning("agent", true)).toContain(
			"Agents read only once agent access over MCP is offered.",
		);
	});

	it("names agents as readers only once they can read", () => {
		const intro = readersIntro(true);
		expect(intro).toContain("by the members and agents named below, and nobody else");
		expect(intro).not.toContain("read nothing until");
		expect(agentMark(true)).toBe("agent");
	});
});
