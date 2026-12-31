import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/import/$workspace")({
	server: {
		handlers: {
			/** The check alone: it writes nothing. */
			POST: async ({ request, params }) =>
				(await import("#/server/workspace-import")).checkImport(request, params.workspace),
		},
	},
});
