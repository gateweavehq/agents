import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadDay, toolCallsFileName } from "./download-names";

describe.each([
	// Half past an hour that is already another day, or still the day before, in UTC.
	["America/Los_Angeles", Date.UTC(2027, 0, 1, 3, 30), "2026-12-31"],
	["Pacific/Auckland", Date.UTC(2026, 11, 31, 20, 30), "2027-01-01"],
])("a download in %s", (zone, now, day) => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("is named after the downloader's day", () => {
		vi.stubEnv("TZ", zone);
		expect(toolCallsFileName(now)).toBe(`mcp-calls-${day}.csv`);
		expect(downloadDay(day, now)).toBe(day);
	});

	it("falls back to UTC's day for anything that is not a day near it", () => {
		const utc = new Date(now).toISOString().slice(0, 10);
		for (const sent of [null, undefined, "", "2020-01-01", '2027-01-01"', "../x", 5]) {
			expect(downloadDay(sent, now)).toBe(utc);
		}
	});
});
