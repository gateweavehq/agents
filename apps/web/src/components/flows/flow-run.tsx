import type { FlowRunStep, FlowStep } from "@gateweave/agents-model";
import { Link } from "@tanstack/react-router";
import {
	Check,
	Circle,
	CircleDot,
	CircleSlash,
	Hourglass,
	LoaderCircle,
	Minus,
	X,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DateTime } from "#/components/time";
import { Button } from "#/components/ui/button";
import { type FlowChoices, nameOfChoice, STEP_KINDS, spanText, stepName } from "#/lib/flow-form";
import type { FlowApprovalView, FlowRunPage } from "#/lib/flows";
import { formatDuration } from "#/lib/usage";
import { cn } from "#/lib/utils";
import { FlowStateBadge } from "./flow-labels";

const ICONS: Record<FlowRunStep["state"], { icon: typeof Check; className: string }> = {
	pending: { icon: Circle, className: "text-muted-foreground" },
	running: { icon: LoaderCircle, className: "text-sky-600 motion-safe:animate-spin" },
	waiting: { icon: Hourglass, className: "text-amber-600 dark:text-amber-500" },
	succeeded: { icon: Check, className: "text-emerald-600 dark:text-emerald-500" },
	failed: { icon: X, className: "text-destructive" },
	stopped: { icon: CircleSlash, className: "text-muted-foreground" },
	skipped: { icon: Minus, className: "text-muted-foreground" },
};

const WHO = { admin: "an owner or admin", member: "any member" };

/** A run's steps in order, each with where it stands, when, and what came of it. */
export function FlowRunSteps({
	slug,
	data: { run, approvals, everything, agentRuns },
}: {
	slug: string;
	data: FlowRunPage;
}) {
	return (
		<ol className="divide-y rounded-lg border">
			{run.definition.steps.map((step, index) => {
				const at = run.steps.find(({ stepId }) => stepId === step.id);
				const state = at?.state ?? "pending";
				const { icon: Icon, className } = ICONS[state];
				const approval = approvals.find(({ stepId }) => stepId === step.id);
				return (
					<li key={step.id} className="flex gap-3 p-3">
						<Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", className)} />
						<div className="min-w-0 flex-1 space-y-2">
							<div className="flex items-start justify-between gap-3">
								<div className="min-w-0">
									<h3 className="text-sm font-medium break-words">
										{index + 1}. {stepName(step)}
									</h3>
									<p className="text-xs text-muted-foreground">
										{step.name && `${STEP_KINDS[step.kind].label}`}
										{at?.startedAt && (
											<>
												{step.name && " · "}
												<DateTime at={at.startedAt} />
												{at.endedAt && ` · ${formatDuration(at.endedAt - at.startedAt)}`}
											</>
										)}
									</p>
								</div>
								<FlowStateBadge state={state} still />
							</div>
							{step.kind === "wait" && at?.startedAt && state === "waiting" && (
								<p className="text-sm text-muted-foreground">
									Waits {spanText(step.seconds)}, until{" "}
									<DateTime at={at.startedAt + step.seconds * 1000} />
								</p>
							)}
							{step.kind === "approval" && state === "waiting" && (
								<p className="text-sm text-muted-foreground">
									Waits for {WHO[step.approver]} to answer
								</p>
							)}
							{approval?.decidedAt && (
								<p className="text-sm text-muted-foreground">
									{approval.state === "approved" ? "Approved" : "Refused"} by{" "}
									{approval.decidedByName} on <DateTime at={approval.decidedAt} />
								</p>
							)}
							{at?.error && !approval?.decidedAt && (
								<p
									className={cn(
										"text-sm break-words whitespace-pre-wrap",
										state === "failed" ? "text-destructive" : "text-muted-foreground",
									)}
								>
									{at.error}
								</p>
							)}
							{at?.result && step.kind !== "approval" && (
								<StepResult slug={slug} step={step} result={at.result} agentRuns={agentRuns} />
							)}
							{everything ? null : state === "succeeded" && step.kind !== "approval" ? (
								<p className="text-xs text-muted-foreground">
									What it gave is shown to owners, admins and whoever started the run.
								</p>
							) : null}
						</div>
					</li>
				);
			})}
		</ol>
	);
}

/** What a step gave, as a person reads it: always text, never markup or a link of its own. */
export function resultOf(kind: FlowStep["kind"], result: string): { text: string; runId?: string } {
	let read: unknown;
	try {
		read = JSON.parse(result);
	} catch {
		return { text: result };
	}
	if (typeof read !== "object" || read === null) return { text: result };
	// A condition's and a wait's state says all there is to say.
	if (kind === "condition" || kind === "wait") return { text: "" };
	const { text, runId, key, status, body } = read as Record<string, unknown>;
	if (kind === "agent") {
		return {
			text: typeof text === "string" ? text : "",
			...(typeof runId === "string" && { runId }),
		};
	}
	if ((kind === "create_issue" || kind === "update_issue") && typeof key === "string") {
		return { text: key };
	}
	if (kind === "http" && typeof status === "number") {
		const answer = typeof body === "string" ? body : JSON.stringify(body ?? "", null, 2);
		return { text: `Answered ${status}${answer ? `\n\n${answer}` : ""}` };
	}

	return { text: JSON.stringify(read, null, 2) };
}

