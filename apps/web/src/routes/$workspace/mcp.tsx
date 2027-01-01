import {
	canonicalJson,
	type McpCheck,
	type McpServerEntry,
	type McpToolChange,
	type McpToolPin,
	type McpToolPolicy,
	mcpToolChanges,
} from "@gateweave/agents-model";
import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import * as v from "valibot";
import { McpOAuthStatus, useMcpOAuthHealth } from "#/components/registry/mcp-oauth-health";
import { type ToolRuleItem, ToolRules } from "#/components/registry/tool-rules";
import { RelativeTime } from "#/components/time";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { isAdmin, useMyRole, useWorkspace } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import {
	acceptMcpToolPin,
	checkMcpServer,
	createToolRule,
	deleteToolRule,
	disconnectMcpServer,
	editToolRule,
	getAgents,
	getMcpServers,
	getMcpToolPolicy,
	listToolRules,
	setMcpToolPolicy,
} from "#/lib/registry";
import { optionalOrDropped } from "#/lib/search-schema";
import { useDocumentTitle } from "#/lib/title";

const OAUTH_RESULTS = ["connected", "denied", "failed", "forbidden", "expired"] as const;

/** What the OAuth flow's callback says about how it went (`apps/web/src/server/mcp-oauth.ts`). */
const OAUTH_MESSAGES: Record<(typeof OAUTH_RESULTS)[number], [ok: boolean, text: string]> = {
	connected: [true, "Connected. Agents that pin the server now sign in with your account on it"],
	denied: [false, "The server was not given access"],
	failed: [false, "The server could not be connected. Check that it supports OAuth sign-in"],
	forbidden: [false, "Only owners and admins can connect MCP servers"],
	expired: [false, "That sign-in had expired or was not yours. Try connecting again"],
};

export const Route = createFileRoute("/$workspace/mcp")({
	validateSearch: v.object({ oauth: optionalOrDropped(v.picklist(OAUTH_RESULTS)) }),
	loader: async ({ params }) => {
		const [servers, policy] = await Promise.all([
			getMcpServers({ data: params.workspace }),
			getMcpToolPolicy({ data: params.workspace }),
		]);
		// Rules are an owners-and-admins surface: the read refuses members, which the page reads as
		// nothing to show rather than an error.
		const [rules, agentList] = await Promise.all([
			listToolRules({ data: { slug: params.workspace } }).catch(() => null),
			getAgents({ data: params.workspace }).catch(() => null),
		]);
		return {
			servers,
			policy: policy as McpToolPolicy | null,
			rules: (rules ?? null) as ToolRuleItem[] | null,
			agents: agentList?.agents ?? [],
		};
	},
	component: McpPage,
});

function message(error: unknown) {
	return error instanceof Error ? error.message : "Something went wrong";
}

function McpPage() {
	const { servers, policy } = Route.useLoaderData();
	const { slug } = useWorkspace();
	const health = useMcpOAuthHealth(slug);
	const { oauth } = Route.useSearch();
	const navigate = useNavigate();
	useDocumentTitle("MCP servers");

	// Say once how connecting went, then drop it from the address.
	useEffect(() => {
		if (!oauth) return;
		const [ok, text] = OAUTH_MESSAGES[oauth];
		if (ok) toast.success(text);
		else toast.error(text);
		void navigate({
			to: "/$workspace/mcp",
			params: { workspace: slug },
			search: {},
			replace: true,
		});
	}, [oauth, navigate, slug]);

	if (!servers) {
		return (
			<Notice title="MCP servers unavailable">You are no longer a member of this workspace.</Notice>
		);
	}

	return (
		<div className="mx-auto max-w-4xl space-y-8 px-4 py-10 sm:px-6">
			<header className="space-y-1">
				<h1 className="text-xl font-semibold tracking-tight">MCP servers</h1>
				<p className="text-sm text-muted-foreground">
					The servers in the library that agents run by Gateweave can use for tools, and the agents
					that pin each. A check connects the way an agent does and lists the tools the server
					offers.
				</p>
			</header>
			<ToolPolicy policy={policy} />
			<RulesSection />
			{servers.length === 0 ? (
				<div className="space-y-1 rounded-lg border p-6 text-center">
					<h2 className="text-base font-medium">No MCP servers yet</h2>
					<p className="text-sm text-muted-foreground">
						Add one with “New MCP server” in the{" "}
						<Link to="/$workspace/library" params={{ workspace: slug }} className="underline">
							library
						</Link>
						, then pin it on an agent.
					</p>
				</div>
			) : (
				<ul className="space-y-6">
					{servers.map((server) => (
						<ServerCard key={server.asset.id} server={server} health={health} />
					))}
				</ul>
			)}
		</div>
	);
}

