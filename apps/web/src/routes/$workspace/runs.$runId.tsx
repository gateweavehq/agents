import {
	canSaveEvaluationDraft,
	type EvaluationDraft,
	type EvaluationExpectationStatus,
	type EvaluationSetupBlock,
	type EvaluationSetupPreview,
	MODEL_PROVIDER_NAMES,
	RELEASE_SCRIPT_PROVIDER,
	type RunSpan,
	sandboxCost,
	type TeamEdgeKind,
} from "@gateweave/agents-model";
import { Subagent, Tool } from "@gateweave/ui";
import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import type { UIMessage } from "ai";
import { GitPullRequestArrow, MessagesSquare, RotateCcw, Webhook } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Transcript } from "#/components/chat/conversation-view";
import { CheckStartNote } from "#/components/runs/check-start";
import { EvaluationIntro } from "#/components/runs/evaluation-intro";
import {
	noCostText,
	RunDuration,
	RunStatusBadge,
	SandboxCost,
	TotalCost,
	tokensUsed,
} from "#/components/runs/run-labels";
import { RunTrace } from "#/components/runs/run-trace";
import { SavedCaseRuns } from "#/components/runs/saved-case";
import { DateTime } from "#/components/time";
import { Button } from "#/components/ui/button";
import { Input } from "#/components/ui/input";
import { useWorkspace } from "#/components/workspace/context";
import { Notice } from "#/components/workspace/notice";
import { readExpectedEvaluationFile } from "#/lib/evaluation-file";
import { pressKeys } from "#/lib/press-keys";
import { useRefreshWhile } from "#/lib/refresh";
import {
	getRun,
	type RunEntry,
	replayRun,
	setRunEvaluationDraft,
	setRunEvaluationExpectation,
	verifyRunEvaluationOutcome,
} from "#/lib/runs";
import { useDocumentTitle } from "#/lib/title";
import { toolLine } from "#/lib/tool-line";
import { edgeCallTitle, MEMBER_GONE } from "#/lib/trace-text";
import { formatBytes, formatCost, formatDuration, formatTokens } from "#/lib/usage";
import { cn } from "#/lib/utils";

export const Route = createFileRoute("/$workspace/runs/$runId")({
	loader: ({ params }) => getRun({ data: { slug: params.workspace, runId: params.runId } }),
	component: RunPage,
});

