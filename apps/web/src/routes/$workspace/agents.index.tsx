import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AgentDialog } from "#/components/registry/agent-dialogs";
import { AgentList } from "#/components/registry/agent-list";
import { ReadyMade } from "#/components/registry/ready-made";
import {
	trackConnectSearch,
	useTrackConnectNotice,
} from "#/components/registry/track-connect-notice";
import { TrackSources, trackSourceSearch } from "#/components/registry/track-sources";
import { Button } from "#/components/ui/button";
import { isAdmin, useMyRole, useWorkspace } from "#/components/workspace/context";
import { availableProviders } from "#/lib/available-providers";
import { getProviderKeys } from "#/lib/providers";
import { createAgent, getAgents, getLibrary } from "#/lib/registry";
import { useDocumentTitle } from "#/lib/title";

const pageSearch = trackConnectSearch.extend({ trackSource: trackSourceSearch.optional() });

export const Route = createFileRoute("/$workspace/agents/")({
	validateSearch: (
		search: Record<string, unknown>,
	): ReturnType<typeof pageSearch.parse> & { open?: "agent" | "review" } => ({
		...pageSearch.parse(search),
		// The dialog a first step on the overview leads to.
		...((search.open === "agent" || search.open === "review") && { open: search.open }),
	}),
	loader: ({ params }) => getAgents({ data: params.workspace }),
	component: AgentsPage,
});

function AgentsPage() {
	const data = Route.useLoaderData();
	const admin = isAdmin(useMyRole());
	const { slug, demo } = useWorkspace();
	const search = Route.useSearch();
	useDocumentTitle("Agents");
	useTrackConnectNotice(search.trackConnect);
	const navigate = Route.useNavigate();
	// Out of the address once it has opened, so that a reload does not open it again.
	const opened = () => void navigate({ search: ({ open: _, ...rest }) => rest, replace: true });
	const agents = data?.agents ?? [];

	return (
		<div className="mx-auto max-w-4xl space-y-8 px-4 py-10 sm:px-6">
			<header className="flex flex-wrap items-start justify-between gap-4">
				<div className="space-y-1">
					<h1 className="text-xl font-semibold tracking-tight">Agents</h1>
					<p className="text-sm text-muted-foreground">
						The agents Gateweave runs, and the coding agents configured in your repositories.
					</p>
				</div>
				{admin && <NewAgentButton openNow={search.open === "agent"} onOpened={opened} />}
			</header>
			{agents.length === 0 ? (
				<p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
					No agents yet. Coding agents appear here once a connected repository has been scanned, and
					agents run by Gateweave once someone defines one.
					{admin ? "" : " An owner or admin can define one."}
				</p>
			) : (
				<AgentList agents={agents} repositories={data?.repositories ?? []} />
			)}
			{admin && !demo && <TrackSources key={slug} slug={slug} notice={search.trackSource} />}
			{admin && (
				<ReadyMade
					gate={data?.reviewGate ?? null}
					openReview={search.open === "review"}
					onOpened={opened}
				/>
			)}
		</div>
	);
}

function NewAgentButton({ openNow, onOpened }: { openNow: boolean; onOpened: () => void }) {
	const { slug } = useWorkspace();
	const navigate = useNavigate();
	const [choices, setChoices] = useState<{
		library: Awaited<ReturnType<typeof getLibrary>>;
		keys: Awaited<ReturnType<typeof getProviderKeys>>;
	} | null>(null);
	const [loading, setLoading] = useState(false);

	async function open() {
		setLoading(true);
		try {
			const [library, keys] = await Promise.all([
				getLibrary({ data: slug }),
				getProviderKeys({ data: slug }),
			]);
			setChoices({ library, keys });
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Something went wrong");
		} finally {
			setLoading(false);
		}
	}
	// biome-ignore lint/correctness/useExhaustiveDependencies: once for each time the address asks
	useEffect(() => {
		if (!openNow) return;
		void open();
		onOpened();
	}, [openNow]);

	return (
		<>
			<Button size="sm" onClick={open} disabled={loading}>
				<Plus />
				New agent
			</Button>
			{choices && (
				<AgentDialog
					library={choices.library ?? []}
					available={availableProviders(choices.keys)}
					sandboxOffer={choices.keys?.sandbox ?? "none"}
					onSave={async (agent) => {
						const created = await createAgent({ data: { slug, agent } });
						toast.success(`${created.name} was created`);
						await navigate({
							to: "/$workspace/agents/$agentId",
							params: { workspace: slug, agentId: created.id },
						});
					}}
					onClose={() => setChoices(null)}
				/>
			)}
		</>
	);
}