function RulesSection() {
	const { rules, agents, servers } = Route.useLoaderData();
	const { slug } = useWorkspace();
	const router = useRouter();
	const admin = isAdmin(useMyRole());
	// Members never receive the list, and the section is not theirs to see.
	if (!admin || !rules || !servers) return null;
	const serverChoices = servers.map((server) => ({ id: server.asset.id, name: server.asset.name }));
	const agentChoices = agents.map((agent) => ({ id: agent.id, name: agent.name }));

	async function refresh(action: Promise<unknown>, done: string) {
		try {
			await action;
			toast.success(done);
		} catch (failure) {
			toast.error(message(failure));
		} finally {
			await router.invalidate();
		}
	}

	return (
		<ToolRules
			rules={rules}
			agents={agentChoices}
			servers={serverChoices}
			onCreate={(input) => refresh(createToolRule({ data: { slug, rule: input } }), "Rule created")}
			onEdit={(ruleId, input) =>
				refresh(editToolRule({ data: { slug, id: ruleId, rule: input } }), "Rule saved")
			}
			onDelete={(ruleId) => refresh(deleteToolRule({ data: { slug, id: ruleId } }), "Rule deleted")}
		/>
	);
}

function ToolPolicy({ policy }: { policy: McpToolPolicy | null }) {
	const { slug } = useWorkspace();
	const router = useRouter();
	const admin = isAdmin(useMyRole());
	const [pending, setPending] = useState(false);
	const autoAccept = policy?.autoAccept ?? false;

	async function save(next: boolean) {
		setPending(true);
		try {
			await setMcpToolPolicy({ data: { slug, autoAccept: next } });
			toast.success(
				next
					? "Changed tools will be accepted automatically"
					: "Changed tools will wait for review",
			);
			await router.invalidate();
		} catch (failure) {
			toast.error(message(failure));
		} finally {
			setPending(false);
		}
	}

	return (
		<section
			className="flex items-start gap-3 rounded-lg border p-4"
			aria-label="Tool pinning policy"
		>
			<Checkbox
				id="mcp-auto-accept"
				checked={autoAccept}
				disabled={!admin || pending}
				onCheckedChange={(value) => save(value === true)}
				className="mt-1"
			/>
			<div className="space-y-1">
				<label htmlFor="mcp-auto-accept" className="text-sm font-medium">
					Accept tool definition changes automatically
				</label>
				<p className="text-sm text-muted-foreground">
					Off is the safe default: a tool that appears, changes or disappears after its server was
					trusted is held out of turns until an owner or admin accepts the difference here.
					{policy?.setAt ? (
						<>
							{" "}
							Set by {policy.setBy} <RelativeTime at={policy.setAt} />.
						</>
					) : null}
				</p>
			</div>
		</section>
	);
}

