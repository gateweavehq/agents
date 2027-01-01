import { describe, expect, it } from "vitest";
import { branchName } from "../src/apply";
import { writtenFileName } from "../src/library";

// Names made from Turkish, Vietnamese, German and Nordic letters keep them.
describe("names made from people's words", () => {
	it("a branch keeps the letters of its setup's name", () => {
		expect(branchName("Işık Yazılım", "0123456789abcdef")).toBe("gateweave/isik-yazilim-01234567");
		expect(branchName("Straße Đặng", "0123456789abcdef")).toBe("gateweave/strasse-dang-01234567");
		expect(branchName("東京", "0123456789abcdef")).toBe("gateweave/setup-01234567");
	});

	it("a prompt's file keeps the letters of its name", () => {
		expect(writtenFileName("prompt", "Işık özet")).toBe("isik-ozet.md");
		expect(writtenFileName("prompt", "Søren Þór")).toBe("soren-thor.md");
		expect(writtenFileName("prompt", "release-notes")).toBe("release-notes.md");
	});
});
