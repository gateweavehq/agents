/** The last day a memory is recalled, as the Memory page's form reads and writes it. */

import { dayOf, formatInZone } from "./dates";

export { dayOf };

/** The end of that day, so a memory lasts through the day someone chose. */
function endOf(day: string): number | null {
	const time = new Date(`${day}T23:59:59`).getTime();
	return day === "" || Number.isNaN(time) ? null : time;
}

/**
 * When a memory stops being recalled, from the form's day. A day nobody changed keeps the time
 * the memory had: reading it again as the end of that day would bring a memory that expired
 * earlier today back until midnight, on an edit of its text alone.
 */
export function expiryOf(day: string, was: number | null): number | null {
	return day === dayOf(was) ? was : endOf(day);
}

/**
 * What the form says beside that day: whose day a new one is, and when the memory stops being
 * recalled, in the browser's time zone. A kept end can be another hour than the end of a day
 * there, as when someone in another zone chose it. Only the browser knows the zone, so this
 * belongs in what the server does not render.
 */
export function expiryNote(day: string, was: number | null): string {
	const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
	const whose = `A day you choose lasts until 11:59 PM in your time zone, ${timeZone}.`;
	const end = expiryOf(day, was);
	if (end === null) return whose;
	return `${whose} Recalled until ${formatInZone(end, timeZone, { year: true })}.`;
}
