import {
	AGENT_ENGINES,
	type Agent,
	type AgentDefinition,
	type AgentEngine,
	ENGINE_NAMES,
	INSTRUCTION_KINDS,
	isKeyedProvider,
	type LibraryEntry,
	MAX_AGENT_MCP_SERVERS,
	type McpCheck,
	type Metadata,
	MODEL_PROVIDER_NAMES,
	MODEL_PROVIDERS,
	type ModelProvider,
	type PinnedAsset,
	type ProviderModel,
	providerMissing,
	providerPickerNote,
	type Repository,
	SANDBOX_REPOSITORY_PATH,
	type SandboxOffer,
} from "@gateweave/agents-model";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { ModelPicker } from "#/components/registry/model-picker";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { Textarea } from "#/components/ui/textarea";
import { useWorkspace } from "#/components/workspace/context";
import type { WholeAgentInput } from "#/lib/agent-input";
import { formInput } from "#/lib/agent-input";
import { keepText, keptKey, readKept } from "#/lib/kept-text";
import { getMcpServers, getModels, getRepositories } from "#/lib/registry";
import { SELECT_CLASS } from "#/lib/select-class";
import { UPDATED } from "#/lib/updated";

interface KeptFields {
	revision: number | null;
	name: string;
	description: string;
	model: string;
	allowedTargets: string;
}

/** The kept text, unless the agent has been saved since: then it would put older text back. */
function keptFields(stored: string, revision: number | null): KeptFields | null {
	if (!stored) return null;
	try {
		const fields = JSON.parse(stored) as KeptFields;
		return fields.revision === revision ? fields : null;
	} catch {
		return null;
	}
}

function message(error: unknown) {
	return error instanceof Error ? error.message : "Something went wrong";
}

/** What the sandbox's box says when the server runs none for the workspace. */
const SANDBOX_OFFER_NOTES: Record<SandboxOffer, string> = {
	offered: "",
	"by-invitation": " (by invitation on this server)",
	none: " (not on this server)",
};

const ENGINE_HINTS: Record<AgentEngine, string> = {
	gateweave: "Gateweave's own loop, with the agent's tools.",
	"claude-code":
		"Runs Anthropic's Claude Code in the sandbox, with the repository's CLAUDE.md, skills and settings, and the agent's tools. It needs the sandbox and an Anthropic model.",
	codex:
		"Runs OpenAI's Codex in the sandbox, with the repository's AGENTS.md and the agent's tools. It needs the sandbox and an OpenAI model.",
	opencode:
		"Runs OpenCode in the sandbox, with the repository's AGENTS.md and opencode.json, and the agent's tools. It needs the sandbox and an Anthropic, OpenAI or Google model.",
};

/**
 * Defines a new agent run by Gateweave, or changes `agent`. Models are listed with the
 * workspace's key for the provider (for Workers AI, with the server's own token); any model id
 * can be typed. Assets already pinned keep their version, and a newly chosen asset is pinned to
 * its latest.
 */
