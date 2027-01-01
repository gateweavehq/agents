import { describe, expect, it } from "vitest";
import { checkPullUrl, draftOfSettings, settingsOfDraft } from "./check-continuation";

const draft = (maxTurns: string, enabled = true) => ({
	enabled,
	rows: [{ key: "a", name: "test", appId: "15368" }],
	maxTurns,
});

describe("the draft of turns after a failed check", () => {
	it("starts off, with three turns and no check", () => {
		expect(draftOfSettings(null)).toEqual({ enabled: false, rows: [], maxTurns: "3" });
	});

	it("takes 1 to 5 turns, and neither 0 nor 6", () => {
		for (const turns of ["1", "5"])
			expect(settingsOfDraft(draft(turns))).toMatchObject({
				settings: { maxTurnsPerPr: Number(turns) },
			});
		for (const turns of ["0", "6", "", "2.5"])
			expect(settingsOfDraft(draft(turns))).toEqual({ problem: "Turns per pull request: 1 to 5." });
	});

	it("needs a check to be allowed, and drops an empty row", () => {
		const empty = { enabled: true, rows: [{ key: "a", name: " ", appId: "" }], maxTurns: "3" };
		expect(settingsOfDraft(empty)).toEqual({ problem: "Name at least one check." });
		expect(settingsOfDraft({ ...empty, enabled: false })).toMatchObject({
			settings: { checks: [] },
		});
		expect(settingsOfDraft({ ...draft("3"), rows: [{ key: "a", name: "t", appId: "x" }] })).toEqual(
			{ problem: "An app ID is a whole number above 0." },
		);
	});

	it("keeps a check's name as text, whatever it holds", () => {
		const name = '<img src=x onerror="alert(1)"> [link](javascript:alert(1))';
		expect(
			settingsOfDraft({ ...draft("3"), rows: [{ key: "a", name, appId: "1" }] }),
		).toMatchObject({ settings: { checks: [{ appId: 1, name }] } });
	});

	it("links only to a pull request of a well-formed repository", () => {
		expect(checkPullUrl("acme/site.js", 4)).toBe("https://github.com/acme/site.js/pull/4");
		for (const bad of ["acme", "acme/..", "a/b/c", "acme/site?x=1", "javascript:alert(1)/x"])
			expect(checkPullUrl(bad, 4)).toBeNull();
		expect(checkPullUrl("acme/site", 0)).toBeNull();
	});
});