function StepResult({
	slug,
	step,
	result,
	agentRuns,
}: {
	slug: string;
	step: FlowStep;
	result: string;
	agentRuns: boolean;
}) {
	const { text, runId } = resultOf(step.kind, result);
	return (
		<>
			{text &&
				(text.length > 200 || text.includes("\n") ? (
					<details className="text-sm">
						<summary className="cursor-pointer text-muted-foreground hover:text-foreground">
							What it gave
						</summary>
						<Written className="mt-2">{text}</Written>
					</details>
				) : (
					<p className="text-sm break-words">{text}</p>
				))}
			{runId && agentRuns && (
				<Link
					to="/$workspace/runs/$runId"
					params={{ workspace: slug, runId }}
					className="inline-block text-sm underline underline-offset-4"
				>
					Open the agent's run
				</Link>
			)}
		</>
	);
}

/** A text from outside, as it is, in a box that scrolls. */
function Written({ className, children }: { className?: string; children: string }) {
	return (
		<section
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a long text is scrolled with the keyboard
			tabIndex={0}
			aria-label="Text"
			className={cn(
				"max-h-80 overflow-auto rounded-md border bg-muted/30 p-3 text-sm break-words whitespace-pre-wrap",
				className,
			)}
		>
			{children}
		</section>
	);
}

/** One step of an approval's action, as exactly what it sends. */
function actionFields(step: FlowStep, choices: FlowChoices): { label: string; text: string }[] {
	const named = nameOfChoice(choices, step);
	const fields = named ? [{ label: named.label, text: named.name }] : [];
	const add = (label: string, text: string | undefined) => {
		if (text) fields.push({ label, text });
	};
	switch (step.kind) {
		case "agent":
			add("Asked", step.prompt);
			break;
		case "http":
			add("Request", `${step.method} ${step.url}`);
			add(
				"Headers",
				step.headers
					.map(({ name, value }) =>
						typeof value === "string"
							? `${name}: ${value}`
							: `${name}: the secret ${value.secret.name}`,
					)
					.join("\n"),
			);
			add("Body", step.body);
			break;
		case "create_issue":
			add("Team", step.team);
			add("Title", step.title);
			add("Description", step.description);
			break;
		case "update_issue":
			add("Issue", step.issue);
			add("New status", step.status);
			add("Comment", step.comment);
			break;
		case "wait":
			add("Waits", spanText(step.seconds));
			break;
		case "condition":
			add(
				"Goes on if",
				[step.path, step.test.replace("_", " "), step.value && `"${step.value}"`]
					.filter(Boolean)
					.join(" "),
			);
			break;
	}
	return fields;
}

/**
 * What a run waits for, with everything an answer lets happen. The answer names the action shown
 * here, so the server refuses it when the action is another by then.
 */
export function FlowApprovalCard({
	approval,
	choices,
	onAnswer,
}: {
	approval: FlowApprovalView;
	choices: FlowChoices;
	onAnswer: (approve: boolean) => Promise<void>;
}) {
	const [pending, setPending] = useState(false);
	const { message, then } = approval.action;

	async function answer(approve: boolean) {
		setPending(true);
		try {
			await onAnswer(approve);
			toast.success(approve ? "Approved" : "Refused");
		} catch (failure) {
			toast.error(failure instanceof Error ? failure.message : "Something went wrong");
		} finally {
			setPending(false);
		}
	}

	return (
		<section
			aria-labelledby="approval"
			className="space-y-4 rounded-lg border border-amber-500/40 bg-amber-500/5 p-4"
		>
			<div className="space-y-1">
				<h2 id="approval" className="flex items-center gap-2 text-sm font-medium">
					<CircleDot aria-hidden className="size-4 text-amber-600 dark:text-amber-500" />
					This run waits for {approval.mayAnswer ? "your answer" : WHO[approval.approver]}
				</h2>
				<p className="text-xs text-muted-foreground">
					Until <DateTime at={approval.expiresAt} />. Without an answer by then, it stops.
				</p>
			</div>
			<Written className="bg-background">{message}</Written>
			<div className="space-y-2">
				<h3 className="text-sm font-medium">
					{then.length === 0 ? "Nothing follows it" : "What happens if it is approved"}
				</h3>
				{then.length > 0 && (
					<ol className="space-y-3">
						{then.map((step) => (
							<li key={step.id} className="rounded-md border bg-background p-3">
								<p className="text-sm font-medium">{stepName(step)}</p>
								<dl className="mt-2 grid gap-x-4 gap-y-0.5 text-sm sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-y-2">
									{actionFields(step, choices).map(({ label, text }) => (
										<div key={label} className="contents">
											<dt className="text-muted-foreground">{label}</dt>
											<dd className="min-w-0 max-sm:mb-2">
												{text.length > 300 || text.split("\n").length > 6 ? (
													<Written>{text}</Written>
												) : (
													<span className="break-words whitespace-pre-wrap">{text}</span>
												)}
											</dd>
										</div>
									))}
								</dl>
							</li>
						))}
					</ol>
				)}
			</div>
			{approval.mayAnswer ? (
				<div className="flex gap-2">
					<Button size="sm" disabled={pending} onClick={() => answer(true)}>
						Approve
					</Button>
					<Button size="sm" variant="outline" disabled={pending} onClick={() => answer(false)}>
						Refuse
					</Button>
				</div>
			) : (
				<p className="text-sm text-muted-foreground">
					Ask {WHO[approval.approver]} of this workspace to answer.
				</p>
			)}
		</section>
	);
}
