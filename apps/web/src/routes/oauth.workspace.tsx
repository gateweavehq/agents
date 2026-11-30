import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { LegalLinks } from "#/components/legal-links";
import { Button } from "#/components/ui/button";
import { authClient, inAuthorizationFlow } from "#/lib/auth-client";
import { getLegalLinks } from "#/lib/session";
import { useDocumentTitle } from "#/lib/title";

const workspaceSearch = z.looseObject({});

export const Route = createFileRoute("/oauth/workspace")({
	validateSearch: workspaceSearch,
	loader: () => getLegalLinks(),
	component: WorkspacePage,
});

function WorkspacePage() {
	const legal = Route.useLoaderData();
	const searchStr = useLocation({ select: (location) => location.searchStr });
	const workspaces = authClient.useListOrganizations();
	const [pending, setPending] = useState(false);
	useDocumentTitle("Choose a workspace");

	if (!inAuthorizationFlow(searchStr)) {
		return (
			<main className="flex min-h-svh items-center justify-center p-6">
				<div className="w-full max-w-sm space-y-6">
					<h1 className="text-xl font-semibold tracking-tight">This request is no longer valid</h1>
					<p className="text-sm text-muted-foreground">
						Start again from the app that wants to connect to Gateweave Agents.
					</p>
					<Button asChild variant="outline" className="w-full">
						<Link to="/">Go to Gateweave Agents</Link>
					</Button>
					<LegalLinks links={legal} />
				</div>
			</main>
		);
	}

	async function choose(workspaceId: string) {
		setPending(true);
		const active = await fetch("/api/auth/organization/set-active", {
			method: "POST",
			credentials: "same-origin",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ organizationId: workspaceId }),
		});
		if (!active.ok) {
			setPending(false);
			toast.error("Something went wrong", { description: "The workspace could not be chosen." });
			return;
		}
		const { error } = await authClient.$fetch("/oauth2/continue", {
			method: "POST",
			body: { postLogin: true },
		});
		if (error) {
			setPending(false);
			toast.error("Something went wrong", { description: error.message });
		}
	}

	return (
		<main className="flex min-h-svh items-center justify-center p-6">
			<div className="w-full max-w-sm space-y-6">
				<h1 className="text-xl font-semibold tracking-tight">Choose a workspace</h1>
				<p className="text-sm text-muted-foreground">
					The outside app may read only the workspace you choose. It cannot create, change or delete
					anything.
				</p>
				<div className="space-y-2">
					{workspaces.isPending ? (
						<p className="text-sm text-muted-foreground">Reading your workspaces…</p>
					) : workspaces.data?.length ? (
						workspaces.data.map((workspace) => (
							<Button
								key={workspace.id}
								className="w-full justify-start"
								variant="outline"
								disabled={pending}
								onClick={() => choose(workspace.id)}
							>
								{workspace.name}
							</Button>
						))
					) : (
						<p className="text-sm text-muted-foreground">You do not belong to a workspace yet.</p>
					)}
				</div>
				<LegalLinks links={legal} />
			</div>
		</main>
	);
}
