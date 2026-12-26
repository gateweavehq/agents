import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { trackMcpUrl, trackTriageInput } from "../src";

const KEY = `gwt_${"a".repeat(43)}`;
const input = (trackUrl: string, agentKey = KEY) =>
	v.safeParse(trackTriageInput, {
		trackUrl,
		agentKey,
		provider: "anthropic",
		model: "claude-haiku-5-5",
	});
const kept = (trackUrl: string) => {
	const parsed = input(trackUrl);
	return parsed.success ? parsed.output : undefined;
};

describe("Track triage input", () => {
	it("keeps only where Track is, whatever was pasted after it", () => {
		for (const pasted of [
			"https://track.gateweave.com",
			"https://track.gateweave.com/",
			"https://Track.Gateweave.com/acme/issues?view=board#top",
			"https://someone@track.gateweave.com/acme",
		]) {
			expect(kept(pasted)?.trackUrl).toBe("https://track.gateweave.com");
		}
		expect(kept("http://localhost:4710/acme")?.trackUrl).toBe("http://localhost:4710");
		expect(trackMcpUrl("https://track.gateweave.com")).toBe("https://track.gateweave.com/mcp");
	});

	it("names the agent Triage unless told otherwise", () => {
		expect(kept("https://track.gateweave.com")?.name).toBe("Triage");
	});

	it("refuses Track over plain HTTP, and keys that are not a whole Track key", () => {
		expect(input("http://track.example.com").success).toBe(false);
		for (const key of [`gwt_${"a".repeat(42)}`, `sk-${"a".repeat(43)}`, `gwt_${"a".repeat(42)}!`]) {
			expect(input("https://track.gateweave.com", key).issues?.[0]?.message).toBe(
				"Paste the whole key, starting with gwt_, as Track shows it",
			);
		}
	});
});
