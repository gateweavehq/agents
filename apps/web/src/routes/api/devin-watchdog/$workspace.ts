import { createFileRoute } from "@tanstack/react-router";
import { devinWatchdogReadback } from "#/server/devin-watchdog";

// The staging-only operator readback for the pinned two-lane Devin watchdog.
export const Route = createFileRoute("/api/devin-watchdog/$workspace")({
	server: {
		handlers: {
			GET: ({ request, params }) => devinWatchdogReadback(request, params.workspace),
		},
	},
});
