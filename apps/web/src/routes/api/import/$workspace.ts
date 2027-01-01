import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/import/$workspace")({
	server: {
		handlers: {
			/** A dry run, which writes nothing; with `?confirm=` from it, the import. */
			POST: async ({ request, params }) =>
				(await import("#/server/workspace-import")).checkImport(request, params.workspace),
		},
	},
});
