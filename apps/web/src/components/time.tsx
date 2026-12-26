import { useHydrated } from "@tanstack/react-router";
import { formatDateTime, formatInZone, formatRelative } from "#/lib/dates";

/**
 * The server does not know the reader's time zone, so its page says the time in UTC, and the
 * browser's first render says the same. A first render with other words makes React throw the
 * server's page away. Right after it, the reader's own time stands there.
 */
function useReadersTime(at: number): string {
	return useHydrated() ? formatDateTime(at) : formatInZone(at, "UTC");
}

/** "Oct 27, 2026, 5:31 PM", as the reader's clock says it. */
export function DateTime({ at }: { at: number }) {
	return <time dateTime={new Date(at).toISOString()}>{useReadersTime(at)}</time>;
}

/** "3 days ago", with the time itself as a tooltip. */
export function RelativeTime({ at }: { at: number }) {
	const title = useReadersTime(at);
	return (
		// "just now" can have become "1 minute ago" on the way here. React may keep the server's words.
		<time dateTime={new Date(at).toISOString()} title={title} suppressHydrationWarning>
			{formatRelative(at)}
		</time>
	);
}
