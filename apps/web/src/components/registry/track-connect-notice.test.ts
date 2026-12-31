import { describe, expect, it } from "vitest";
import { trackConnectedMessage } from "./track-connect-notice";

// The notice after connecting Track is put together from fixed words and from what this server
// holds about the agent, not from the page's address.

const TRACK = "https://track.example.com/mcp";

describe("the notice after connecting Track", () => {
	it("shows no name from the page's address", () => {
		const search = {
			trackConnected: "triage" as const,
			workspaceName: "Words from the address",
			agentName: "More words from the address",
			workspaceSlug: "acme",
		};
		expect(trackConnectedMessage(search, TRACK, "Triage")).toEqual({
			text: "Connected to Track on track.example.com. New issues in Track will be triaged.",
			link: "https://track.example.com/acme",
		});
		expect(
			trackConnectedMessage({ ...search, trackConnected: "work" }, TRACK, "Builder").text,
		).toBe("Connected to Track on track.example.com. Assign an issue to Builder in Track.");
	});

	it("links only to a workspace address Track could have", () => {
		for (const workspaceSlug of ["Read this first", "..", "a/b", ""]) {
			expect(
				trackConnectedMessage({ trackConnected: "work", workspaceSlug }, TRACK, "Builder").link,
			).toBeNull();
		}
	});

	it("says it without a link when the agent names no Track", () => {
		expect(
			trackConnectedMessage({ trackConnected: "work", workspaceSlug: "acme" }, null, undefined),
		).toEqual({ text: "Connected to Track. Assign an issue to it in Track.", link: null });
	});
});
