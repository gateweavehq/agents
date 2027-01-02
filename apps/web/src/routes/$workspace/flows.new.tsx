import { createFileRoute, Link, useHydrated, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { FlowEditor } from "#/components/flows/flow-editor";
import { useWorkspace } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { firstDraft, READY_FLOWS } from "#/lib/flow-form";
import { getFlowChoices, saveFlow } from "#/lib/flows";
import { useDocumentTitle } from "#/lib/title";

export const Route = createFileRoute("/$workspace/flows/new")({
	validateSearch: (search): { from?: string } =>
		READY_FLOWS.some(({ id }) => id === search.from) ? { from: String(search.from) } : {},
	loader: ({ params }) => getFlowChoices({ data: params.workspace }),
	component: NewFlowPage,
});

function NewFlowPage() {
	const { slug } = useWorkspace();
	const choices = Route.useLoaderData();
	const { from } = Route.useSearch();
	const navigate = useNavigate();
	// The server does not know the browser's time zone, so a ready schedule gets it right after.
	const hydrated = useHydrated();
	useDocumentTitle(choices ? "New flow" : undefined);

	if (!choices) return <Notice title="Page not found" />;
	const zone = hydrated ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";
	return (
		<div className="mx-auto max-w-3xl space-y-6 px-4 py-10 sm:px-6">
			<header className="space-y-1">
				<Link
					to="/$workspace/flows"
					params={{ workspace: slug }}
					className="text-sm text-muted-foreground hover:text-foreground"
				>
					Flows
				</Link>
				<h1 className="text-xl font-semibold tracking-tight">New flow</h1>
				{!from && (
					<p className="text-sm text-muted-foreground">
						Or begin with a ready one:{" "}
						{READY_FLOWS.map(({ id, title }, index) => (
							<span key={id}>
								{index > 0 && ", "}
								<Link
									to="/$workspace/flows/new"
									params={{ workspace: slug }}
									search={{ from: id }}
									className="text-foreground underline underline-offset-4"
								>
									{title}
								</Link>
							</span>
						))}
					</p>
				)}
			</header>
			<FlowEditor
				key={`${from}:${hydrated}`}
				first={firstDraft(from, choices, zone)}
				choices={choices}
				saveLabel="Create flow"
				onSave={async (definition) => {
					const flow = await saveFlow({ data: { slug, flow: { definition } } });
					toast.success(`${flow.name} was created. Turn it on when it is ready`);
					await navigate({
						to: "/$workspace/flows/$flowId",
						params: { workspace: slug, flowId: flow.id },
						// It was saved just now.
						ignoreBlocker: true,
					});
				}}
			/>
		</div>
	);
}
