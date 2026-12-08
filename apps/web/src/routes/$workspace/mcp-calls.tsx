import {
	TOOL_CALL_EXPORT_LIMIT,
	type ToolCall,
	type ToolCallFilter,
	type ToolCallStatus,
} from "@gateweave/agents-model";
import { createFileRoute, Link, useHydrated } from "@tanstack/react-router";
import { Download, Search } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { useWorkspace } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { formatDateTime, formatInZone, formatRelative } from "#/lib/dates";
import { exportToolCalls, getToolCalls } from "#/lib/mcp-call-ledger";
import { useDocumentTitle } from "#/lib/title";
import { formatBytes } from "#/lib/usage";

export const Route = createFileRoute("/$workspace/mcp-calls")({
	loader: async ({ params }) => {
		const page = await getToolCalls({ data: { slug: params.workspace } });
		return page === null
			? null
			: { ...page, loaderId: crypto.randomUUID(), observedAt: Date.now() };
	},
	component: McpCallsPage,
});

const outcomes: { value: ToolCallStatus; label: string }[] = [
	{ value: "ok", label: "Succeeded" },
	{ value: "error", label: "Failed" },
	{ value: "would_refuse", label: "Would refuse" },
	{ value: "refused", label: "Refused" },
];

type LoadedMcpCalls = NonNullable<ReturnType<typeof Route.useLoaderData>>;

/** Identity under which the ledger's rows and pagination were loaded. */
export function mcpCallsLedgerKey(
	slug: string,
	loaded: Pick<LoadedMcpCalls, "everyone" | "loaderId">,
): string {
	return JSON.stringify([slug, loaded.everyone, loaded.loaderId]);
}

function McpCallsPage() {
	const { slug } = useWorkspace();
	const loaded = Route.useLoaderData();

	if (!loaded) {
		return (
			<Notice title="No MCP calls yet">
				Calls a run makes through connected MCP servers appear here after the run ends.
			</Notice>
		);
	}

	// Remount rather than reuse rows when navigation or membership visibility gives this page a
	// different loader result; otherwise a previous workspace or broader role can leak into paging.
	return <McpCallsLedgerScope slug={slug} loaded={loaded} />;
}

export function McpCallsLedgerScope({ slug, loaded }: { slug: string; loaded: LoadedMcpCalls }) {
	return <McpCallsLedger key={mcpCallsLedgerKey(slug, loaded)} slug={slug} loaded={loaded} />;
}