function ServerCard({
	server,
	health,
}: {
	server: McpServerEntry;
	health: ReturnType<typeof useMcpOAuthHealth>;
}) {
	const { slug } = useWorkspace();
	const { asset, connection, variables, agents, check } = server;

	return (
		<li className="space-y-4 rounded-lg border p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="min-w-0 truncate text-base font-medium">
					<Link
						to="/$workspace/assets/$assetId"
						params={{ workspace: slug, assetId: asset.id }}
						className="hover:underline"
					>
						{asset.name}
					</Link>{" "}
					<span className="text-xs font-normal text-muted-foreground tabular-nums">
						v{asset.version}
					</span>
				</h2>
				{"problem" in connection || connection.transport === "stdio" ? null : (
					<CheckButton server={server} />
				)}
			</div>

			{"problem" in connection ? (
				<p className="text-sm text-muted-foreground">{connection.problem}</p>
			) : connection.transport === "stdio" ? (
				<div className="space-y-0.5 text-sm">
					<p>
						<span className="text-xs uppercase text-muted-foreground">command</span>{" "}
						<span className="break-all font-mono text-xs">
							{[connection.command, ...connection.args].join(" ")}
						</span>
					</p>
					<p className="text-xs text-muted-foreground">
						Starts in the sandbox of each agent with one that uses it, so it is checked there.
					</p>
				</div>
			) : (
				<p className="text-sm">
					<span className="text-xs uppercase text-muted-foreground">{connection.transport}</span>{" "}
					<span className="break-all font-mono text-xs">{connection.url}</span>
				</p>
			)}

			{!("problem" in connection) && connection.transport !== "stdio" && (
				<OAuthConnection server={server} health={health} />
			)}

			{server.removed ? (
				<p
					role="note"
					className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
				>
					{agents.length > 0
						? `Removed from the library, but still used by ${agents.map((agent) => agent.name).join(", ")}. Take it off ${agents.length === 1 ? "that agent" : `those ${agents.length} agents`}, then open it and remove it again.`
						: "Removed from the library, but it still holds a sign-in. Open it and remove it again to end that."}
				</p>
			) : null}

			<section aria-label={`Variables of ${asset.name}`} className="space-y-1">
				<h3 className="text-xs text-muted-foreground">Variables it needs · {variables.length}</h3>
				{variables.length === 0 ? (
					<p className="text-sm text-muted-foreground">None.</p>
				) : (
					<ul className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs">
						{variables.map((name) => (
							<li key={name}>{name}</li>
						))}
					</ul>
				)}
			</section>

			<section aria-label={`Agents using ${asset.name}`} className="space-y-1">
				<h3 className="text-xs text-muted-foreground">Used by · {agents.length}</h3>
				{agents.length === 0 ? (
					<p className="text-sm text-muted-foreground">No agent pins this server.</p>
				) : (
					<ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
						{agents.map((agent) => (
							<li key={agent.id}>
								<Link
									to="/$workspace/agents/$agentId"
									params={{ workspace: slug, agentId: agent.id }}
									className="hover:underline"
								>
									{agent.name}
								</Link>{" "}
								<span className="text-xs text-muted-foreground tabular-nums">
									v{agent.version}
									{agent.version < asset.version && `, v${asset.version} is out`}
								</span>
							</li>
						))}
					</ul>
				)}
			</section>

			<section aria-label={`Last check of ${asset.name}`} className="space-y-1">
				<h3 className="text-xs text-muted-foreground">Last check</h3>
				{check ? (
					<CheckResult check={check} current={asset.version} />
				) : (
					<p className="text-sm text-muted-foreground">Not checked yet.</p>
				)}
			</section>

			<ToolPins server={server} />
		</li>
	);
}

function ToolPins({ server }: { server: McpServerEntry }) {
	const relevant = server.toolPins.filter(
		(pin) =>
			pin.version === server.asset.version ||
			pin.pending !== null ||
			server.agents.some((agent) => agent.version === pin.version),
	);
	return (
		<section aria-label={`Pinned tools of ${server.asset.name}`} className="space-y-2">
			<h3 className="text-xs text-muted-foreground">Pinned tools</h3>
			{relevant.length === 0 ? (
				<p className="text-sm text-muted-foreground">
					Not pinned yet. The first successful check or agent connection records the server's tool
					definitions as the baseline.
				</p>
			) : (
				<div className="space-y-3">
					{relevant.map((pin) => (
						<ToolPin key={pin.version} server={server} pin={pin} />
					))}
				</div>
			)}
		</section>
	);
}

function ToolPin({ server, pin }: { server: McpServerEntry; pin: McpToolPin }) {
	const { slug } = useWorkspace();
	const router = useRouter();
	const admin = isAdmin(useMyRole());
	const [pending, setPending] = useState(false);
	const changes = pin.pending ? mcpToolChanges(pin.tools, pin.pending.tools) : [];

	async function accept() {
		if (!pin.pending) return;
		setPending(true);
		try {
			const canonical = new TextEncoder().encode(canonicalJson(pin.pending.tools));
			const bytes = await crypto.subtle.digest("SHA-256", canonical);
			const pendingDigest = [...new Uint8Array(bytes)]
				.map((byte) => byte.toString(16).padStart(2, "0"))
				.join("");
			await acceptMcpToolPin({
				data: { slug, assetId: server.asset.id, version: pin.version, pendingDigest },
			});
			toast.success(`${server.asset.name}'s changed tools are accepted`);
			await router.invalidate();
		} catch (failure) {
			toast.error(message(failure));
		} finally {
			setPending(false);
		}
	}

	return (
		<div className="space-y-2 rounded-md border p-3">
			<p className="text-sm">
				<span className="font-medium">v{pin.version}</span> · {pin.tools.length}{" "}
				{pin.tools.length === 1 ? "tool" : "tools"} accepted{" "}
				<RelativeTime className="text-muted-foreground" at={pin.acceptedAt} />{" "}
				{pin.acceptedBy ? `by ${pin.acceptedBy}` : "automatically"}.
			</p>
			{pin.pending && (
				<div className="space-y-3 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/30">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p className="text-sm text-amber-900 dark:text-amber-200">
							Observed <RelativeTime at={pin.pending.checkedAt} />: new, changed or removed tools
							are held out of turns until accepted.
						</p>
						{admin && (
							<Button variant="outline" size="sm" onClick={accept} disabled={pending}>
								{pending ? "Accepting…" : "Accept changes"}
							</Button>
						)}
					</div>
					<ToolDifferences changes={changes} />
				</div>
			)}
		</div>
	);
}