function RunPage() {
	const { slug } = useWorkspace();
	const data = Route.useLoaderData();
	const navigate = useNavigate();
	// One key for one press of "Replay from here", kept until its answer came.
	const [presses] = useState(pressKeys);
	const router = useRouter();
	useDocumentTitle(data ? `Run of ${data.run.agentName}` : "Run");
	// Runs it led to may go on after it, as a report's does.
	useRefreshWhile(
		data?.run.status === "running" ||
			(data?.run.total.running ?? 0) > 0 ||
			(data?.savedCase?.runs.some((each) => each.status === "running") ?? false),
	);

	async function replay(step: number) {
		if (!data) return;
		const press = `${data.run.id}:${step}`;
		try {
			const { runId } = await replayRun({
				data: { slug, runId: data.run.id, step, pressKey: presses.keyOf(press) },
			});
			presses.answered(press);
			toast.success("The replay started");
			await navigate({ to: "/$workspace/runs/$runId", params: { workspace: slug, runId } });
		} catch (failure) {
			toast.error(failure instanceof Error ? failure.message : "Something went wrong");
		}
	}

	if (!data) return <Notice title="Run not found" />;
	const { run, trace, nested, conversation, transcript, replayable, replays } = data;

	return (
		<div className="mx-auto max-w-4xl space-y-8 px-4 py-10 sm:px-6">
			<header className="flex flex-wrap items-start justify-between gap-4">
				<div className="min-w-0 space-y-2">
					<div className="flex flex-wrap items-center gap-2">
						<h1 className="text-xl font-semibold tracking-tight">{run.agentName}</h1>
						<RunStatusBadge status={run.status} />
					</div>
					{run.checkStart ? (
						<>
							<CheckStartNote start={run.checkStart} className="text-sm text-muted-foreground" />
							<p className="text-sm text-muted-foreground">
								Started on <DateTime at={run.startedAt} />
							</p>
						</>
					) : (
						<p className="flex items-center gap-1.5 text-sm text-muted-foreground">
							{run.triggerId !== null && <Webhook aria-hidden className="size-3.5 shrink-0" />}
							Started by {run.startedByName} on <DateTime at={run.startedAt} />
						</p>
					)}
					{run.pullRequest && (
						<p className="flex items-center gap-1.5 text-sm text-muted-foreground">
							<GitPullRequestArrow aria-hidden className="size-3.5 shrink-0" />
							Proposed its work in{" "}
							<a
								href={run.pullRequest.url}
								target="_blank"
								rel="noreferrer"
								className="font-medium text-foreground underline-offset-4 hover:underline"
							>
								{run.pullRequest.repository}#{run.pullRequest.number}
							</a>
						</p>
					)}
					{run.replayOf && (
						<p className="flex items-center gap-1.5 text-sm text-muted-foreground">
							<RotateCcw aria-hidden className="size-3.5 shrink-0" />
							Replays{" "}
							<Link
								to="/$workspace/runs/$runId"
								params={{ workspace: slug, runId: run.replayOf }}
								className="underline underline-offset-4 hover:text-foreground"
							>
								an earlier run
							</Link>{" "}
							from one of its steps, with the agent as it is now
						</p>
					)}
					{run.parentRunId && run.edge && (
						<p className="text-sm text-muted-foreground">
							{EDGE_REACHED[run.edge]}{" "}
							<Link
								to="/$workspace/runs/$runId"
								params={{ workspace: slug, runId: run.parentRunId }}
								className="underline underline-offset-4 hover:text-foreground"
							>
								another run
							</Link>{" "}
							in a team
						</p>
					)}
				</div>
				{conversation && (
					<Button asChild size="sm" variant="outline">
						<Link
							to="/$workspace/chat/$conversationId"
							params={{ workspace: slug, conversationId: conversation }}
						>
							<MessagesSquare />
							Open the conversation
						</Link>
					</Button>
				)}
			</header>
			{run.error && (
				<p
					className={cn(
						"whitespace-pre-wrap break-words rounded-lg border p-3 text-sm",
						run.status === "step-limit"
							? "border-amber-500/40 bg-amber-500/5 text-amber-700 dark:text-amber-400"
							: "border-destructive/40 bg-destructive/5 text-destructive",
					)}
				>
					{run.error}
				</p>
			)}
			{run.reportUndelivered && (
				<p className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
					A report about this run did not reach Track, so its issue may not show how it ended.
				</p>
			)}
			<Summary run={run} />
			{data.evaluationDraft !== undefined && (
				<EvaluationDraftControl
					key={run.id}
					slug={slug}
					run={run}
					draft={data.evaluationDraft}
					setup={data.evaluationSetup}
					expectation={data.evaluationExpectation}
				/>
			)}
			{data.savedCase && (
				<SavedCaseRuns
					key={`case-${run.id}`}
					slug={slug}
					runId={run.id}
					savedCase={data.savedCase}
					onChange={() =>
						router.invalidate({ filter: (match) => match.routeId === Route.id, sync: true })
					}
				/>
			)}
			{run.total.runs > 1 && (
				<p className="text-sm text-muted-foreground">
					With the {run.total.runs === 2 ? "run" : `${run.total.runs - 1} runs`} it led to over its
					team's edges: {tokensUsed(run.total)} ·{" "}
					<span className="text-foreground">
						<TotalCost total={run.total} />
					</span>
					<SandboxCost total={run.total} />
				</p>
			)}
			<section className="space-y-3">
				<h2 className="text-sm font-medium">Trace</h2>
				<Trace
					run={run}
					trace={trace}
					nested={nested}
					onReplay={replayable ? (step) => replay(step) : undefined}
				/>
				{replayable && (
					<p className="text-xs text-muted-foreground">
						Replay a model request to see how the agent, as it is now, answers from there: a new
						conversation of yours gets this one up to that request.
					</p>
				)}
			</section>
			{replays.length > 0 && (
				<section className="space-y-2">
					<h2 className="text-sm font-medium">Replays</h2>
					<ul className="divide-y rounded-lg border">
						{replays.map((each) => (
							<li key={each.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
								<RunStatusBadge status={each.status} />
								<Link
									to="/$workspace/runs/$runId"
									params={{ workspace: slug, runId: each.id }}
									className="underline underline-offset-4"
								>
									<DateTime at={each.startedAt} />
								</Link>
								<span className="text-muted-foreground">
									{each.model} · {tokensUsed(each.total)}
								</span>
							</li>
						))}
					</ul>
				</section>
			)}
			{transcript !== null && (
				<TriggerTranscript transcript={transcript} run={run} nested={nested} />
			)}
		</div>
	);
}

const evaluationOutcomeText: Record<"pass" | "fail" | "invalid" | "blocked", string> = {
	pass: "The recorded pull-request result matches the expected file.",
	fail: "The recorded pull-request result does not match the expected file.",
	invalid: "The recorded pull-request result is outside the verifier's file boundary.",
	blocked: "The recorded pull-request result cannot be verified right now.",
};

const evaluationSetupReason: Record<EvaluationSetupBlock, string> = {
	historical: "This run predates evaluation setup capture.",
	"unsupported-turn": "This kind of run is outside the supported evaluation profile.",
	"not-first-turn": "Only the first admitted turn in a fresh conversation can supply a setup.",
	"stand-in": "The run used a scripted model.",
	"sandbox-repository-required": "The run needs a repository in a Gateweave sandbox.",
	"mutable-memory": "The agent had memory enabled.",
	"environment-set": "The agent had an environment set configured.",
	"configured-mcp": "The agent had an MCP server configured.",
	"target-override": "The agent had a tool target override configured.",
	"instructions-unavailable": "The immutable instruction version is missing or incomplete.",
	"definition-changed": "The agent definition or repository changed while the run was starting.",
	"capture-unavailable": "The run could not capture its setup.",
	"policy-mismatch": "The recorded tool or runner policy is unsupported.",
	"checkout-missing": "The run has no trusted clean starting checkout.",
	"checkout-mismatch": "The starting checkout belongs to a different repository.",
	"conversation-removed": "The run's conversation was deleted.",
};

function EvaluationDraftControl({
	slug,
	run,
	draft,
	setup,
	expectation,
}: {
	slug: string;
	run: RunEntry;
	draft: EvaluationDraft | null;
	setup?: EvaluationSetupPreview;
	expectation?: EvaluationExpectationStatus;
}) {
	const router = useRouter();
	const [pending, setPending] = useState(false);
	const [outcome, setOutcome] = useState<"pass" | "fail" | "invalid" | "blocked" | null>(null);
	const filePath = useRef<HTMLInputElement>(null);
	const expectedFile = useRef<HTMLInputElement>(null);
	const isSaved = draft !== null;
	const eligible = canSaveEvaluationDraft({
		parentRunId: run.parentRunId,
		status: run.status,
		hasPullRequest: run.pullRequest !== null,
	});
	if (!isSaved && !eligible) return null;
	const refresh = () =>
		router.invalidate({ filter: (match) => match.routeId === Route.id, sync: true });

	async function toggle() {
		setPending(true);
		setOutcome(null);
		try {
			const updated = await setRunEvaluationDraft({
				data: { slug, runId: run.id, saved: !isSaved },
			});
			await refresh();
			toast.success(updated ? "Evaluation draft saved" : "Evaluation draft removed");
		} catch (failure) {
			toast.error(failure instanceof Error ? failure.message : "Something went wrong");
		} finally {
			setPending(false);
		}
	}

	async function configure(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const path = filePath.current?.value;
		const file = expectedFile.current?.files?.[0];
		if (pending || !expectation?.editRevision || !path || !file) return;
		const form = event.currentTarget;
		setPending(true);
		setOutcome(null);
		try {
			const expected = await readExpectedEvaluationFile(file);
			await setRunEvaluationExpectation({
				data: {
					slug,
					runId: run.id,
					editRevision: expectation.editRevision,
					path,
					expected,
				},
			});
			form.reset();
			await refresh();
			toast.success("Expected edit saved");
		} catch (failure) {
			toast.error(failure instanceof Error ? failure.message : "Something went wrong");
		} finally {
			setPending(false);
		}
	}

	async function verify() {
		if (pending || !expectation?.editRevision) return;
		setPending(true);
		try {
			const result = await verifyRunEvaluationOutcome({
				data: { slug, runId: run.id, editRevision: expectation.editRevision },
			});
			setOutcome(result.status);
		} catch (failure) {
			setOutcome(null);
			toast.error(failure instanceof Error ? failure.message : "Something went wrong");
		} finally {
			setPending(false);
		}
	}

	return (
		<section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4">
			<div className="space-y-1">
				<h2 className="text-sm font-medium">
					{isSaved ? "Evaluation draft saved" : "Evaluation draft"}
				</h2>
				<p className="text-xs text-muted-foreground">
					{isSaved
						? expectation?.configured
							? "Configured / awaiting evaluation"
							: "Fixture and verifier pending."
						: "Nothing is saved for this run yet."}
				</p>
			</div>
			{!isSaved && <EvaluationIntro />}
			{isSaved && setup?.status === "blocked" && (
				<p className="w-full text-sm text-muted-foreground">
					{evaluationSetupReason[setup.reason]}
				</p>
			)}
			{isSaved && setup?.status === "pinnable" && (
				<dl className="grid w-full gap-1 break-all text-sm sm:grid-cols-[auto_1fr] sm:gap-x-4">
					<dt>Starting commit</dt>
					<dd className="font-mono">{setup.startingRevision.commit}</dd>
					<dt>Engine and model</dt>
					<dd>
						{setup.manifest.engine} · {MODEL_PROVIDER_NAMES[setup.manifest.provider]} ·{" "}
						{setup.manifest.model}
					</dd>
					<dt>Instruction version</dt>
					<dd>
						{setup.manifest.instructions.assetId} · v{setup.manifest.instructions.version}
					</dd>
					<dt>Tool policy</dt>
					<dd>{setup.manifest.toolPolicy}</dd>
					<dt>Runner policy</dt>
					<dd>{setup.manifest.runnerPolicy}</dd>
					<dt>Setup digest</dt>
					<dd className="font-mono">{setup.manifest.digest}</dd>
				</dl>
			)}
			{isSaved && expectation && !expectation.editRevision && (
				<p className="w-full text-sm text-muted-foreground">
					Restore access to the repository and its GitHub connection to edit the expected result.
				</p>
			)}
			{isSaved && expectation?.editRevision && (
				<form
					key={expectation.editRevision}
					method="post"
					onSubmit={configure}
					aria-describedby="evaluation-file-requirements"
					className="w-full space-y-3"
				>
					<p id="evaluation-file-requirements" className="text-sm text-muted-foreground">
						Choose a readable regular UTF-8 file up to 64 KiB from the starting checkout. Upload
						different UTF-8 content up to 64 KiB. Repository checkout size may limit verification.
					</p>
					<label htmlFor="evaluation-file-path" className="block space-y-1 text-sm">
						<span>Repository file path</span>
						<Input
							id="evaluation-file-path"
							ref={filePath}
							required
							maxLength={4096}
							disabled={pending}
						/>
					</label>
					<label htmlFor="evaluation-expected-file" className="block space-y-1 text-sm">
						<span>Expected result file</span>
						<Input
							id="evaluation-expected-file"
							ref={expectedFile}
							type="file"
							required
							disabled={pending}
						/>
					</label>
					<Button type="submit" size="sm" disabled={pending}>
						{expectation.configured ? "Replace expected edit" : "Save expected edit"}
					</Button>
				</form>
			)}
			{isSaved &&
				expectation?.configured &&
				expectation.editRevision &&
				run.pullRequest?.head &&
				/^[0-9a-f]{40}$/.test(run.pullRequest.head) && (
					<div className="w-full space-y-2">
						<Button type="button" size="sm" variant="outline" disabled={pending} onClick={verify}>
							Verify recorded result
						</Button>
						{outcome && (
							<p className="text-sm text-muted-foreground">{evaluationOutcomeText[outcome]}</p>
						)}
					</div>
				)}
			<Button size="sm" variant="outline" disabled={pending} onClick={toggle}>
				{isSaved ? "Remove evaluation draft" : "Save as evaluation draft"}
			</Button>
		</section>
	);
}

/**
 * The conversation of a trigger's run: the message its delivery made and the agent's answer. No
 * person had it, so it is read here instead of in Chat.
 */
function TriggerTranscript({
	transcript,
	run,
	nested,
}: {
	transcript: string;
	run: RunEntry;
	nested: RunEntry[];
}) {
	// Our own server wrote it, from the conversation's stored messages.
	const messages = useMemo(() => JSON.parse(transcript) as UIMessage[], [transcript]);
	// The members its team's lead called, to show each call by the member it went to.
	const members = useMemo(
		() => (run.teamPath === null ? null : [...new Set(nested.map((each) => each.agentName))]),
		[run.teamPath, nested],
	);
	return (
		<section aria-labelledby="conversation-heading" className="min-w-0 space-y-3">
			<h2 id="conversation-heading" className="text-sm font-medium">
				Conversation
			</h2>
			{messages.length === 0 ? (
				<p className="rounded-lg border p-6 text-sm text-muted-foreground">
					Nothing was said: the run ended before its first message was kept.
				</p>
			) : (
				<div className="min-w-0 rounded-lg border p-4">
					<Transcript
						messages={messages}
						agentName={run.agentName}
						members={members}
						triggerName={run.triggerName}
					/>
				</div>
			)}
		</section>
	);
}

function Summary({ run }: { run: RunEntry }) {
	const items: { label: string; value: ReactNode }[] = [
		{ label: "Duration", value: <RunDuration run={run} /> },
		{ label: "Model requests", value: run.steps },
		{
			label: "Input tokens",
			value: (
				<>
					{formatTokens(run.inputTokens)}
					{run.cachedInputTokens > 0 && (
						<span className="ml-1.5 text-xs font-normal text-muted-foreground">
							{formatTokens(run.cachedInputTokens)} cached
						</span>
					)}
				</>
			),
		},
		{ label: "Output tokens", value: formatTokens(run.outputTokens) },
		{
			label: "Estimated cost",
			value:
				run.cost === null ? (
					<span className="text-sm font-normal text-muted-foreground">
						{noCostText(run.status)}
					</span>
				) : (
					formatCost(run.cost)
				),
		},
		...(run.sandboxSeconds === null
			? []
			: [
					{
						label: "Sandbox",
						value: (
							<>
								{formatDuration(run.sandboxSeconds * 1000)}
								<span className="ml-1.5 text-xs font-normal text-muted-foreground">
									{formatCost(sandboxCost(run.sandboxSeconds))}
								</span>
							</>
						),
					},
				]),
		{
			label:
				run.provider === RELEASE_SCRIPT_PROVIDER
					? "Release script"
					: MODEL_PROVIDER_NAMES[run.provider],
			value: <span className="font-mono text-sm font-normal">{run.model}</span>,
		},
	];
	return (
		<dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
			{items.map(({ label, value }) => (
				<div key={label} className="min-w-0 rounded-lg border p-4">
					<dt className="text-xs text-muted-foreground">{label}</dt>
					<dd className="mt-1 truncate text-lg font-semibold tabular-nums">{value}</dd>
				</div>
			))}
		</dl>
	);
}

/** Why a model request ended, in words. */
const FINISH_REASONS: Record<string, string> = {
	stop: "Answered",
	"tool-calls": "Called tools",
	length: "Reached its output limit",
	"content-filter": "Stopped by the provider's filter",
	error: "Failed",
	other: "Stopped",
};

/** How a nested run was reached, before a link to the run that reached it. */
const EDGE_REACHED: Record<TeamEdgeKind, string> = {
	delegate: "Delegated to by",
	ask: "Asked by",
	report: "Reported to by",
};

const SPAN_COLORS: Record<RunSpan["status"], string> = {
	running: "bg-sky-500",
	ok: "bg-emerald-500",
	error: "bg-destructive",
	would_refuse: "bg-amber-500",
	refused: "bg-destructive",
};

function Trace({
	run,
	trace,
	nested,
	onReplay,
}: {
	run: RunEntry;
	trace: RunSpan[] | null;
	nested: RunEntry[];
	/** Replays the run from a model request; only on a run the viewer may replay. */
	onReplay?: (step: number) => Promise<void>;
}) {
	return (
		<RunTrace trace={trace}>
			{trace && <Timeline run={run} trace={trace} nested={nested} onReplay={onReplay} />}
		</RunTrace>
	);
}

/**
 * Each span on one time axis, from the start of the run to its end: connecting to the agent's MCP
 * servers, each model request, and the tools each request called and the edges it took, under it.
 * Each edge it took shows the run it started, which opens to that run's own trace.
 */
function Timeline({
	run,
	trace,
	nested,
	onReplay,
}: {
	run: RunEntry;
	trace: RunSpan[];
	nested: RunEntry[];
	onReplay?: (step: number) => Promise<void>;
}) {
	const [replaying, setReplaying] = useState<number | null>(null);
	const end = Math.max(
		run.endedAt ?? (run.status === "running" ? Date.now() : run.startedAt),
		...trace.map((span) => span.endedAt ?? span.startedAt),
	);
	const total = Math.max(1, end - run.startedAt);
	const percent = (time: number) => ((time - run.startedAt) / total) * 100;

	return (
		<ol className="divide-y rounded-lg border">
			{trace.map((span) => {
				const spanEnd = span.endedAt ?? end;
				const { title, meta, details } = describeSpan(span, spanEnd, nested);
				return (
					<li
						key={span.id}
						className={cn(
							"space-y-2 p-3",
							(span.kind === "tool" || span.kind === "edge") && "pl-8",
						)}
					>
						<div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
							<span className="min-w-0 text-sm">{title}</span>
							<span className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
								{/* A span still open is timed by the clock, as RunDuration is. */}
								<span suppressHydrationWarning>{meta}</span>
								{onReplay && span.kind === "model" && (
									<Button
										size="sm"
										variant="ghost"
										className="h-6 px-2 text-xs"
										disabled={replaying !== null}
										onClick={async () => {
											setReplaying(span.step);
											try {
												await onReplay(span.step);
											} finally {
												setReplaying(null);
											}
										}}
									>
										<RotateCcw aria-hidden />
										{replaying === span.step ? "Replaying…" : "Replay from here"}
									</Button>
								)}
							</span>
						</div>
						<div className="relative h-2 overflow-hidden rounded-full bg-muted">
							<div
								className={cn("absolute inset-y-0 rounded-full", SPAN_COLORS[span.status])}
								style={{
									left: `${percent(span.startedAt)}%`,
									width: `${Math.max(0.5, percent(spanEnd) - percent(span.startedAt))}%`,
								}}
							/>
						</div>
						{details.length > 0 && (
							<p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
								{details.map((detail, index) => (
									// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of facts, in order
									<span key={index}>{detail}</span>
								))}
							</p>
						)}
						{span.error && <p className="break-words text-xs text-destructive">{span.error}</p>}
						{span.kind === "edge" && span.childRunId && (
							<NestedRun
								id={span.childRunId}
								run={nested.find((each) => each.id === span.childRunId) ?? null}
							/>
						)}
					</li>
				);
			})}
		</ol>
	);
}

/** What a span's row says: its title, a line of numbers, and any facts below the bar. */
function describeSpan(
	span: RunSpan,
	spanEnd: number,
	nested: RunEntry[],
): { title: ReactNode; meta: string; details: ReactNode[] } {
	const duration = formatDuration(spanEnd - span.startedAt);
	switch (span.kind) {
		case "edge": {
			const { call, member } = edgeCallTitle(span, nested);
			return {
				title: (
					<>
						{call} {member === null ? MEMBER_GONE : <span className="font-medium">{member}</span>}
					</>
				),
				meta: duration,
				details: span.target ? [`Target rule (${span.target.kind}): ${span.target.host}`] : [],
			};
		}
		case "connect":
			return {
				title: (
					<>
						Connect to <span className="font-medium">{span.server}</span>
					</>
				),
				// A server left out for a missing variable was never asked, so it took no time.
				meta:
					span.status === "error" && span.endedAt === span.startedAt
						? "Left out"
						: span.tools === null
							? duration
							: `${duration} · ${span.tools === 1 ? "1 tool" : `${span.tools} tools`}${
									span.definitionBytes
										? ` · ${formatBytes(span.definitionBytes)} of definitions`
										: ""
								}`,
				details: [],
			};
		case "tool":
			return {
				title: <Tool server={span.server} tool={span.tool} {...toolLine(span)} />,
				meta: [
					duration,
					`${formatBytes(span.inputBytes)} in`,
					span.outputBytes !== null && `${formatBytes(span.outputBytes)} out`,
				]
					.filter(Boolean)
					.join(" · "),
				details: span.target ? [`Target rule (${span.target.kind}): ${span.target.host}`] : [],
			};
		case "model":
			return {
				title: (
					<>
						Model request {span.step + 1}
						<span className="ml-2 font-mono text-xs text-muted-foreground">{span.model}</span>
					</>
				),
				meta: [
					duration,
					`${formatTokens(span.inputTokens)} in`,
					`${formatTokens(span.outputTokens)} out`,
					span.cost !== null && formatCost(span.cost),
				]
					.filter(Boolean)
					.join(" · "),
				details: [
					span.firstTokenMs !== null && `First token after ${formatDuration(span.firstTokenMs)}`,
					span.finishReason && (FINISH_REASONS[span.finishReason] ?? span.finishReason),
					span.gatewayLogId && (
						<>
							AI Gateway log <span className="font-mono">{span.gatewayLogId}</span>
						</>
					),
				].filter(Boolean),
			};
	}
}

/**
 * A run an edge started, inside its caller's trace: what it did and used, all the runs under it
 * counted, and its own trace when opened, fetched then. A refresh of the page while it goes keeps
 * the open trace in step.
 */
function NestedRun({ id, run }: { id: string; run: RunEntry | null }) {
	const { slug } = useWorkspace();
	const [open, setOpen] = useState(false);
	const [detail, setDetail] = useState<Awaited<ReturnType<typeof getRun>>>(null);
	const [failed, setFailed] = useState(false);
	const status = run?.status;
	const running = run?.total.running;

	// biome-ignore lint/correctness/useExhaustiveDependencies: fetches again as the run goes on.
	useEffect(() => {
		if (!open) return;
		let live = true;
		getRun({ data: { slug, runId: id } })
			.then((fetched) => {
				if (!live) return;
				setDetail(fetched);
				setFailed(fetched === null);
			})
			.catch(() => {
				if (live) setFailed(true);
			});
		return () => {
			live = false;
		};
	}, [open, slug, id, status, running]);

	const link = (
		<Link
			to="/$workspace/runs/$runId"
			params={{ workspace: slug, runId: id }}
			className="underline underline-offset-4 hover:text-foreground"
		>
			Open its run
		</Link>
	);
	if (!run) return <p className="text-xs text-muted-foreground">{link}</p>;

	return (
		<div className="rounded-md border bg-muted/20 p-2">
			<Subagent
				name={run.agentName}
				open={open}
				onOpenChange={setOpen}
				aside={
					<>
						<RunStatusBadge status={run.status} />
						<span className="text-muted-foreground tabular-nums">
							<RunDuration run={run} /> · {tokensUsed(run.total)}
							{run.total.runs > 1 && ` · with ${run.total.runs - 1} under it`}
						</span>
						<span className="tabular-nums">
							<TotalCost total={run.total} />
							<SandboxCost total={run.total} />
						</span>
						<span className="text-muted-foreground">{link}</span>
					</>
				}
			>
				{detail ? (
					<Trace run={detail.run} trace={detail.trace} nested={detail.nested} />
				) : (
					<p className="px-1.5 text-xs text-muted-foreground">
						{failed ? "Its trace could not be read." : "Loading its trace…"}
					</p>
				)}
			</Subagent>
		</div>
	);
}
