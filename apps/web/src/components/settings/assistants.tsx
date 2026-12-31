import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { LiveButton } from "#/components/live-button";
import { RelativeTime, ShortDate } from "#/components/time";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { type AssistantGrant, takeBackAssistant } from "#/lib/oauth";

/**
 * The AI assistants the person allowed on the consent page. Operator access follows the person's
 * workspaces; external read-only access names exactly the pinned workspace it can read.
 */
function grantLabel(grant: AssistantGrant): string {
	const base = grant.name ?? "The app";
	return grant.clientHost ? `${base} (${grant.clientHost})` : base;
}

export function Assistants({ grants }: { grants: AssistantGrant[] }) {
	const router = useRouter();
	const [leaving, setLeaving] = useState<AssistantGrant | null>(null);

	async function takeBack(grant: AssistantGrant) {
		let status: "signed-out" | "taken-back" | "already-gone";
		try {
			status = (await takeBackAssistant({ data: grant.clientId })).status;
		} catch {
			toast.error("Could not take access back. Try again.");
			return;
		}
		if (status === "signed-out") {
			toast.error("Your session has ended. Sign in again before taking access back.");
			void router.navigate({ to: "/login" });
			return;
		}
		// Gone either way: a grant that was already gone needs no second try.
		await router.invalidate();
		toast.success(`${grantLabel(grant)} no longer has access`);
	}

	return (
		<section aria-labelledby="assistants-heading" className="space-y-4">
			<h2 id="assistants-heading" className="text-sm font-semibold">
				Assistants you allowed
			</h2>
			{grants.length === 0 ? (
				<p className="rounded-lg border p-4 text-sm text-muted-foreground">
					No assistant has access.
				</p>
			) : (
				<>
					<p className="text-sm text-muted-foreground">
						Operator access is marked below. External read-only access is limited to the workspace
						shown for it.
					</p>
					<ul className="divide-y rounded-lg border">
						{grants.map((grant) => (
							<li
								key={grant.clientId}
								className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4"
							>
								<div className="min-w-0 space-y-0.5 text-sm">
									<p className="break-words font-medium">
										{grant.name ?? "An unnamed app"}{" "}
										<span className="font-normal text-muted-foreground">named by the app</span>
									</p>
									{grant.clientHost && (
										<p className="break-words text-muted-foreground">
											Identifies itself at {grant.clientHost}
										</p>
									)}
									<p className="break-words text-muted-foreground">Goes to {grant.goesTo}</p>
									{grant.operatorAccess && (
										<p className="text-muted-foreground">
											Can see the names of your workspaces and read their repositories' wikis, which
											may describe private code.
										</p>
									)}
									{grant.codeAccess && (
										<p className="text-muted-foreground">
											Can read the source code and pull requests of repositories opened for MCP that
											name you a reader.
										</p>
									)}
									{grant.taskAccess && (
										<p className="text-muted-foreground">
											Can hand tasks to enabled agents in every workspace you belong to, and read
											the runs you can read there.
										</p>
									)}
									{[
										...new Map(
											grant.externalWorkspaces
												.filter(Boolean)
												.map((workspace) => [workspace?.slug, workspace]),
										).values(),
									].map((workspace) => (
										<p key={workspace?.slug} className="text-muted-foreground">
											Read-only access only to {workspace?.name} ({workspace?.slug}).
										</p>
									))}
									{(() => {
										const unresolved = grant.externalWorkspaces.filter(
											(workspace) => !workspace,
										).length;
										if (!unresolved) return null;
										return (
											<p className="text-muted-foreground">
												Read-only access pinned to{" "}
												{unresolved === 1 ? "one workspace" : `${unresolved} workspaces`}
												{" that cannot be resolved now."}
											</p>
										);
									})()}
									<p className="text-muted-foreground">
										Allowed <ShortDate at={grant.allowedAt} />
										{" · "}
										{grant.lastUsedAt ? (
											<RelativeTime before="Last used " at={grant.lastUsedAt} />
										) : (
											"Not refreshed yet"
										)}
									</p>
								</div>
								<LiveButton variant="outline" size="sm" onClick={() => setLeaving(grant)}>
									Take back
								</LiveButton>
							</li>
						))}
					</ul>
				</>
			)}
			{leaving && (
				<ConfirmDialog
					title="Take back access?"
					confirmLabel="Take back"
					onClose={() => setLeaving(null)}
					onConfirm={() => takeBack(leaving)}
				>
					{grantLabel(leaving)} loses access at once. It can ask again, and you would see the
					consent page.
				</ConfirmDialog>
			)}
		</section>
	);
}