function ToolDifferences({ changes }: { changes: McpToolChange[] }) {
	if (changes.length === 0) return null;
	return (
		<ul className="space-y-3 text-sm">
			{changes.map((change) => (
				<li key={`${change.kind}:${change.name}`} className="space-y-1">
					<p>
						<span className="font-mono text-xs">{change.name}</span>{" "}
						<span className="text-xs text-muted-foreground">
							{change.kind === "added"
								? "appeared"
								: change.kind === "removed"
									? "was removed"
									: "changed"}
						</span>
					</p>
					{change.kind === "changed" && (
						<div className="space-y-2 pl-3">
							<p className="text-xs text-muted-foreground">Changed: {change.fields.join(", ")}</p>
							{change.fields.includes("description") && (
								<div className="grid gap-2 sm:grid-cols-2">
									<BeforeAfter label="Was" text={change.before.description} />
									<BeforeAfter label="Now" text={change.after.description} />
								</div>
							)}
							{change.fields.includes("inputSchema") && (
								<SchemaDifference
									label="Input schema"
									before={change.before.inputSchema}
									after={change.after.inputSchema}
								/>
							)}
							{change.fields.includes("outputSchema") && (
								<SchemaDifference
									label="Output schema"
									before={change.before.outputSchema}
									after={change.after.outputSchema}
								/>
							)}
						</div>
					)}
					{change.kind === "added" && (
						<div className="space-y-1 pl-3">
							{change.after.description && (
								<p className="text-xs text-muted-foreground">{change.after.description}</p>
							)}
							<SchemaText label="Input schema" text={change.after.inputSchema} />
							{change.after.outputSchema && (
								<SchemaText label="Output schema" text={change.after.outputSchema} />
							)}
						</div>
					)}
					{change.kind === "removed" && change.before.description && (
						<p className="pl-3 text-xs text-muted-foreground">{change.before.description}</p>
					)}
				</li>
			))}
		</ul>
	);
}

function BeforeAfter({ label, text }: { label: string; text: string }) {
	return (
		<div>
			<p className="text-xs font-medium text-muted-foreground">{label}</p>
			<p className="whitespace-pre-wrap break-words text-xs">{text || "No description."}</p>
		</div>
	);
}

function SchemaDifference({
	label,
	before,
	after,
}: {
	label: string;
	before: string | null;
	after: string | null;
}) {
	return (
		<div className="grid gap-2 sm:grid-cols-2">
			<SchemaText label={`${label} before`} text={before} />
			<SchemaText label={`${label} now`} text={after} />
		</div>
	);
}

function SchemaText({ label, text }: { label: string; text: string | null }) {
	if (text === null) return <p className="text-xs text-muted-foreground">{label}: none.</p>;
	let pretty = text;
	try {
		pretty = JSON.stringify(JSON.parse(text), null, 2);
	} catch {
		// The registry validates canonical JSON; falling back to the stored text is enough here.
	}
	return (
		<details className="rounded border text-xs">
			<summary className="cursor-pointer px-2 py-1 font-medium">{label}</summary>
			<pre className="max-h-64 overflow-auto border-t p-2 whitespace-pre-wrap">{pretty}</pre>
		</details>
	);
}

/**
 * The workspace's OAuth connection to a remote server: who made it, and Connect or
 * Disconnect for owners and admins. Connecting sends them through the server's own sign-in.
 */
