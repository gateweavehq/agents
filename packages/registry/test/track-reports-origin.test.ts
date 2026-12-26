import { expect, it } from "vitest";
import { keptTrackOrigin } from "../src/track-reports";

it("reports only to an https Track origin kept as it was sent", () => {
	expect(keptTrackOrigin("https://track.gateweave.com")).toBe(true);
	expect(keptTrackOrigin("https://track.gateweave.com:8443")).toBe(true);
	// Refused, and handed back unchanged: a refusal is not a match.
	expect(keptTrackOrigin("https://someone@track.gateweave.com")).toBe(false);
	expect(keptTrackOrigin("https://track.gateweave.com.")).toBe(false);
	// Kept, but not as it was sent.
	expect(keptTrackOrigin("https://track.gateweave.com/acme")).toBe(false);
	expect(keptTrackOrigin("https://Track.Gateweave.com")).toBe(false);
	expect(keptTrackOrigin("http://localhost:4710")).toBe(false);
	expect(keptTrackOrigin(undefined)).toBe(false);
});
