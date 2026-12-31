import { memoryEvidence } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";

import { shownEvidence } from "./memory-evidence";

const agent = { kind: "agent" as const, id: "a", name: "Triage" };
const shown = (evidence: string | undefined) => {
	const { sourceLabel, sourceUrl } = memoryEvidence(evidence);
	return shownEvidence({ author: agent, source: { label: sourceLabel, url: sourceUrl } });
};

describe("the evidence the Memory page shows", () => {
	it("links an http or https address and shows other words as they are", () => {
		const url = "https://example.test/commit/abc123";
		expect(shown(url)).toEqual({ text: url, link: url });
		expect(shown("http://example.test/page")).toEqual({
			text: "http://example.test/page",
			link: "http://example.test/page",
		});
		expect(shown("commit abc123")).toEqual({ text: "commit abc123", link: null });
	});

	it("never links a script, data or half an address", () => {
		for (const evidence of ["javascript:alert(1)", "data:text/html,x", "see https://a.test"]) {
			expect(shown(evidence)?.link).toBeNull();
		}
		expect(shown(`http://example.test/${"a".repeat(300)}`)?.link).toBeNull();
	});

	it("has nothing to show for a note without evidence", () => {
		expect(shown(undefined)).toBeNull();
		expect(shown("  \n ")).toBeNull();
	});

	it("keeps naming a person's link by its host", () => {
		const person = { kind: "person" as const, id: "u", name: null };
		expect(
			shownEvidence({ author: person, source: { label: null, url: "https://example.test/x" } }),
		).toEqual({ text: "example.test", link: "https://example.test/x" });
	});
});