function OAuthConnection({
	server,
	health,
}: {
	server: McpServerEntry;
	health: ReturnType<typeof useMcpOAuthHealth>;
}) {
	const { slug } = useWorkspace();
	const router = useRouter();
	const admin = isAdmin(useMyRole());
	const [pending, setPending] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const { oauth, asset, agents } = server;
	const healthEntry = health?.find((entry) => entry.assetId === asset.id);
	const connect = `/api/mcp-oauth/connect?${new URLSearchParams({ workspace: slug, server: asset.id })}`;

	async function disconnect() {
		setPending(true);
		try {
			await disconnectMcpServer({ data: { slug, assetId: asset.id } });
			toast.success(`${asset.name} is no longer connected`);
			await router.invalidate();
		} catch (failure) {
			toast.error(message(failure));
		} finally {
			setPending(false);
		}
	}

	return (
		<section aria-label={`Sign-in to ${asset.name}`} className="space-y-1">
			<h3 className="text-xs text-muted-foreground">OAuth</h3>
			{oauth ? (
				<p className="text-sm">
					{oauth.current ? (
						<>
							Connected by {oauth.connectedBy}{" "}
							<RelativeTime className="text-muted-foreground" at={oauth.connectedAt} />. Agents that
							pin it act as them on the server.{" "}
							<McpOAuthStatus
								state={healthEntry?.state ?? (health ? "could-not-check" : "checking")}
								checkedAt={healthEntry?.checkedAt}
								reason={healthEntry?.reason}
							/>
							.
						</>
					) : (
						<span className="text-amber-600 dark:text-amber-500">
							Connected for an earlier URL, so it is not used. Connect again for this one.
						</span>
					)}
				</p>
			) : (
				<p className="text-sm text-muted-foreground">
					Not connected. A server that signs in with OAuth needs no key in a header.
				</p>
			)}
			{admin && (
				<div className="flex gap-2 pt-1">
					<Button asChild variant="outline" size="sm">
						<a href={connect}>{oauth ? "Connect again" : "Connect"}</a>
					</Button>
					{oauth && (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => setConfirming(true)}
							disabled={pending}
						>
							Disconnect
						</Button>
					)}
				</div>
			)}
			{confirming && oauth && (
				<ConfirmDialog
					title={`Disconnect ${asset.name}?`}
					confirmLabel="Disconnect"
					onConfirm={disconnect}
					onClose={() => setConfirming(false)}
				>
					The sign-in {oauth.connectedBy} made ends.{" "}
					{agents.length === 0
						? "No agent uses this server now."
						: `${agents.map((agent) => agent.name).join(", ")} can no longer act on the server until somebody connects it again.`}
				</ConfirmDialog>
			)}
		</section>
	);
}

function CheckButton({ server }: { server: McpServerEntry }) {
	const { slug } = useWorkspace();
	const router = useRouter();
	const admin = isAdmin(useMyRole());
	const [checking, setChecking] = useState(false);
	if (!admin) return null;

	async function run() {
		setChecking(true);
		try {
			const check = await checkMcpServer({ data: { slug, assetId: server.asset.id } });
			if (check.ok) toast.success(`${server.asset.name} works`);
			else toast.error(check.error ?? `${server.asset.name} did not work`);
			await router.invalidate();
		} catch (failure) {
			toast.error(message(failure));
		} finally {
			setChecking(false);
		}
	}

	return (
		<Button variant="outline" size="sm" onClick={run} disabled={checking}>
			{checking ? "Checking…" : "Check"}
		</Button>
	);
}

function CheckResult({ check, current }: { check: McpCheck; current: number }) {
	return (
		<div className="space-y-2">
			<p className="text-sm">
				{check.ok ? (
					<span className="text-emerald-700 dark:text-emerald-400">Worked</span>
				) : (
					<span className="text-destructive">{check.error}</span>
				)}{" "}
				<span className="text-xs text-muted-foreground">
					<RelativeTime at={check.checkedAt} />, v{check.version}
					{check.version < current && `; v${current} has not been checked`}
				</span>
			</p>
			{check.ok &&
				(check.tools.length === 0 ? (
					<p className="text-sm text-muted-foreground">It offers no tools.</p>
				) : (
					<ul className="divide-y rounded-md border text-sm">
						{check.tools.map((tool) => (
							<li key={tool.name} className="space-y-0.5 p-2">
								<p className="break-all font-mono text-xs">{tool.name}</p>
								{tool.description && (
									<p className="text-xs text-muted-foreground">{tool.description}</p>
								)}
							</li>
						))}
					</ul>
				))}
		</div>
	);
}
