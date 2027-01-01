import { useHydrated } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { formatDateTime, formatInZone, formatRelative, formatShortDate } from "#/lib/dates";

// Every time a page shows goes through these. The server does not know the reader's time zone, so
// its page says the time in UTC, and the browser's first render says the same. A first render with
// other words makes React throw the server's page away. Right after it, the reader's own time stands
// there. `time.test.ts` keeps the formats out of the other components.

/** A time for a `title`, as the reader's clock says it: "Oct 27, 2026, 5:31 PM". */
export function useReadersTime(at: number): string {
	return useHydrated() ? formatDateTime(at) : formatInZone(at, "UTC");
}

/** "Oct 27, 2026, 5:31 PM", as the reader's clock says it. */
export function DateTime({ at }: { at: number }) {
	return <time dateTime={new Date(at).toISOString()}>{useReadersTime(at)}</time>;
}

/** "Oct 27", with the time itself as a tooltip. */
export function ShortDate({ at }: { at: number }) {
	const hydrated = useHydrated();
	return (
		<time dateTime={new Date(at).toISOString()} title={useReadersTime(at)}>
			{hydrated ? formatShortDate(at) : formatShortDate(at, "UTC", null)}
		</time>
	);
}

/** "3 days ago", with the time itself as a tooltip, and `before` in front of it. */
export function RelativeTime({
	at,
	before,
	className,
}: {
	at: number;
	before?: ReactNode;
	className?: string;
}) {
	const hydrated = useHydrated();
	const title = useReadersTime(at);
	return (
		// "just now" can have become "1 minute ago" on the way here. React then keeps the server's words,
		// so a new element takes its place after the first render.
		<time
			key={String(hydrated)}
			dateTime={new Date(at).toISOString()}
			title={title}
			className={className}
			suppressHydrationWarning
		>
			{before}
			{formatRelative(at)}
		</time>
	);
}
