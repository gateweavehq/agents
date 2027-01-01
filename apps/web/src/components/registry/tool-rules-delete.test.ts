import { expect, it } from "vitest";
import { deleteWords } from "./tool-rules";

// Deleting a rule cannot be taken back, so the question says what ends.
it("says what a deleted rule ends, and when the last allow rule lifts the allow list", () => {
	const refuse = { id: "r", effect: "refuse" as const };
	const allowA = { id: "a", effect: "allow" as const };
	const allowB = { id: "b", effect: "allow" as const };
	expect(deleteWords(refuse, [refuse, allowA])).toContain("will run again");
	expect(deleteWords(allowA, [refuse, allowA])).toContain(
		"last allow rule, so the allow list ends",
	);
	expect(deleteWords(allowA, [allowA, allowB])).toContain(
		"other allow rules still keep the allow list",
	);
});
