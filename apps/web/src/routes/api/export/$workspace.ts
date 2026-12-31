import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/export/$workspace")({
	server: {
		handlers: {
			POST: async ({ request, params }) =>
				(await import("#/server/workspace-export")).downloadExport(request, params.workspace),
		},
	},
});