export function AgentDialog({
	agent: shownAgent,
	library,
	available,
	sandboxOffer,
	onSave,
	onClose,
}: {
	agent?: { agent: Agent; definition: AgentDefinition };
	library: LibraryEntry[];
	/** The providers an agent can use: the workspace has a key, or the server offers it. */
	available: ModelProvider[];
	/** Whether the server runs sandboxes for the workspace. */
	sandboxOffer: SandboxOffer;
	onSave: (input: WholeAgentInput, expectedRevision: number | null) => Promise<void>;
	onClose: () => void;
}) {
	const { slug, userId } = useWorkspace();
	// Text kept from a save that met a newer server. Only for the same revision of the same agent.
	const keptAt = keptKey(userId, `agent:${slug}:${shownAgent?.agent.id ?? "new"}`);
	const [kept] = useState(() => keptFields(readKept(keptAt), shownAgent?.agent.updatedAt ?? null));
	// Keep the revision and all untouched fields from the snapshot that initialized the draft.
	const [agent] = useState(shownAgent);
	const pinned = agent?.definition.instructions ?? null;
	const pinnedEnv = agent?.definition.environment ?? null;
	const pinnedServers = agent?.definition.mcpServers ?? [];
	const [name, setName] = useState(kept?.name ?? agent?.agent.name ?? "");
	const [description, setDescription] = useState(
		kept?.description ?? agent?.agent.description ?? "",
	);
	const [provider, setProvider] = useState<ModelProvider>(
		agent?.definition.provider ?? available[0] ?? "anthropic",
	);
	const [model, setModel] = useState(kept?.model ?? agent?.definition.model ?? "");
	const [instructions, setInstructions] = useState(pinned?.asset.id ?? "");
	const [environment, setEnvironment] = useState(pinnedEnv?.asset.id ?? "");
	const [servers, setServers] = useState(
		() => new Set(pinnedServers.map((server) => server.asset.id)),
	);
	// The tools each pinned server is limited to; null is all of them.
	const [allowed, setAllowed] = useState(
		() => new Map(pinnedServers.map((server) => [server.asset.id, server.tools])),
	);
	// The last check of each library server, which says what tools there are to choose from.
	const [checks, setChecks] = useState<Map<string, McpCheck | null>>(() => new Map());
	const [sandbox, setSandbox] = useState(agent?.definition.sandbox ?? false);
	const [engine, setEngine] = useState<AgentEngine>(agent?.definition.engine ?? "gateweave");
	const [memory, setMemory] = useState(agent?.definition.memory ?? false);
	const [outsideTasks, setOutsideTasks] = useState(agent?.definition.outsideTasks ?? false);
	const [allowedTargets, setAllowedTargets] = useState(
		kept?.allowedTargets ?? agent?.definition.allowedTargets.join("\n") ?? "",
	);
	const [anyTarget, setAnyTarget] = useState(agent?.definition.anyTarget ?? false);
	const chosenRepository = agent?.definition.repository ?? null;
	const [repositoryId, setRepositoryId] = useState(chosenRepository?.id ?? "");
	// The repositories the workspace's GitHub App reaches, which a sandbox can check out.
	const [repositories, setRepositories] = useState<Repository[]>([]);
	const [models, setModels] = useState<ProviderModel[] | string | null>(null);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const usable = available.includes(provider);

	useEffect(() => {
		let live = true;
		getMcpServers({ data: slug })
			.then((found) => {
				if (live) setChecks(new Map((found ?? []).map((entry) => [entry.asset.id, entry.check])));
			})
			.catch(() => {});
		getRepositories({ data: slug })
			.then((found) => {
				if (live) {
					setRepositories(
						(found ?? []).filter(
							(repository) =>
								repository.provider === "github" && repository.installationId !== null,
						),
					);
				}
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	}, [slug]);

	useEffect(() => {
		setModels(null);
		if (!usable) return;
		let live = true;
		getModels({ data: { slug, provider } })
			.then((found) => live && setModels(found))
			.catch((failure) => live && setModels(message(failure)));
		return () => {
			live = false;
		};
	}, [slug, provider, usable]);

	const choices = library.filter(({ asset }) =>
		(INSTRUCTION_KINDS as readonly string[]).includes(asset.kind),
	);

	const sets = library.filter(({ asset }) => asset.kind === "env-set");

	// Pinned servers first, so one that left the library can still be unpinned.
	const serverChoices = [
		...pinnedServers.map((pin) => pin.asset),
		...library.map(({ asset }) => asset).filter((asset) => asset.kind === "mcp-server"),
	].filter((asset, index, all) => all.findIndex(({ id }) => id === asset.id) === index);

	// A model id belongs to its provider, so another provider starts with none; going back to the
	// agent's own brings its model back.
	function changeProvider(next: ModelProvider) {
		const saved = agent?.definition;
		setProvider(next);
		setModel(saved && saved.provider === next ? saved.model : "");
	}

	function toggleServer(assetId: string, on: boolean) {
		setServers((current) => {
			const next = new Set(current);
			if (on) next.add(assetId);
			else next.delete(assetId);
			return next;
		});
	}

	/** Closing the editor gives the text up, also what was kept of it. */
	function close() {
		keepText(keptAt, "");
		onClose();
	}

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		setPending(true);
		setError(null);
		const pin = pinFor(instructions, pinned, choices);
		const environmentPin = pinFor(environment, pinnedEnv, sets);
		try {
			// An edit starts from the agent as it is, so a field this form has no control for yet
			// goes back as it was instead of to its default: `formInput`.
			const input = formInput(agent ?? null, {
				name: name.trim(),
				description: description.trim() || null,
				provider,
				model: model.trim(),
				instructions: pin,
				environment: environmentPin,
				mcpServers: serverChoices
					.filter((asset) => servers.has(asset.id))
					.map((asset) => {
						const kept = pinnedServers.find((server) => server.asset.id === asset.id);
						return {
							assetId: asset.id,
							version: kept?.version ?? asset.version,
							tools: allowed.get(asset.id) ?? null,
						};
					}),
				sandbox,
				engine,
				memory,
				outsideTasks,
				allowedTargets: allowedTargets
					.split("\n")
					.map((value) => value.trim())
					.filter(Boolean),
				anyTarget,
				// The repository is checked out in the sandbox, so it goes with it.
				repositoryId: repositoryId !== "" ? repositoryId : null,
			});
			await onSave(input, agent?.agent.updatedAt ?? null);
			keepText(keptAt, "");
			onClose();
		} catch (failure) {
			if (failure instanceof Error && failure.message === UPDATED) {
				const revision = agent?.agent.updatedAt ?? null;
				const fields = { revision, name, description, model, allowedTargets };
				keepText(keptAt, JSON.stringify(fields));
				setError(`${UPDATED} The text you wrote here is kept; check the other choices.`);
				return;
			}
			setError(message(failure));
		} finally {
			setPending(false);
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && !pending && close()}>
			<DialogContent className="max-w-md">
				<form onSubmit={onSubmit} className="space-y-4">
					<DialogHeader>
						<DialogTitle>{agent ? "Edit agent" : "New agent"}</DialogTitle>
						<DialogDescription>
							An agent run by Gateweave calls a model with the workspace's key for its provider
							(Workers AI needs none), and reads its instructions, if it has any, from the library.
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-2">
						<Label htmlFor="agent-name">Name</Label>
						<Input
							id="agent-name"
							value={name}
							onChange={(event) => setName(event.target.value)}
							maxLength={100}
							autoFocus
							required
						/>
					</div>
					<div className="space-y-2">
						<Label htmlFor="agent-description">Description</Label>
						<Textarea
							id="agent-description"
							value={description}
							onChange={(event) => setDescription(event.target.value)}
							maxLength={2000}
							rows={2}
						/>
					</div>
					<div className="space-y-3">
						<div className="space-y-2">
							<Label htmlFor="agent-provider">Provider</Label>
							<select
								id="agent-provider"
								value={provider}
								onChange={(event) => changeProvider(event.target.value as ModelProvider)}
								className={SELECT_CLASS}
							>
								{MODEL_PROVIDERS.map((option) => (
									<option key={option} value={option}>
										{MODEL_PROVIDER_NAMES[option]}
										{available.includes(option) ? "" : providerPickerNote(option)}
									</option>
								))}
							</select>
						</div>
						<ModelPicker
							provider={provider}
							models={models}
							value={model}
							current={agent?.definition.provider === provider ? agent.definition.model : undefined}
							onChange={setModel}
						/>
					</div>
					<ModelsHint provider={provider} usable={usable} models={models} />
					<div className="space-y-2">
						<Label htmlFor="agent-instructions">Instructions</Label>
						<select
							id="agent-instructions"
							value={instructions}
							onChange={(event) => setInstructions(event.target.value)}
							className={SELECT_CLASS}
						>
							<option value="">None</option>
							{pinned?.removed && (
								<option value={pinned.asset.id}>
									{pinned.asset.name} (v{pinned.version}, left the library)
								</option>
							)}
							{choices.map(({ asset }) => (
								<option key={asset.id} value={asset.id}>
									{asset.name} (
									{asset.id === pinned?.asset.id ? `v${pinned.version}` : `v${asset.version}`})
								</option>
							))}
						</select>
						{choices.length === 0 && !pinned && (
							<p className="text-xs text-muted-foreground">
								Optional: an agent runs without them. To pin some, write instructions or a prompt in
								the{" "}
								<Link
									to="/$workspace/library"
									// A new tab, so that what is typed here stays.
									target="_blank"
									params={{ workspace: slug }}
									className="underline underline-offset-2"
								>
									Library
								</Link>{" "}
								first.
							</p>
						)}
					</div>
					<div className="space-y-2">
						<Label htmlFor="agent-environment">Environment</Label>
						<select
							id="agent-environment"
							value={environment}
							onChange={(event) => setEnvironment(event.target.value)}
							className={SELECT_CLASS}
						>
							<option value="">None</option>
							{pinnedEnv?.removed && (
								<option value={pinnedEnv.asset.id}>
									{pinnedEnv.asset.name} (v{pinnedEnv.version}, left the library)
								</option>
							)}
							{sets.map(({ asset }) => (
								<option key={asset.id} value={asset.id}>
									{asset.name} (
									{asset.id === pinnedEnv?.asset.id ? `v${pinnedEnv.version}` : `v${asset.version}`}
									)
								</option>
							))}
						</select>
						<p className="text-xs text-muted-foreground">
							{sets.length === 0 && !pinnedEnv
								? "Create an environment set on the Environment page to give the agent variables and secrets."
								: "The variables and secrets the agent runs with."}
						</p>
					</div>
					<fieldset className="space-y-2">
						<legend className="text-sm font-medium">MCP servers</legend>
						{serverChoices.length === 0 ? (
							<p className="text-xs text-muted-foreground">
								Add an MCP server in the library to give the agent its tools.
							</p>
						) : (
							<ul className="max-h-48 divide-y overflow-y-auto rounded-lg border">
								{serverChoices.map((asset) => {
									const kept = pinnedServers.find((server) => server.asset.id === asset.id);
									// A local command starts in the agent's sandbox, so it needs one.
									const local = !kept && !sandbox && runsLocally(asset.metadata);
									const full = !servers.has(asset.id) && servers.size >= MAX_AGENT_MCP_SERVERS;
									return (
										<li key={asset.id}>
											<Label className="flex cursor-pointer items-center gap-3 p-2.5 font-normal hover:bg-accent/50 has-disabled:cursor-not-allowed has-disabled:opacity-60">
												<Checkbox
													checked={servers.has(asset.id)}
													disabled={local || full}
													onCheckedChange={(checked) => toggleServer(asset.id, checked === true)}
												/>
												<span className="min-w-0 flex-1 truncate">{asset.name}</span>
												<span className="shrink-0 text-xs text-muted-foreground">
													{kept
														? `v${kept.version}${kept.removed ? ", left the library" : ""}`
														: local
															? "needs the sandbox"
															: `v${asset.version}`}
												</span>
											</Label>
											{servers.has(asset.id) && (
												<ToolChoice
													offered={checks.get(asset.id)}
													tools={allowed.get(asset.id) ?? null}
													onChange={(tools) =>
														setAllowed((current) => new Map(current).set(asset.id, tools))
													}
												/>
											)}
										</li>
									);
								})}
							</ul>
						)}
						<p className="text-xs text-muted-foreground">
							Their tools become the agent's. A server that runs as a local command starts in the
							agent's sandbox, with the environment set's variables but none of its secrets.
						</p>
					</fieldset>
					<div className="space-y-2">
						<Label htmlFor="agent-engine">Engine</Label>
						<select
							id="agent-engine"
							value={engine}
							onChange={(event) => {
								const next = event.target.value as AgentEngine;
								setEngine(next);
								// Claude Code and Codex run in the sandbox, so choosing one turns it on.
								if (next !== "gateweave") setSandbox(true);
							}}
							className={SELECT_CLASS}
						>
							{AGENT_ENGINES.map((option) => (
								<option key={option} value={option}>
									{ENGINE_NAMES[option]}
								</option>
							))}
						</select>
						<p className="text-xs text-muted-foreground">{ENGINE_HINTS[engine]}</p>
					</div>
					<Label className="flex cursor-pointer items-start gap-3 font-normal has-disabled:cursor-not-allowed has-disabled:opacity-60">
						<Checkbox
							className="mt-0.5"
							checked={sandbox}
							// An agent keeps a sandbox it has on a server that runs none, until it is unticked.
							disabled={sandboxOffer !== "offered" && !sandbox}
							onCheckedChange={(checked) => setSandbox(checked === true)}
						/>
						<span className="space-y-1">
							<span className="block text-sm font-medium">
								Sandbox{SANDBOX_OFFER_NOTES[sandboxOffer]}
							</span>
							<span className="block text-xs text-muted-foreground">
								A Linux machine for each conversation, where the agent runs commands and edits
								files. It can download packages, and reach nothing else.
							</span>
						</span>
					</Label>
					{sandbox && (
						<div className="space-y-2">
							<Label htmlFor="agent-repository">Repository</Label>
							<select
								id="agent-repository"
								className={SELECT_CLASS}
								value={repositoryId}
								onChange={(event) => setRepositoryId(event.target.value)}
							>
								<option value="">None</option>
								{chosenRepository &&
									!repositories.some((repository) => repository.id === chosenRepository.id) && (
										<option value={chosenRepository.id}>
											{chosenRepository.owner}/{chosenRepository.name}
											{chosenRepository.removed ? " (no longer reached)" : ""}
										</option>
									)}
								{repositories.map((repository) => (
									<option key={repository.id} value={repository.id}>
										{repository.owner}/{repository.name}
									</option>
								))}
							</select>
							<p className="text-xs text-muted-foreground">
								Each conversation checks it out at <code>{SANDBOX_REPOSITORY_PATH}</code> on a
								branch of its own, through the workspace's GitHub App. The agent changes the files
								there and proposes them as a pull request; it pushes nothing else.
							</p>
						</div>
					)}
					<Label className="flex cursor-pointer items-start gap-3 font-normal">
						<Checkbox
							className="mt-0.5"
							checked={memory}
							onCheckedChange={(checked) => setMemory(checked === true)}
						/>
						<span className="space-y-1">
							<span className="block text-sm font-medium">Memory</span>
							<span className="block text-xs text-muted-foreground">
								{engine === "gateweave"
									? "The agent can note facts, decisions and preferences in the workspace's memory, and recall them in later runs. Every member of the workspace can read the notes it keeps on the Memory page, those from someone's own chat with it included. What it notes about the workspace or a repository, or in a run a trigger started, waits there for an owner or admin."
									: `${ENGINE_NAMES[engine]} does not have the memory tools yet: they work with the Gateweave engine.`}
							</span>
						</span>
					</Label>
					<Label className="flex cursor-pointer items-start gap-3 font-normal">
						<Checkbox
							className="mt-0.5"
							checked={outsideTasks}
							onCheckedChange={(checked) => setOutsideTasks(checked === true)}
						/>
						<span className="space-y-1">
							<span className="block text-sm font-medium">Tasks from MCP clients</span>
							<span className="block text-xs text-muted-foreground">
								An app connected over MCP with the agents:run scope can give this agent tasks and
								read its runs, only for people who allow it. Each task runs like a trigger's and
								spends the workspace's budget.
							</span>
						</span>
					</Label>
					<div className="space-y-2">
						<Label htmlFor="agent-allowed-targets">Allowed targets</Label>
						<Textarea
							id="agent-allowed-targets"
							value={allowedTargets}
							onChange={(event) => setAllowedTargets(event.target.value)}
							aria-describedby="agent-target-hint"
						/>
						<p id="agent-target-hint" className="text-xs text-muted-foreground">
							Enter one email address, @domain or host per line, up to 100. A domain allows
							addresses at that exact domain.
						</p>
					</div>
					<Label className="flex cursor-pointer items-start gap-3 font-normal">
						<Checkbox
							className="mt-0.5"
							checked={anyTarget}
							onCheckedChange={(checked) => setAnyTarget(checked === true)}
						/>
						<span className="space-y-1">
							<span className="block text-sm font-medium">Allow any target</span>
							<span className="block text-xs text-muted-foreground">
								Skip the target rule for this agent, including after it reads outside content.
							</span>
						</span>
					</Label>
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter className="gap-2">
						<Button type="button" variant="outline" onClick={close} disabled={pending}>
							Cancel
						</Button>
						<Button type="submit" disabled={pending || !name.trim() || !model.trim()}>
							{agent ? "Save" : "Create agent"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/**
 * Limits a chosen server to some of its tools. The choices are the tools its last check listed;
 * without one, the pin keeps the list it has, so saving never drops it unseen.
 */
function ToolChoice({
	offered,
	tools,
	onChange,
}: {
	offered: McpCheck | null | undefined;
	tools: string[] | null;
	onChange: (tools: string[] | null) => void;
}) {
	const listed = offered?.ok ? offered.tools.map((tool) => tool.name) : [];
	if (listed.length === 0) {
		return (
			<p className="px-2.5 pb-2.5 pl-10 text-xs text-muted-foreground">
				{tools ? `Only: ${tools.join(", ")}. ` : "All of its tools. "}
				Check the server on the MCP page to choose its tools.
			</p>
		);
	}
	// A tool kept from before that the server no longer lists stays visible, so it can be dropped.
	const choices = [...listed, ...(tools ?? []).filter((tool) => !listed.includes(tool))];
	return (
		<div className="space-y-1.5 px-2.5 pb-2.5 pl-10">
			<Label className="flex cursor-pointer items-center gap-2 text-xs font-normal">
				<Checkbox
					checked={tools === null}
					onCheckedChange={(checked) => onChange(checked === true ? null : listed)}
				/>
				All tools
			</Label>
			{tools !== null && (
				<ul className="max-h-32 space-y-1 overflow-y-auto">
					{choices.map((tool) => (
						<li key={tool}>
							<Label className="flex cursor-pointer items-center gap-2 font-mono text-xs font-normal has-disabled:cursor-not-allowed">
								<Checkbox
									checked={tools.includes(tool)}
									// One tool stays: an empty list would mean no tools, which is leaving the server out.
									disabled={tools.length === 1 && tools.includes(tool)}
									onCheckedChange={(checked) =>
										onChange(
											checked === true
												? choices.filter((name) => name === tool || tools.includes(name))
												: tools.filter((name) => name !== tool),
										)
									}
								/>
								<span className="min-w-0 truncate">{tool}</span>
							</Label>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

/** Whether a server, as its metadata describes it, is a command rather than a URL. */
function runsLocally(metadata: Metadata): boolean {
	return metadata.type === "stdio" || typeof metadata.command === "string";
}

/** What to pin for a select's choice: the version already pinned, or the latest of a new asset. */
function pinFor(
	chosenId: string,
	pinned: PinnedAsset | null,
	choices: LibraryEntry[],
): { assetId: string; version: number } | null {
	if (pinned && chosenId === pinned.asset.id) {
		return { assetId: pinned.asset.id, version: pinned.version };
	}
	const chosen = choices.find(({ asset }) => asset.id === chosenId)?.asset;
	return chosen ? { assetId: chosen.id, version: chosen.version } : null;
}

function ModelsHint({
	provider,
	usable,
	models,
}: {
	provider: ModelProvider;
	usable: boolean;
	models: ProviderModel[] | string | null;
}) {
	const { slug } = useWorkspace();
	const name = MODEL_PROVIDER_NAMES[provider];
	if (!usable && !isKeyedProvider(provider)) {
		return (
			<p className="-mt-2 text-xs text-muted-foreground">
				{providerMissing(provider)}, so this agent cannot run until whoever runs the server turns it
				on. Type the model's id meanwhile.
			</p>
		);
	}
	if (!usable) {
		return (
			<p className="-mt-2 text-xs text-muted-foreground">
				The workspace has no {name} key yet, so this agent cannot run until someone adds one in{" "}
				<Link
					to="/$workspace/settings/models"
					// A new tab, so that what is typed here stays.
					target="_blank"
					params={{ workspace: slug }}
					className="underline underline-offset-2"
				>
					Settings
				</Link>
				. Type the model's id meanwhile.
			</p>
		);
	}
	if (models === null) {
		return <p className="-mt-2 text-xs text-muted-foreground">Asking {name} for its models…</p>;
	}
	if (typeof models === "string") {
		return <p className="-mt-2 text-xs text-destructive">{models}. Type the model's id instead.</p>;
	}
	return (
		<p className="-mt-2 text-xs text-muted-foreground">
			{models.length === 1 ? "1 model" : `${models.length} models`} available{" "}
			{isKeyedProvider(provider) ? `with the workspace's ${name} key` : `on this server`}.
		</p>
	);
}
