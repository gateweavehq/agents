import type { Overview, RunUsage } from "@gateweave/agents-model";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { FirstSteps } from "#/components/registry/first-steps";
import { RuntimeMatrix } from "#/components/registry/runtime-matrix";
import { isAdmin, useMyRole, useWorkspace } from "#/components/workspace/context";
import { noteWorkspaceShown } from "#/lib/demo-opening";
import { useRefreshWhile } from "#/lib/refresh";
import { getOverview } from "#/lib/registry";
import { useDocumentTitle } from "#/lib/title";
import { formatCost, formatTokens } from "#/lib/usage";

export const Route = createFileRoute("/$workspace/")({
	loader: ({ params }) => getOverview({ data: params.workspace }),
	component: OverviewPage,
});

const COUNTS: { key: keyof Overview; label: string }[] = [
	{ key: "projects", label: "Projects" },
	{ key: "repositories", label: "Repositories" },
	{ key: "agents", label: "Agents" },
	{ key: "assets", label: "Assets" },
];

const EMPTY: Overview = { projects: 0, repositories: 0, agents: 0, assets: 0 };

function OverviewPage() {
	const { name, slug, demo } = useWorkspace();
	const data = Route.useLoaderData();
	const counts = data?.counts ?? EMPTY;
	const repositories = data?.repositories ?? [];
	const admin = isAdmin(useMyRole());
	useDocumentTitle("Overview");
	// The demo's opening screen waits for this page, the first one a new sandbox shows.
	useEffect(() => noteWorkspaceShown(slug), [slug]);
	useRefreshWhile(repositories.some((repository) => repository.scanPending));

	return (
		<div className="mx-auto max-w-4xl space-y-8 px-4 py-10 sm:px-6">
			<header className="space-y-1">
				<h1 className="text-xl font-semibold tracking-tight">{name}</h1>
				<p className="text-sm text-muted-foreground">
					Which agents work in which repositories, and how each one is set up.
				</p>
			</header>
			{/* The demo's workspace comes filled, with a welcome of its own. */}
			{data && !demo && <FirstSteps key={slug} slug={slug} admin={admin} facts={data.firstSteps} />}
			<dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
				{COUNTS.map(({ key, label }) => (
					<div key={key} className="rounded-lg border p-4">
						<dt className="text-xs text-muted-foreground">{label}</dt>
						<dd className="mt-1 text-2xl font-semibold tabular-nums">{counts[key]}</dd>
					</div>
				))}
			</dl>
			{data && data.usage.runs > 0 && <Usage usage={data.usage} />}
			{repositories.length > 0 && <RuntimeMatrix repositories={repositories} />}
		</div>
	);
}

/** What the agents run by Gateweave used in the last 30 days. */
function Usage({ usage }: { usage: RunUsage }) {
	const { slug } = useWorkspace();
	const perSuccess =
		usage.pricedSuccesses === 0 ? null : usage.succeededCost / usage.pricedSuccesses;
	const items = [
		{ label: "Runs", value: usage.runs.toLocaleString("en-US") },
		{ label: "Input tokens", value: formatTokens(usage.inputTokens) },
		{ label: "Output tokens", value: formatTokens(usage.outputTokens) },
		{ label: "Estimated cost", value: formatCost(usage.cost) },
		{
			label: "Cost / priced success",
			value: perSuccess === null ? "—" : formatCost(perSuccess),
		},
	];

	return (
		<section className="space-y-3">
			<div className="flex items-baseline justify-between gap-4">
				<h2 className="text-sm font-medium">Last 30 days</h2>
				<Link
					to="/$workspace/runs"
					params={{ workspace: slug }}
					className="text-xs text-muted-foreground hover:text-foreground"
				>
					See runs
				</Link>
			</div>
			<dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
				{items.map(({ label, value }) => (
					<div key={label} className="rounded-lg border p-4">
						<dt className="text-xs text-muted-foreground">{label}</dt>
						<dd className="mt-1 text-2xl font-semibold tabular-nums">{value}</dd>
					</div>
				))}
			</dl>
			{usage.unpriced > 0 && (
				<p className="text-xs text-muted-foreground">
					{usage.unpriced === 1 ? "1 run has" : `${usage.unpriced} runs have`} no cost estimate (no
					listed prices, or no usage was reported), so the total leaves{" "}
					{usage.unpriced === 1 ? "it" : "them"} out.
				</p>
			)}
		</section>
	);
}
