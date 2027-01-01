import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import * as v from "valibot";
import { LegalLinks } from "#/components/legal-links";
import { Button } from "#/components/ui/button";
import { authClient, inAuthorizationFlow } from "#/lib/auth-client";
import { destination, getConsentRequest } from "#/lib/oauth";
import { codeAccessText, scopeAccessText } from "#/lib/oauth-consent";
import {
	type ConsentSummaryState,
	consentSummaryFor,
	externalConsentReady,
} from "#/lib/oauth-consent-state";
import { signedOAuthQuery } from "#/lib/oauth-query";
import { optionalOrDropped } from "#/lib/search-schema";
import { getLegalLinks } from "#/lib/session";
import { titleMeta, useDocumentTitle } from "#/lib/title";

// Better Auth sends people here with the signed authorization request in the query. Loose, so
// every signed OAuth parameter stays available; unsigned analytics parameters are filtered later.
const consentSearch = v.looseObject({
	// Missing or not a string, it is empty.
	client_id: v.optional(v.fallback(v.string(), ""), ""),
	redirect_uri: optionalOrDropped(v.string()),
});

function signedQuery(searchStr: string): string | null {
	// TanStack re-serializes repeated authorization parameters in the browser. The address bar
	// still carries the exact request Better Auth issued; keep only the parameters it signed.
	const exact = typeof window === "undefined" ? searchStr : window.location.search;
	return signedOAuthQuery(exact);
}

export const Route = createFileRoute("/oauth/consent")({
	validateSearch: consentSearch,
	loaderDeps: ({ search }) => ({
		clientId: search.client_id,
		signature: typeof search.sig === "string" ? search.sig : null,
	}),
	loader: async ({ deps, location }) => {
		const [request, legal] = await Promise.all([
			deps.clientId
				? getConsentRequest({
						data: {
							clientId: deps.clientId,
							oauthQuery: signedQuery(location.searchStr),
						},
					}).catch(() => null)
				: null,
			getLegalLinks(),
		]);
		return { request, legal };
	},
	head: () => ({ meta: [titleMeta("Authorize app")] }),
	component: ConsentPage,
});

function ConsentPage() {
	const { request: initialRequest } = Route.useLoaderData();
	const search = Route.useSearch();
	const searchStr = useLocation({ select: (location) => location.searchStr });
	const actionQuery = signedQuery(searchStr);
	const [summary, setSummary] = useState<ConsentSummaryState<typeof initialRequest>>(() => ({
		query: actionQuery,
		request: initialRequest,
		checked: false,
	}));
	const [pending, setPending] = useState(false);
	useDocumentTitle("Authorize app");

	useEffect(() => {
		if (!search.client_id) {
			setSummary({ query: actionQuery, request: null, checked: true });
			return;
		}
		let active = true;
		void getConsentRequest({
			data: { clientId: search.client_id, oauthQuery: actionQuery },
		})
			.then((exactRequest) => {
				if (active) setSummary({ query: actionQuery, request: exactRequest, checked: true });
			})
			.catch(() => {
				if (active) setSummary({ query: actionQuery, request: null, checked: true });
			});
		return () => {
			active = false;
		};
	}, [search.client_id, actionQuery]);

	const exactSummary = consentSummaryFor(summary, actionQuery);
	const request = exactSummary.request;

	if (!request || !inAuthorizationFlow(searchStr)) {
		return (
			<Card title="This request is no longer valid">
				<p className="text-sm text-muted-foreground">
					Start again from the app that wants to connect to Gateweave Agents.
				</p>
				<Button asChild variant="outline" className="w-full">
					<Link to="/">Go to Gateweave Agents</Link>
				</Button>
			</Card>
		);
	}

	if (!request.viewer) {
		return (
			<Card title="Your session has ended">
				<p className="text-sm text-muted-foreground">
					Start again from the app that wants to connect to Gateweave Agents, and sign in when
					asked.
				</p>
			</Card>
		);
	}

	async function decide(accept: boolean) {
		setPending(true);
		const { error } = await authClient.$fetch("/oauth2/consent", {
			method: "POST",
			body: {
				accept,
				oauth_query: actionQuery ?? undefined,
			},
		});
		// On success the auth client follows the redirect back to the app.
		if (error) {
			setPending(false);
			toast.error("Something went wrong", { description: error.message });
		}
	}

	const { clientName, clientHost, viewer, workspaceName } = request;
	const oauthParams = new URLSearchParams(searchStr);
	const scopes = new Set((oauthParams.get("scope") ?? "").split(/\s+/).filter(Boolean));
	const resources = oauthParams.getAll("resource");
	const externalConsent =
		scopes.has("agents:external-read") &&
		!scopes.has("agents") &&
		resources.length === 1 &&
		resources[0] === request.externalResource;
	return (
		<Card title={`Allow ${clientName} to use Gateweave Agents?`}>
			{externalConsent && !workspaceName ? (
				<p className="text-sm text-destructive">
					This request no longer names a workspace you belong to. Start again from the app.
				</p>
			) : null}
			<p className="text-sm text-muted-foreground">
				{externalConsent ? (
					<>
						It will act as you, <span className="text-foreground">{viewer.email}</span>, only in{" "}
						<span className="font-medium text-foreground">
							{workspaceName ?? "the workspace you just chose"}
						</span>
						: it can read run status, but cannot create, change, stop or delete anything.
					</>
				) : (
					<>
						It will act as you, <span className="text-foreground">{viewer.email}</span>: it can see
						the names of the workspaces you belong to and read their repositories' wikis, which may
						describe private code.
						{scopeAccessText(scopes.has("agents:run"))}
						{codeAccessText(scopes.has("agents:code"))}
					</>
				)}
			</p>
			<p className="text-sm text-muted-foreground">
				{clientHost && (
					<>
						The app identifies itself at{" "}
						<span className="break-all font-medium text-foreground">{clientHost}</span>.{" "}
					</>
				)}
				Then you go back to{" "}
				<span className="font-medium text-foreground">{destination(search.redirect_uri)}</span>. Any
				app can give itself any name, so only allow this if you just connected {clientName}{" "}
				yourself.
			</p>
			<div className="space-y-2">
				<Button
					className="w-full"
					onClick={() => decide(true)}
					disabled={
						pending ||
						(externalConsent && !externalConsentReady(exactSummary, actionQuery, workspaceName))
					}
				>
					Allow
				</Button>
				<Button variant="ghost" className="w-full" onClick={() => decide(false)} disabled={pending}>
					Deny
				</Button>
			</div>
		</Card>
	);
}

function Card({ title, children }: { title: string; children: ReactNode }) {
	const { legal } = Route.useLoaderData();
	return (
		<main className="flex min-h-svh items-center justify-center p-6">
			<div className="w-full max-w-sm space-y-6">
				<h1 className="text-xl font-semibold tracking-tight">{title}</h1>
				{children}
				<LegalLinks links={legal} />
			</div>
		</main>
	);
}
