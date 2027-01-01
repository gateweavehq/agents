import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import * as v from "valibot";
import { DemoStart } from "#/components/demo/demo-start";
import { LegalLinks } from "#/components/legal-links";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { VerifyEmailButton } from "#/components/verify-email";
import { authClient } from "#/lib/auth-client";
import { getDemoHome } from "#/lib/demo";
import { optionalOrDropped } from "#/lib/search-schema";
import { getLegalLinks, getSession } from "#/lib/session";
import { isVerificationRefusal, signInRefusal } from "#/lib/sign-in-refusal";
import { slugify, slugProblem } from "#/lib/slug";

export const Route = createFileRoute("/")({
	// A verification link that failed sends the browser back here with an error code.
	validateSearch: v.object({ error: optionalOrDropped(v.string()) }),
	beforeLoad: async ({ search: { error } }) => {
		const session = await getSession();
		if (!session) {
			// Said on the sign-in page, and again here once they are in, where a new link is asked for.
			throw redirect({
				to: "/login",
				search: isVerificationRefusal(error) ? { error, redirect: `/?error=${error}` } : {},
			});
		}
		// A demo visitor's home is their sandbox, and they have no other.
		const demo = await getDemoHome();
		if (demo?.slug) throw redirect({ to: "/$workspace", params: { workspace: demo.slug } });
		return { session, demo: demo !== null };
	},
	loader: () => getLegalLinks(),
	component: HomePage,
});

function HomePage() {
	const { demo } = Route.useRouteContext();
	const legal = Route.useLoaderData();
	// Workspaces cannot be made on the demo, so a visitor who deleted theirs opens another.
	return demo ? <DemoStart legal={legal} again /> : <WorkspacesPage />;
}

function WorkspacesPage() {
	const { session } = Route.useRouteContext();
	const legal = Route.useLoaderData();
	const router = useRouter();
	const workspaces = authClient.useListOrganizations();
	const { error } = Route.useSearch();
	const unverified = isVerificationRefusal(error) && !session.user.emailVerified;

	return (
		<main className="mx-auto max-w-lg space-y-10 p-6 pt-24">
			<header className="flex items-center justify-between">
				<div>
					<h1 className="text-xl font-semibold tracking-tight">Workspaces</h1>
					<p className="text-sm text-muted-foreground">Signed in as {session.user.email}</p>
				</div>
				<div className="flex items-center gap-1">
					<Button variant="ghost" size="sm" asChild>
						<Link to="/settings/account">Your account</Link>
					</Button>
					<Button
						variant="ghost"
						size="sm"
						onClick={async () => {
							const result = await authClient.signOut();
							if (result.error) {
								toast.error("Could not sign out", { description: result.error.message });
								return;
							}
							await router.invalidate();
						}}
					>
						Sign out
					</Button>
				</div>
			</header>

			{unverified && (
				<div role="alert" className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
					<p>{signInRefusal(error)} Your address is not verified yet.</p>
					<VerifyEmailButton
						email={session.user.email}
						callbackURL="/"
						variant="outline"
						size="sm"
					/>
				</div>
			)}

			<section className="space-y-2">
				{workspaces.isPending ? (
					<p className="text-sm text-muted-foreground">Loading…</p>
				) : workspaces.data?.length ? (
					<ul className="divide-y rounded-lg border">
						{workspaces.data.map((workspace) => (
							<li key={workspace.id}>
								<Link
									to="/$workspace"
									params={{ workspace: workspace.slug }}
									className="flex items-center justify-between px-4 py-3 text-sm hover:bg-accent"
								>
									<span className="font-medium">{workspace.name}</span>
									<span className="text-muted-foreground">/{workspace.slug}</span>
								</Link>
							</li>
						))}
					</ul>
				) : (
					<p className="text-sm text-muted-foreground">You are not in any workspace yet.</p>
				)}
			</section>

			<CreateWorkspace />

			<LegalLinks links={legal} />
		</main>
	);
}

function CreateWorkspace() {
	const router = useRouter();
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");
	const [slugEdited, setSlugEdited] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [pending, setPending] = useState(false);
	const effectiveSlug = slugEdited ? slug : slugify(name);

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		const problem = slugProblem(effectiveSlug);
		if (problem) {
			setError(problem);
			return;
		}
		setPending(true);
		const result = await authClient.organization.create({ name, slug: effectiveSlug });
		setPending(false);
		if (result.error) {
			setError(result.error.message ?? "Could not create the workspace");
			return;
		}
		await router.navigate({ to: "/$workspace", params: { workspace: effectiveSlug } });
	}

	return (
		<form onSubmit={onSubmit} className="space-y-4 rounded-lg border p-4">
			<h2 className="text-sm font-medium">New workspace</h2>
			<div className="space-y-2">
				<Label htmlFor="workspace-name">Name</Label>
				<Input
					id="workspace-name"
					value={name}
					onChange={(event) => setName(event.target.value)}
					placeholder="Acme Inc."
					required
				/>
			</div>
			<div className="space-y-2">
				<Label htmlFor="workspace-slug">URL</Label>
				<Input
					id="workspace-slug"
					value={effectiveSlug}
					onChange={(event) => {
						setSlugEdited(true);
						setSlug(event.target.value);
					}}
					placeholder="acme"
					required
					aria-describedby={name.trim() && !effectiveSlug ? "workspace-slug-latin" : undefined}
				/>
				{name.trim() && !effectiveSlug ? (
					<p id="workspace-slug-latin" className="text-xs text-muted-foreground">
						The address needs Latin letters or digits: type one here.
					</p>
				) : null}
			</div>
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			<Button type="submit" disabled={pending || !name}>
				Create workspace
			</Button>
		</form>
	);
}
