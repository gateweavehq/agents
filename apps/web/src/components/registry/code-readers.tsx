import { useCallback, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { CodeReads } from "#/components/registry/code-reads";
import { DateTime } from "#/components/time";
import { Button } from "#/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog";
import {
	addCodeReader,
	type CodeReaderEntry,
	type CodeReadingState,
	closeRepositoryCode,
	getCodeReading,
	openRepositoryCode,
	removeCodeReader,
} from "#/lib/code-readers";
import { SELECT_CLASS } from "#/lib/select-class";
import { cn } from "#/lib/utils";

function message(error: unknown) {
	return error instanceof Error ? error.message : "Something went wrong";
}

/**
 * Whether an agent named a reader can read code yet. Not now: reads over MCP resolve only a
 * member's own subject (`server/mcp/code-access.ts`), so the page promises reads to members alone.
 */
export const AGENTS_READ_CODE = false;

/** The section's introduction: names agents as readers only while agents can read. */
export function readersIntro(agentsRead: boolean): string {
	const who = agentsRead ? "the members and agents named below" : "the members named below";
	const agents = agentsRead
		? ""
		: " Agents can be named too, but read nothing until agent access over MCP is offered.";
	return `Opened, this repository's code and pull requests can be read from an MCP client by ${who}, and nobody else. They need no GitHub access of their own.${agents} Only the person who connected its GitHub installation, while an owner or admin, opens it and names readers; any owner or admin can close it or remove a reader.`;
}

/** How a named agent is marked, in the list and the picker: honest while agents cannot read. */
export function agentMark(agentsRead: boolean): string {
	return agentsRead ? "agent" : "agent, not reading yet";
}

/** What naming someone a reader lets them do, said before they are named. */
export function readerWarning(kind: CodeReaderEntry["kind"], offered: boolean): string {
	const sentence =
		kind === "agent"
			? "This agent will be able to read this repository's code and PRs from an MCP client."
			: "This person will be able to read this repository's code and PRs from an MCP client.";
	if (!offered) return `${sentence} This server does not offer reading code over MCP yet.`;
	if (kind === "agent")
		return `${sentence} Agents read only once agent access over MCP is offered.`;
	return sentence;
}

/**
 * "Readable over MCP" on a GitHub repository's page (AGT-324), for owners and admins: the switch
 * that opens the repository's code to readers, and the "Code readers" list. Shows nothing to
 * anyone else, in the demo, or for a repository MCP can never read.
 */
export function CodeReaders({ slug, repositoryId }: { slug: string; repositoryId: string }) {
	const id = useId();
	const [state, setState] = useState<CodeReadingState | null>(null);
	const [pending, setPending] = useState(false);
	const [choice, setChoice] = useState("");
	const [confirming, setConfirming] = useState<Omit<CodeReaderEntry, "grantedAt"> | null>(null);
	// A change was saved but the state after it could not be read: the controls would act on
	// what the page showed before, so only a retry is offered until it reads again.
	const [stale, setStale] = useState(false);

	const load = useCallback(async () => {
		setState(await getCodeReading({ data: { slug, repositoryId } }));
	}, [slug, repositoryId]);

	useEffect(() => {
		load().catch(() => setState(null));
	}, [load]);

	if (!state) return null;

	/** Reads the state again; false, with the controls hidden, when that fails. */
	async function refresh(): Promise<boolean> {
		try {
			await load();
			setStale(false);
			return true;
		} catch {
			setStale(true);
			return false;
		}
	}

	async function act(work: () => Promise<void>, done: string) {
		setPending(true);
		try {
			await work();
		} catch (error) {
			toast.error(message(error));
			setPending(false);
			return;
		}
		toast.success(done);
		await refresh();
		setPending(false);
	}

	async function retry() {
		setPending(true);
		if (!(await refresh())) toast.error("The page could not refresh");
		setPending(false);
	}

	if (stale) {
		return (
			<section aria-labelledby={`${id}-heading`} className="space-y-3">
				<h2 id={`${id}-heading`} className="text-sm font-medium">
					Readable over MCP
				</h2>
				<div role="alert" className="flex flex-wrap items-center justify-between gap-2">
					<p className="text-sm">Saved, but the page could not refresh.</p>
					<Button variant="outline" size="sm" disabled={pending} onClick={retry}>
						Retry
					</Button>
				</div>
			</section>
		);
	}

	const data = { slug, repositoryId };
	const chosen = state.candidates.find((entry) => entry.subject === choice) ?? null;

	return (
		<>
			<section aria-labelledby={`${id}-heading`} className="space-y-3">
				<h2 id={`${id}-heading`} className="text-sm font-medium">
					Readable over MCP
				</h2>
				<p className="text-sm text-muted-foreground">{readersIntro(AGENTS_READ_CODE)}</p>
				{!state.offered && (
					<p className="text-sm text-muted-foreground">
						This server does not offer reading code over MCP yet, so nobody reads it until it does.
					</p>
				)}
				{state.open ? (
					<div className="space-y-3">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<p className="text-sm">
								Open
								{state.openedAt !== null && (
									<>
										{" "}
										since <DateTime at={state.openedAt} />
										{state.openedBy && `, by ${state.openedBy}`}
									</>
								)}
							</p>
							<Button
								variant="outline"
								size="sm"
								disabled={pending}
								onClick={() =>
									act(async () => {
										await closeRepositoryCode({ data });
									}, "Closed, and every reader removed")
								}
							>
								Close
							</Button>
						</div>
						<h3 className="text-sm font-medium">Code readers · {state.readers.length}</h3>
						{state.readers.length === 0 ? (
							<p className="text-sm text-muted-foreground">Nobody reads it yet.</p>
						) : (
							<ul className="divide-y rounded-lg border">
								{state.readers.map((reader) => (
									<li
										key={reader.subject}
										className="flex items-center justify-between gap-2 p-3 text-sm"
									>
										<span className="min-w-0 truncate">
											{reader.name}
											<span className="text-muted-foreground">
												{reader.kind === "agent" ? ` · ${agentMark(AGENTS_READ_CODE)}` : ""} · since{" "}
												<DateTime at={reader.grantedAt} />
											</span>
										</span>
										<Button
											variant="ghost"
											size="sm"
											aria-label={`Remove: ${reader.name}${reader.kind === "agent" ? ", an agent" : ""}`}
											disabled={pending}
											onClick={() =>
												act(async () => {
													await removeCodeReader({ data: { ...data, subject: reader.subject } });
												}, `${reader.name} no longer reads it`)
											}
										>
											Remove
										</Button>
									</li>
								))}
							</ul>
						)}
						{state.mayShare && state.candidates.length > 0 && (
							<div className="flex gap-2">
								<label htmlFor={`${id}-reader`} className="sr-only">
									Member or agent
								</label>
								<select
									id={`${id}-reader`}
									className={cn(SELECT_CLASS, "w-auto min-w-0 flex-1")}
									value={choice}
									onChange={(event) => setChoice(event.target.value)}
								>
									<option value="">Choose a member or agent</option>
									{state.candidates.map((entry) => (
										<option key={entry.subject} value={entry.subject}>
											{entry.kind === "agent"
												? `${entry.name} (${agentMark(AGENTS_READ_CODE)})`
												: entry.name}
										</option>
									))}
								</select>
								<Button
									size="sm"
									disabled={pending || !chosen}
									onClick={() => setConfirming(chosen)}
								>
									Name reader
								</Button>
							</div>
						)}
					</div>
				) : (
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p className="text-sm">Closed: nobody reads its code over MCP.</p>
						<Button
							variant="outline"
							size="sm"
							disabled={pending || !state.mayShare}
							onClick={() =>
								act(async () => {
									await openRepositoryCode({ data });
								}, "Opened; now name its readers")
							}
						>
							Open
						</Button>
					</div>
				)}
				<Dialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>Name {confirming?.name} a reader?</DialogTitle>
							<DialogDescription>
								{confirming && readerWarning(confirming.kind, state.offered)}
							</DialogDescription>
						</DialogHeader>
						<DialogFooter>
							<Button variant="ghost" onClick={() => setConfirming(null)}>
								Cancel
							</Button>
							<Button
								disabled={pending}
								onClick={() => {
									const reader = confirming;
									setConfirming(null);
									if (!reader) return;
									setChoice("");
									void act(async () => {
										await addCodeReader({ data: { ...data, subject: reader.subject } });
									}, `${reader.name} is named a reader`);
								}}
							>
								Name reader
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			</section>
			{/* Behind the switch of the code tools: a server that does not offer them shows no list. */}
			{state.offered && <CodeReads slug={slug} repositoryId={repositoryId} />}
		</>
	);
}
