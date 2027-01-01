/** The day in the name of a downloaded file is the day of the person who downloads it. */
import { dayOf } from "./dates";

/** The MCP calls export, named in the browser. */
export function toolCallsFileName(now = Date.now()): string {
	return `mcp-calls-${dayOf(now)}.csv`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The day for a file the server names. The browser sends its own, which no time zone puts more
 * than a day from UTC's; anything else, and a form posted without one, gets UTC's day.
 */
export function downloadDay(sent: unknown, now: number): string {
	const near = [-DAY_MS, 0, DAY_MS].map((by) => new Date(now + by).toISOString().slice(0, 10));
	return typeof sent === "string" && near.includes(sent)
		? sent
		: new Date(now).toISOString().slice(0, 10);
}
