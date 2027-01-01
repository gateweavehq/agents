import { afterEach, describe, expect, it, vi } from "vitest";
import { dayOf, expiryNote, expiryOf } from "./memory-expiry";

it("keeps a memory's end as it was unless someone chooses another day", () => {
	// It expired at noon. Saving the form without touching the day leaves it expired.
	const noon = new Date(2026, 10, 15, 12, 0, 0).getTime();
	expect(dayOf(noon)).toBe("2026-11-15");
	expect(expiryOf("2026-11-15", noon)).toBe(noon);
	// Another day lasts through that day, and none means it is recalled until deleted.
	expect(expiryOf("2026-11-16", noon)).toBe(new Date(2026, 10, 16, 23, 59, 59).getTime());
	expect(expiryOf("", noon)).toBeNull();
	expect(expiryOf("", null)).toBeNull();
	expect(expiryOf("2026-11-15", null)).toBe(new Date(2026, 10, 15, 23, 59, 59).getTime());
});

describe.each([
	[
		"America/Los_Angeles",
		"Tue, Jun 15, 2027, 11:59 PM America/Los_Angeles",
		"Pacific/Auckland",
		"Wed, Jun 16, 2027, 6:59 PM Pacific/Auckland",
	],
	[
		"Pacific/Auckland",
		"Tue, Jun 15, 2027, 11:59 PM Pacific/Auckland",
		"America/Los_Angeles",
		"Tue, Jun 15, 2027, 4:59 AM America/Los_Angeles",
	],
])("a memory's end chosen in %s", (zone, end, elsewhere, theirs) => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("says whose day it is and when it ends", () => {
		vi.stubEnv("TZ", zone);
		const whose = `A day you choose lasts until 11:59 PM in your time zone, ${zone}.`;
		expect(expiryNote("", null)).toBe(whose);
		expect(expiryNote("2027-06-15", null)).toBe(`${whose} Recalled until ${end}.`);
	});

	it("stays where it is when someone elsewhere opens and saves it", () => {
		vi.stubEnv("TZ", zone);
		const chosen = expiryOf("2027-06-15", null);
		vi.stubEnv("TZ", elsewhere);
		expect(expiryOf(dayOf(chosen), chosen)).toBe(chosen);
		// The note shows the kept time as their clock reads it, not the end of their own day.
		expect(expiryNote(dayOf(chosen), chosen)).toContain(`Recalled until ${theirs}.`);
	});
});
