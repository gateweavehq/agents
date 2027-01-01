import { afterEach, describe, expect, it, vi } from "vitest";
import { formatDateTime, formatInZone, formatRelative, formatShortDate } from "./dates";

/**
 * The outputs are pinned to English whatever language the machine or browser prefers, so these
 * pass on any machine — and fail if the locale pin in `dates.ts` is dropped.
 */
describe("dates", () => {
	const now = Date.UTC(2026, 9, 27, 12, 0, 0);
	const minute = 60 * 1000;
	const hour = 60 * minute;
	const day = 24 * hour;

	it("writes relative times in English", () => {
		expect(formatRelative(now - 30 * 1000, now)).toBe("just now");
		expect(formatRelative(now - 59 * 1000, now)).toBe("just now");
		expect(formatRelative(now - minute, now)).toBe("1 minute ago");
		expect(formatRelative(now - 5 * minute, now)).toBe("5 minutes ago");
		expect(formatRelative(now - hour, now)).toBe("1 hour ago");
		expect(formatRelative(now - 2 * hour, now)).toBe("2 hours ago");
		expect(formatRelative(now - day, now)).toBe("yesterday");
		expect(formatRelative(now - 3 * day, now)).toBe("3 days ago");
		expect(formatRelative(now - 14 * day, now)).toBe("2 weeks ago");
		expect(formatRelative(now - 60 * day, now)).toBe("2 months ago");
		expect(formatRelative(now - 730 * day, now)).toBe("2 years ago");
		expect(formatRelative(now + 10 * minute, now)).toBe("in 10 minutes");
		expect(formatRelative(now + day, now)).toBe("tomorrow");
		expect(formatRelative(now + 14 * day, now)).toBe("in 2 weeks");
	});

	it("rounds half-hour ties toward the later time", () => {
		expect(formatRelative(now - 90 * minute, now)).toBe("1 hour ago");
		expect(formatRelative(now + 90 * minute, now)).toBe("in 2 hours");
	});

	it("writes short dates as an English month and a day, in any machine language", () => {
		// The day itself depends on the machine's time zone; the shape must not.
		expect(formatShortDate(Date.UTC(2026, 9, 27, 12, 0, 0), undefined, now)).toMatch(
			/^[A-Z][a-z]{2} \d{1,2}$/,
		);
	});

	it("writes long dates with English AM/PM markers, in any machine language", () => {
		const text = formatDateTime(Date.UTC(2026, 9, 27, 17, 31, 0));
		expect(text).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}/);
		expect(text).toMatch(/[AP]M$/);
	});

	it("writes a zoned time in English and names the zone", () => {
		const text = formatInZone(Date.UTC(2026, 9, 30, 6, 0, 0), "Europe/Istanbul");
		expect(text).toContain("Europe/Istanbul");
		expect(text).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M /);
	});
});

describe.each(["America/Los_Angeles", "Pacific/Auckland"])("the year of a date in %s", (zone) => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("is named when it is not this year there", () => {
		vi.stubEnv("TZ", zone);
		const now = new Date(2027, 0, 1, 0, 30).getTime();
		expect(formatShortDate(new Date(2027, 0, 1, 0, 10).getTime(), undefined, now)).toBe("Jan 1");
		// Half an hour before, which was last year there.
		expect(formatShortDate(new Date(2026, 11, 31, 23, 50).getTime(), undefined, now)).toBe(
			"Dec 31, 2026",
		);
		expect(formatShortDate(new Date(2028, 5, 15, 12).getTime(), undefined, now)).toBe(
			"Jun 15, 2028",
		);
	});

	it("is always named in the server's words, so no clock can make the browser's differ", () => {
		vi.stubEnv("TZ", zone);
		expect(formatShortDate(Date.UTC(2027, 0, 1, 0, 10), "UTC", null)).toBe("Jan 1, 2027");
	});
});
