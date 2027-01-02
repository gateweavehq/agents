import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { FlowStateBadge } from "#/components/flows/flow-labels";
import { FlowApprovalCard, FlowRunSteps } from "#/components/flows/flow-run";
import { DateTime } from "#/components/time";
import { useWorkspace } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { answerFlowApproval, getFlowRun } from "#/lib/flows";
import { useRefreshWhile } from "#/lib/refresh";
import { useDocumentTitle } from "#/lib/title";
import { formatDuration } from "#/lib/usage";

export const Route = createFileRoute("/$workspace/flows/$flowId/runs/$runId")({
	loader: ({ params }) =>
		getFlowRun({
			data: { slug: params.workspace, flowId: params.flowId, runId: params.runId },
		}),
	component: FlowRunPage,
});

function FlowRunPage() {
	const { slug } = useWorkspace();
	const data = Route.useLoaderData();
	const router = useRouter();
	useDocumentTitle(data ? `Run of ${data.flowName}` : "Run");
	const state = data?.run.state;
	// A wait can take days, so it is looked at less often.
	useRefreshWhile(
		state === "queued" || state === "running" || state === "waiting",
		state === "waiting" ? 10_000 : 3000,
	);

	if (!data) return <Notice title="Run not found" />;
	const { run, flowName, approvals, choices } = data;
	const asked = approvals.find((approval) => approval.state === "pending");
	return (
		<div className="mx-auto max-w-3xl space-y-8 px-4 py-10 sm:px-6">
			<header className="space-y-1">
				<Link
					to="/$workspace/flows"
					params={{ workspace: slug }}
					className="text-sm text-muted-foreground hover:text-foreground"
				>
					Flows
				</Link>
				<div className="flex flex-wrap items-center gap-2">
					<h1 className="min-w-0 text-xl font-semibold tracking-tight break-words">
						<Link
							to="/$workspace/flows/$flowId"
							params={{ workspace: slug, flowId: run.flowId }}
							className="hover:underline underline-offset-4"
						>
							{flowName}
						</Link>
					</h1>
					<FlowStateBadge state={run.state} />
				</div>
				<p className="text-sm text-muted-foreground">
					Started by {run.startedByName} on <DateTime at={run.startedAt} />
					{run.endedAt !== null && ` · took ${formatDuration(run.endedAt - run.startedAt)}`}
				</p>
			</header>
			{asked && run.state === "waiting" && (
				<FlowApprovalCard
					key={asked.digest}
					approval={asked}
					choices={choices}
					onAnswer={async (approve) => {
						try {
							await answerFlowApproval({
								data: {
									slug,
									runId: run.id,
									stepId: asked.stepId,
									digest: asked.digest,
									approve,
								},
							});
						} finally {
							await router.invalidate();
						}
					}}
				/>
			)}
			<section className="space-y-3">
				<h2 className="text-sm font-medium">Steps</h2>
				<FlowRunSteps slug={slug} data={data} />
			</section>
		</div>
	);
}
