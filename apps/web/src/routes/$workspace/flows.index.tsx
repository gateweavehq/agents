import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, Plus } from "lucide-react";
import { FlowStateBadge, FlowSwitchBadge } from "#/components/flows/flow-labels";
import { RelativeTime } from "#/components/time";
import { Button } from "#/components/ui/button";
import { isAdmin, useMyRole, useWorkspace } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { READY_FLOWS } from "#/lib/flow-form";
import { getFlows } from "#/lib/flows";
import { useRefreshWhile } from "#/lib/refresh";
import { useDocumentTitle } from "#/lib/title";

export const Route = createFileRoute("/$workspace/flows/")({
	loader: ({ params }) => getFlows({ data: params.workspace }),
	component: FlowsPage,
});

function FlowsPage() {
	const { slug } = useWorkspace();
	const data = Route.useLoaderData();
	const flows = data?.flows;
	const admin = isAdmin(useMyRole());
	useDocumentTitle(flows ? "Flows" : undefined);
	useRefreshWhile(
		flows?.some(({ lastRun }) => lastRun?.state === "queued" || lastRun?.state === "running") ??
			false,
	);

	if (!data || !flows) return <Notice title="Page not found" />;
	return (
		<div className="mx-auto max-w-4xl space-y-6 px-4 py-10 sm:px-6">
			<header className="flex flex-wrap items-start justify-between gap-4 sm:flex-nowrap">
				<div className="min-w-0 space-y-1">
					<h1 className="text-xl font-semibold tracking-tight">Flows</h1>
					<p className="text-sm text-muted-foreground">
						Steps that run one after another: an agent's work, an issue in Gateweave Track, a
						request to another service, and a person's approval in between.
					</p>
				</div>
				{admin && (
					<Button asChild size="sm" className="shrink-0">
						<Link to="/$workspace/flows/new" params={{ workspace: slug }}>
							<Plus />
							New flow
						</Link>
					</Button>
				)}
			</header>
			{flows.length > 0 ? (
				<ul className="divide-y rounded-lg border">
					{flows.map(({ id, name, enabled, lastRun }) => (
						<li key={id}>
							<Link
								to="/$workspace/flows/$flowId"
								params={{ workspace: slug, flowId: id }}
								className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3 hover:bg-accent/50"
							>
								<span className="flex min-w-0 flex-1 items-center gap-2">
									<span className="min-w-0 text-sm font-medium break-words">{name}</span>
									<FlowSwitchBadge enabled={enabled} />
								</span>
								<span className="flex items-center gap-2 text-xs text-muted-foreground">
									{lastRun ? (
										<>
											<RelativeTime at={lastRun.startedAt} />
											<FlowStateBadge state={lastRun.state} />
										</>
									) : (
										"Never ran"
									)}
								</span>
							</Link>
						</li>
					))}
				</ul>
			) : admin ? (
				<section className="space-y-3">
					<h2 className="text-sm font-medium">Begin with a ready flow</h2>
					<ul className="grid gap-3 md:grid-cols-3">
						{READY_FLOWS.map(({ id, title, text }) => (
							<li key={id} className="flex">
								<Link
									to="/$workspace/flows/new"
									params={{ workspace: slug }}
									search={{ from: id }}
									className="flex flex-1 flex-col gap-2 rounded-lg border p-4 hover:bg-accent/50"
								>
									<span className="text-sm font-medium">{title}</span>
									<span className="flex-1 text-sm text-muted-foreground">{text}</span>
									<span className="flex items-center gap-1 text-xs font-medium">
										Set it up
										<ArrowRight aria-hidden className="size-3.5" />
									</span>
								</Link>
							</li>
						))}
					</ul>
					<p className="text-sm text-muted-foreground">
						Nothing runs until you have saved a flow and turned it on.
					</p>
				</section>
			) : (
				<p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
					No flows yet. An owner or admin can create one.
				</p>
			)}
			{data.deleted.length > 0 && (
				<details className="text-sm">
					<summary className="cursor-pointer text-muted-foreground hover:text-foreground">
						Runs of deleted flows
					</summary>
					<ul className="mt-3 divide-y rounded-lg border">
						{data.deleted.map(({ id, name, deletedAt }) => (
							<li key={id}>
								<Link
									to="/$workspace/flows/$flowId"
									params={{ workspace: slug, flowId: id }}
									className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 p-3 hover:bg-accent/50"
								>
									<span className="min-w-0 break-words">{name}</span>
									<span className="text-xs text-muted-foreground">
										Deleted <RelativeTime at={deletedAt} />
									</span>
								</Link>
							</li>
						))}
					</ul>
				</details>
			)}
		</div>
	);
}