function McpCallsLedger({ slug, loaded }: { slug: string; loaded: LoadedMcpCalls }) {
	const hydrated = useHydrated();
	const [first, setFirst] = useState(loaded.calls);
	const [older, setOlder] = useState<ToolCall[]>([]);
	const [more, setMore] = useState(loaded.more);
	const [filter, setFilter] = useState<ToolCallFilter>({});
	const [search, setSearch] = useState("");
	const [status, setStatus] = useState("");
	const [loading, setLoading] = useState(false);
	const [exporting, setExporting] = useState(false);
	useDocumentTitle("MCP calls");

	const calls = [...first, ...older];
	const now = hydrated ? Date.now() : loaded.observedAt;

	async function apply() {
		setLoading(true);
		const next: ToolCallFilter = {
			...(search.trim() ? { search: search.trim() } : {}),
			...(status ? { status: status as ToolCallStatus } : {}),
		};
		try {
			const page = await getToolCalls({ data: { slug, filter: next } });
			setFirst(page?.calls ?? []);
			setOlder([]);
			setMore(page?.more ?? false);
			setFilter(next);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Something went wrong");
		} finally {
			setLoading(false);
		}
	}

	async function loadMore() {
		const last = calls.at(-1);
		if (!last) return;
		setLoading(true);
		try {
			const page = await getToolCalls({
				data: {
					slug,
					filter: { ...filter, before: { startedAt: last.startedAt, id: last.id } },
				},
			});
			if (page) {
				setOlder((current) => [...current, ...page.calls]);
				setMore(page.more);
			}
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Something went wrong");
		} finally {
			setLoading(false);
		}
	}

	async function download() {
		setExporting(true);
		try {
			const exported = await exportToolCalls({ data: { slug, filter } });
			if (!exported) return;
			const blob = new Blob([exported.csv], { type: "text/csv;charset=utf-8" });
			const url = URL.createObjectURL(blob);
			const link = document.createElement("a");
			link.href = url;
			link.download = `mcp-calls-${new Date().toISOString().slice(0, 10)}.csv`;
			document.body.appendChild(link);
			link.click();
			link.remove();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
			if (exported.truncated)
				toast.warning(
					`The export was limited to the newest ${TOOL_CALL_EXPORT_LIMIT.toLocaleString("en-US")} calls.`,
				);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Something went wrong");
		} finally {
			setExporting(false);
		}
	}

	return (
		<div className="mx-auto max-w-6xl space-y-6 px-4 py-10 sm:px-6">
			<header className="space-y-1">
				<h1 className="text-xl font-semibold tracking-tight">MCP calls</h1>
				<p className="text-sm text-muted-foreground">
					{loaded.everyone
						? "Every call agents in this workspace made through connected MCP servers."
						: "The calls your runs made through connected MCP servers."}{" "}
					The ledger keeps timing and byte sizes only, never arguments, results or error text. Calls
					of interrupted runs appear when the conversation next wakes and closes them; deleting the
					conversation first deletes them with its trace.
				</p>
			</header>
			<form
				className="flex flex-col gap-2 sm:flex-row"
				onSubmit={(event) => {
					event.preventDefault();
					void apply();
				}}
			>
				<Input
					value={search}
					onChange={(event) => setSearch(event.target.value)}
					placeholder="Filter by agent, server or tool"
					aria-label="Filter by agent, server or tool"
					className="sm:max-w-sm"
				/>
				<select
					value={status}
					onChange={(event) => setStatus(event.target.value)}
					aria-label="Filter by outcome"
					className="h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
				>
					<option value="">Every outcome</option>
					{outcomes.map((outcome) => (
						<option key={outcome.value} value={outcome.value}>
							{outcome.label}
						</option>
					))}
				</select>
				<div className="flex gap-2">
					<Button type="submit" size="sm" disabled={loading}>
						<Search />
						Filter
					</Button>
					<Button type="button" size="sm" variant="outline" onClick={download} disabled={exporting}>
						<Download />
						{exporting ? "Exporting…" : "Export CSV"}
					</Button>
				</div>
			</form>
			{calls.length === 0 ? (
				<p className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
					No calls match. The ledger starts when a run ends; arguments and results stay in the
					conversation and are never copied here.
				</p>
			) : (
				<div className="overflow-x-auto rounded-lg border">
					<table className="w-full min-w-[48rem] text-sm">
						<thead className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
							<tr>
								<th className="px-3 py-2 font-medium">When</th>
								<th className="px-3 py-2 font-medium">Agent</th>
								<th className="px-3 py-2 font-medium">Server</th>
								<th className="px-3 py-2 font-medium">Tool</th>
								<th className="px-3 py-2 font-medium">Outcome</th>
								<th className="px-3 py-2 text-right font-medium">Size</th>
							</tr>
						</thead>
						<tbody className="divide-y">
							{calls.map((call) => (
								<tr key={call.id} className="hover:bg-accent/40">
									<td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
										<span
											title={
												hydrated
													? formatDateTime(call.startedAt)
													: formatInZone(call.startedAt, "UTC")
											}
										>
											{formatRelative(call.startedAt, now)}
										</span>
									</td>
									<td className="max-w-40 truncate px-3 py-2">
										<Link
											to="/$workspace/runs/$runId"
											params={{ workspace: slug, runId: call.runId }}
											className="font-medium hover:underline"
										>
											{call.agentName}
										</Link>
									</td>
									<td className="max-w-44 truncate px-3 py-2">{call.server}</td>
									<td className="max-w-56 truncate px-3 py-2 font-mono text-xs">{call.tool}</td>
									<td className="whitespace-nowrap px-3 py-2">
										<Outcome status={call.status} />
									</td>
									<td className="whitespace-nowrap px-3 py-2 text-right text-xs text-muted-foreground tabular-nums">
										{formatBytes(call.inputBytes)} in
										{call.outputBytes === null ? "" : ` · ${formatBytes(call.outputBytes)} out`}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{more && (
				<div className="flex justify-center">
					<Button variant="outline" size="sm" onClick={loadMore} disabled={loading}>
						{loading ? "Loading…" : "Load more"}
					</Button>
				</div>
			)}
		</div>
	);
}

function Outcome({ status }: { status: ToolCallStatus }) {
	const styles: Record<ToolCallStatus, string> = {
		ok: "border-emerald-600/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
		error: "border-red-600/30 bg-red-500/10 text-red-700 dark:text-red-300",
		would_refuse: "border-amber-600/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
		refused: "border-orange-600/30 bg-orange-500/10 text-orange-700 dark:text-orange-300",
	};
	return (
		<span className={`rounded-full border px-2 py-0.5 text-xs ${styles[status]}`}>
			{outcomes.find((outcome) => outcome.value === status)?.label ?? status}
		</span>
	);
}
