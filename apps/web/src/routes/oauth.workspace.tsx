import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import * as v from "valibot";
import { LegalLinks } from "#/components/legal-links";
import { Button } from "#/components/ui/button";
import { authClient, inAuthorizationFlow } from "#/lib/auth-client";
import { signedOAuthQuery } from "#/lib/oauth-query";
import { getLegalLinks } from "#/lib/session";
import { titleMeta, useDocumentTitle } from "#/lib/title";

const workspaceSearch = v.looseObject({});

function signedQuery(searchStr: string): string | null {
	// TanStack re-serializes repeated authorization parameters in the browser. The address bar
	// still carries the exact request Better Auth issued; keep only the parameters it signed.
	const exact = typeof window === "undefined" ? searchStr : window.location.search;
	return signedOAuthQuery(exact);
}

export const Route = createFileRoute("/oauth/workspace")({
	validateSearch: workspaceSearch,
	loader: () => getLegalLinks(),
	head: () => ({ meta: [titleMeta("Choose a workspace")] }),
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
		const query = signedQuery(searchStr);
		if (!query) {
			toast.error("Something went wrong", {
				description: "The authorization request is no longer valid.",
			});
			return;
		}
		setPending(true);
		const choice = await authClient.$fetch("/oauth2/choose-external-workspace", {
			method: "POST",
			body: {
				workspaceId,
				oauth_query: query,
			},
		});
		const oauthQuery = (choice.data as { oauthQuery?: string } | undefined)?.oauthQuery;
		if (choice.error || !oauthQuery) {
			setPending(false);
			toast.error("Something went wrong", {
				description: choice.error?.message ?? "The workspace could not be chosen.",
			});
			return;
		}
		// The choice is part of the signed authorization request now. Carry exactly that request
		// forward; changing the active workspace elsewhere cannot change what is approved.
		window.history.replaceState(null, "", `${window.location.pathname}?${oauthQuery}`);
		const { error } = await authClient.$fetch("/oauth2/continue", {
			method: "POST",
			body: { postLogin: true, oauth_query: oauthQuery },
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
