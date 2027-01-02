import {
	nextScheduledRun,
	scheduleProblem,
	TRIGGER_LIMITS,
	type TriggerDelivery,
	type TriggerDeliveryStatus,
	type TriggerSchedule,
	type TriggerTarget,
} from "@gateweave/agents-model";
import { Link, useRouter } from "@tanstack/react-router";
import { Clock, Copy, Ellipsis, GitPullRequest, Plus, Webhook } from "lucide-react";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { RelativeTime } from "#/components/time";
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
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { Textarea } from "#/components/ui/textarea";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { useWorkspace } from "#/components/workspace/context";
import { formatInZone } from "#/lib/dates";
import { pressKeys } from "#/lib/press-keys";
import {
	createMailTrigger,
	createTrigger,
	deleteTrigger,
	type MailReceiverMade,
	replaceTriggerSecret,
	type TriggerSecretShown,
	type TriggerView,
	updateTrigger,
} from "#/lib/triggers";
import { cn } from "#/lib/utils";

export function message(error: unknown) {
	return error instanceof Error ? error.message : "Something went wrong";
}

export async function copy(text: string, what: string) {
	try {
		await navigator.clipboard.writeText(text);
		toast.success(`${what} copied`);
	} catch {
		toast.error("Could not copy; select it and copy it yourself");
	}
}

/**
 * An agent's or a team's triggers, for owners and admins: each is a URL another service posts its
 * webhooks to, and every event it signs starts a run with the trigger's prompt, or a schedule that
 * starts runs on its own. A webhook's secret is shown once, when it is made or replaced.
 */
export function Triggers({
	target,
	targetName,
	triggers,
}: {
	target: TriggerTarget;
	targetName: string;
	triggers: TriggerView[];
}) {
	const { slug } = useWorkspace();
	const router = useRouter();
	const [creating, setCreating] = useState<"ordinary" | "mail" | null>(null);
	const [shown, setShown] = useState<TriggerSecretShown | MailReceiverMade | null>(null);
	// One key for one filled form, kept until its answer came.
	const [forms] = useState(pressKeys);

	return (
		<section aria-labelledby="triggers-heading" className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 id="triggers-heading" className="text-sm font-medium">
					{triggers.length === 0 ? "Triggers" : `Triggers · ${triggers.length}`}
				</h2>
				<div className="flex flex-wrap gap-2">
					{target.kind === "agent" && (
						<Button variant="outline" size="sm" onClick={() => setCreating("mail")}>
							Connect Mail
						</Button>
					)}
					<Button variant="outline" size="sm" onClick={() => setCreating("ordinary")}>
						<Plus />
						New trigger
					</Button>
				</div>
			</div>
			{triggers.length === 0 ? (
				<p className="rounded-lg border p-6 text-sm text-muted-foreground">
					No triggers: {targetName} answers only people in Chat. A trigger gives another service a
					URL to post its webhooks to, and each event it signs starts a run of {targetName}. Or it
					starts runs on a schedule, such as at 9:00 on weekdays, or a review of each pull request
					an agent of the workspace opens.
				</p>
			) : (
				<ul className="divide-y rounded-lg border text-sm">
					{triggers.map((trigger) => (
						<TriggerRow key={trigger.id} trigger={trigger} onSecret={setShown} />
					))}
				</ul>
			)}
			<p className="text-xs text-muted-foreground">
				Only owners and admins see triggers and the runs they start.
			</p>
			{creating === "ordinary" && (
				<TriggerDialog
					targetName={targetName}
					reviews={target.kind === "agent"}
					onSave={async (input) => {
						const trigger = { ...input, target };
						const filled = JSON.stringify(trigger);
						const made = await createTrigger({
							data: { slug, trigger, formKey: forms.keyOf(filled) },
						});
						forms.answered(filled);
						// A review trigger has no URL and no secret to show. A schedule takes no webhooks, so
						// its secret is of no use to anyone.
						if ("repeated" in made) {
							toast.success(`${made.trigger.name} was already made`, {
								description:
									"Its secret was shown only in the first answer. To get one, choose New secret in the trigger's menu.",
								duration: 15_000,
							});
						} else if (made.trigger.schedule) toast.success(`${made.trigger.name} is scheduled`);
						else if (made.secret === null) {
							toast.success(`${made.trigger.name} will review the pull requests agents open`);
						} else setShown(made);
						await router.invalidate();
					}}
					onClose={() => setCreating(null)}
				/>
			)}
			{creating === "mail" && target.kind === "agent" && (
				<NewMailTriggerDialog
					onSave={async (input) => {
						const made = await createMailTrigger({
							data: { ...input, slug, agentId: target.agentId },
						});
						setShown(made);
						await router.invalidate();
					}}
					onClose={() => setCreating(null)}
				/>
			)}
			{shown && <SecretShownDialog shown={shown} onClose={() => setShown(null)} />}
		</section>
	);
}

function NewMailTriggerDialog({
	onSave,
	onClose,
}: {
	onSave: (input: {
		name: string;
		perDay: number;
		mail: { workspaceId: string; mailboxId: string };
	}) => Promise<void>;
	onClose: () => void;
}) {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setPending(true);
		setError(null);
		const form = new FormData(event.currentTarget);
		try {
			await onSave({
				name: String(form.get("name") ?? "").trim(),
				perDay: Number(form.get("perDay")),
				mail: {
					workspaceId: String(form.get("workspaceId") ?? "").trim(),
					mailboxId: String(form.get("mailboxId") ?? "").trim(),
				},
			});
			onClose();
		} catch (error) {
			setError(message(error));
		} finally {
			setPending(false);
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
			<DialogContent>
				<form onSubmit={submit} className="space-y-4">
					<DialogHeader>
						<DialogTitle>Connect a Gateweave Mail inbox</DialogTitle>
						<DialogDescription>
							Create a paused receiver for one inbox. Set up its Mail webhook and draft-replies key
							before turning it on.
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-2">
						<Label htmlFor="mail-trigger-name">Name</Label>
						<Input
							id="mail-trigger-name"
							name="name"
							defaultValue="Mail drafts"
							maxLength={80}
							required
						/>
					</div>
					<div className="space-y-2">
						<Label htmlFor="mail-trigger-workspace">Mail workspace ID</Label>
						<Input
							id="mail-trigger-workspace"
							name="workspaceId"
							autoComplete="off"
							maxLength={64}
							required
						/>
					</div>
					<div className="space-y-2">
						<Label htmlFor="mail-trigger-mailbox">Mail mailbox ID</Label>
						<Input
							id="mail-trigger-mailbox"
							name="mailboxId"
							autoComplete="off"
							maxLength={64}
							required
						/>
					</div>
					<div className="space-y-2">
						<Label htmlFor="mail-trigger-limit">Maximum runs per day</Label>
						<Input
							id="mail-trigger-limit"
							name="perDay"
							type="number"
							defaultValue={5}
							min={1}
							max={TRIGGER_LIMITS.maxPerDay}
							required
						/>
					</div>
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button type="button" variant="outline" disabled={pending} onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={pending}>
							Create paused receiver
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function TriggerRow({
	trigger,
	onSecret,
}: {
	trigger: TriggerView;
	onSecret: (shown: TriggerSecretShown) => void;
}) {
	const { slug } = useWorkspace();
	const router = useRouter();
	const [open, setOpen] = useState<"edit" | "rotate" | "paste" | "delete" | "enableMail" | null>(
		null,
	);
	const close = () => setOpen(null);
	const { schedule } = trigger;
	// A review trigger starts on the pull requests the workspace's agents open: it has no URL and
	// no secret, as a schedule has none to post to.
	const review = trigger.pullRequest;

	async function setActive(active: boolean) {
		try {
			await updateTrigger({ data: { slug, triggerId: trigger.id, patch: { active } } });
			toast.success(active ? `${trigger.name} is on again` : `${trigger.name} is paused`);
			await router.invalidate();
		} catch (error) {
			toast.error(message(error));
		}
	}

	async function replace(secret?: string) {
		const replaced = await replaceTriggerSecret({
			data: { slug, triggerId: trigger.id, secret },
		});
		await router.invalidate();
		return replaced;
	}

	return (
		<li className="space-y-2 p-3">
			<div className="flex items-start justify-between gap-3">
				<div className="min-w-0 space-y-1">
					<p className="flex flex-wrap items-center gap-2 font-medium">
						{review ? (
							<GitPullRequest aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
						) : schedule ? (
							<Clock aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
						) : (
							<Webhook aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
						)}
						{trigger.name}
						{!trigger.active && (
							<span className="rounded-md border px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
								Paused
							</span>
						)}
					</p>
					<p className="text-xs text-muted-foreground">
						Up to {trigger.perDay} {trigger.perDay === 1 ? "run" : "runs"} a day ·{" "}
						{review ? (
							"reviews each pull request an agent of the workspace opens"
						) : schedule ? (
							<>
								<code>{schedule.cron}</code> in {schedule.timeZone}
							</>
						) : (
							<>
								{trigger.events ? (
									<>
										on <code>{trigger.events.join(", ")}</code> only
									</>
								) : (
									"on every event"
								)}
								{trigger.label && (
									<>
										{" "}
										· on issues labeled <code>{trigger.label}</code>
									</>
								)}
								{trigger.assignee && (
									<>
										{" "}
										· on issues assigned to{" "}
										{trigger.assigneeName ? (
											<span title={trigger.assignee}>{trigger.assigneeName}</span>
										) : (
											<code>{trigger.assignee}</code>
										)}
									</>
								)}{" "}
								{trigger.perIssue && "· one conversation per issue "}· signed with{" "}
								<code>{trigger.secretStart}…</code>
							</>
						)}
					</p>
				</div>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							variant="ghost"
							size="icon"
							className="size-8"
							aria-label={`Trigger actions: ${trigger.name}`}
						>
							<Ellipsis />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						{!trigger.mailIngress && (
							<DropdownMenuItem onSelect={() => setOpen("edit")}>Edit</DropdownMenuItem>
						)}
						<DropdownMenuItem
							disabled={!!trigger.mailIngress && !trigger.active && !trigger.secretStart}
							onSelect={() => {
								if (trigger.mailIngress && !trigger.active) setOpen("enableMail");
								else void setActive(!trigger.active);
							}}
						>
							{trigger.active ? "Pause" : "Turn on"}
						</DropdownMenuItem>
						<DropdownMenuSeparator />
						{!schedule && !review && (
							<>
								{!trigger.mailIngress && (
									<DropdownMenuItem onSelect={() => setOpen("rotate")}>New secret</DropdownMenuItem>
								)}
								<DropdownMenuItem onSelect={() => setOpen("paste")}>
									Use the sender's secret
								</DropdownMenuItem>
								<DropdownMenuSeparator />
							</>
						)}
						<DropdownMenuItem
							className="text-destructive focus:text-destructive"
							onSelect={() => setOpen("delete")}
						>
							Delete
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			{trigger.mailIngress && (
				<p className="break-all text-xs text-muted-foreground">
					Mail workspace <code>{trigger.mailIngress.workspaceId}</code>, inbox{" "}
					<code>{trigger.mailIngress.mailboxId}</code>
					{!trigger.secretStart && " · Sender secret needed"}
				</p>
			)}
			{review ? (
				<p className="text-xs text-muted-foreground">
					{trigger.active
						? "Starts when a run of the workspace's agents ends with a pull request open."
						: "Paused: no pull request is reviewed while it is."}
				</p>
			) : schedule ? (
				<p className="text-xs">
					{trigger.scheduleError && (
						<span className="block break-words text-destructive">{trigger.scheduleError}</span>
					)}
					{trigger.nextRunAt === null ? (
						<span className="text-muted-foreground">No run is coming while it is paused.</span>
					) : (
						<>
							Next run <RelativeTime at={trigger.nextRunAt} />, at{" "}
							{formatInZone(trigger.nextRunAt, schedule.timeZone)}
						</>
					)}
				</p>
			) : (
				<div className="flex items-center gap-2">
					<code className="min-w-0 flex-1 truncate rounded-md bg-muted/60 px-2 py-1 text-xs">
						{trigger.url}
					</code>
					<Button
						variant="ghost"
						size="icon"
						className="size-7"
						aria-label="Copy the URL"
						onClick={() => trigger.url && copy(trigger.url, "URL")}
					>
						<Copy />
					</Button>
				</div>
			)}
			<Deliveries deliveries={trigger.deliveries} />
			{open === "edit" && (
				<TriggerDialog
					trigger={trigger}
					targetName={trigger.targetName ?? "it"}
					onSave={async ({ pullRequest: _, ...input }) => {
						await updateTrigger({ data: { slug, triggerId: trigger.id, patch: input } });
						await router.invalidate();
					}}
					onClose={close}
				/>
			)}
			{open === "rotate" && (
				<ConfirmDialog
					title={`Give ${trigger.name} a new secret?`}
					confirmLabel="Make a new secret"
					onConfirm={async () => {
						try {
							const replaced = await replace();
							if ("secret" in replaced) onSecret(replaced);
						} catch (error) {
							toast.error(message(error));
						}
					}}
					onClose={close}
				>
					Deliveries signed with the secret it has now are refused from then on, until the sender
					has the new one.
				</ConfirmDialog>
			)}
			{open === "enableMail" && (
				<ConfirmDialog
					title="Turn on Mail drafts?"
					confirmLabel="Turn on receiver"
					onConfirm={() => setActive(true)}
					onClose={close}
				>
					Confirm that the webhook is scoped to this inbox and that this agent has only its matching
					Mail draft-replies key.
				</ConfirmDialog>
			)}
			{open === "paste" && (
				<PasteSecretDialog
					name={trigger.name}
					onSave={async (secret) => {
						await replace(secret);
						toast.success(`${trigger.name} now checks the sender's secret`);
					}}
					onClose={close}
				/>
			)}
			{open === "delete" && (
				<ConfirmDialog
					title={`Delete ${trigger.name}?`}
					confirmLabel="Delete"
					onConfirm={async () => {
						try {
							await deleteTrigger({ data: { slug, triggerId: trigger.id } });
							toast.success(`${trigger.name} was deleted`);
							await router.invalidate();
						} catch (error) {
							toast.error(message(error));
						}
					}}
					onClose={close}
				>
					{schedule || review ? "It starts no more runs." : "Its URL stops starting runs."} The runs
					it started stay.
				</ConfirmDialog>
			)}
		</li>
	);
}

const STATUSES: Record<TriggerDeliveryStatus, { label: string; className: string }> = {
	accepted: { label: "Starting", className: "text-sky-700 dark:text-sky-400" },
	started: { label: "Started", className: "text-emerald-700 dark:text-emerald-400" },
	skipped: { label: "Skipped", className: "text-muted-foreground" },
	limited: { label: "Over the limit", className: "text-amber-700 dark:text-amber-400" },
	failed: { label: "Failed", className: "text-destructive" },
};

/** What came to the trigger lately: whether each event started a run, and why not. */
function Deliveries({ deliveries }: { deliveries: TriggerDelivery[] }) {
	const { slug } = useWorkspace();
	const newest = deliveries[0];
	if (!newest) {
		return <p className="text-xs text-muted-foreground">Nothing has come to it yet.</p>;
	}
	return (
		<details className="text-xs">
			<summary className="cursor-pointer text-muted-foreground">
				Latest deliveries · <RelativeTime at={newest.receivedAt} />
			</summary>
			<ul className="mt-2 space-y-1">
				{deliveries.map((delivery) => {
					const { label, className } = STATUSES[delivery.status];
					return (
						<li key={delivery.id} className="flex flex-wrap items-baseline gap-x-2">
							<span className={cn("w-24 shrink-0", className)}>{label}</span>
							<span className="font-mono">{delivery.event ?? "event"}</span>
							<RelativeTime className="text-muted-foreground" at={delivery.receivedAt} />
							{delivery.runId ? (
								<Link
									to="/$workspace/runs/$runId"
									params={{ workspace: slug, runId: delivery.runId }}
									className="underline underline-offset-2"
								>
									Run
								</Link>
							) : (
								delivery.error && <span className="text-muted-foreground">{delivery.error}</span>
							)}
							{delivery.reportUndelivered && (
								<span className="text-destructive">Track did not get a report</span>
							)}
						</li>
					);
				})}
			</ul>
		</details>
	);
}

/**
 * What the trigger dialog saves: a webhook's events, label, assignee and whether it keeps a
 * conversation per issue, or a schedule.
 */
interface TriggerFields {
	name: string;
	prompt: string;
	perDay: number;
	events: string[] | null;
	label: string | null;
	assignee: string | null;
	perIssue: boolean;
	schedule: TriggerSchedule | null;
	/** A review of each pull request an agent opens: no events, schedule, label or assignee. */
	pullRequest: boolean;
}

const FIRST_SCHEDULE = "0 9 * * 1-5";

let zones: string[] | undefined;

/** The time zones this browser knows, for the time zone field to suggest. */
export function timeZones(): string[] {
	zones ??= ["UTC", ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== "UTC")];
	return zones;
}

/** The schedule's next few runs, or why it cannot be one. */
export function schedulePreview(
	schedule: TriggerSchedule,
): { problem: string } | { runs: number[] } {
	const problem = scheduleProblem(schedule);
	if (problem) return { problem };
	const runs: number[] = [];
	let at: number | null = Date.now();
	while (runs.length < 3 && at !== null) {
		at = nextScheduledRun(schedule, at);
		if (at !== null) runs.push(at);
	}
	return { runs };
}

/**
 * Makes a trigger, or edits `trigger`: its name, its prompt, the events or the schedule it starts
 * on and how many runs it may start. A trigger keeps the kind it was made with.
 */
function TriggerDialog({
	trigger,
	targetName,
	reviews = false,
	onSave,
	onClose,
}: {
	trigger?: TriggerView;
	targetName: string;
	/** Whether a new trigger may be one that reviews pull requests: an agent's, not a team's. */
	reviews?: boolean;
	onSave: (input: TriggerFields) => Promise<void>;
	onClose: () => void;
}) {
	const [kind, setKind] = useState<"webhook" | "schedule" | "pullRequest">(
		trigger?.pullRequest ? "pullRequest" : trigger?.schedule ? "schedule" : "webhook",
	);
	const [name, setName] = useState(trigger?.name ?? "");
	const [prompt, setPrompt] = useState(trigger?.prompt ?? "");
	const [perDay, setPerDay] = useState(String(trigger?.perDay ?? TRIGGER_LIMITS.defaultPerDay));
	const [events, setEvents] = useState(trigger?.events?.join(", ") ?? "");
	const [label, setLabel] = useState(trigger?.label ?? "");
	const [assignee, setAssignee] = useState(trigger?.assignee ?? "");
	const [perIssue, setPerIssue] = useState(trigger?.perIssue ?? false);
	const [cron, setCron] = useState(trigger?.schedule?.cron ?? FIRST_SCHEDULE);
	const [timeZone, setTimeZone] = useState(
		() => trigger?.schedule?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
	);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const scheduled = kind === "schedule";
	const reviewing = kind === "pullRequest";
	const schedule = { cron: cron.trim(), timeZone: timeZone.trim() };
	const preview =
		scheduled && schedule.cron && schedule.timeZone ? schedulePreview(schedule) : null;

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		setPending(true);
		setError(null);
		try {
			const types = events.split(/[\s,]+/).filter(Boolean);
			await onSave({
				name: name.trim(),
				prompt: prompt.trim(),
				perDay: Number(perDay),
				events: !scheduled && !reviewing && types.length > 0 ? types : null,
				label: !scheduled && !reviewing && label.trim() ? label.trim() : null,
				assignee: !scheduled && !reviewing && assignee.trim() ? assignee.trim() : null,
				perIssue: !scheduled && !reviewing && perIssue,
				schedule: scheduled ? schedule : null,
				pullRequest: reviewing,
			});
			onClose();
		} catch (failure) {
			setError(message(failure));
		} finally {
			setPending(false);
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
			<DialogContent className="max-w-lg">
				<form onSubmit={onSubmit} className="space-y-4">
					<DialogHeader>
						<DialogTitle>{trigger ? `Edit ${trigger.name}` : "New trigger"}</DialogTitle>
						<DialogDescription>
							{reviewing
								? `Each pull request a run of the workspace's agents opens starts a review by ${targetName}, once for each head, with this prompt.`
								: scheduled
									? `Each time the schedule comes round, a run of ${targetName} starts with this prompt.`
									: `Each event the sender signs starts a run of ${targetName}, with this prompt and the event after it.`}{" "}
							Runs spend the workspace's model keys.
						</DialogDescription>
					</DialogHeader>
					{!trigger && (
						<fieldset className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
							<legend className="sr-only">What starts its runs</legend>
							<Label className="flex items-center gap-2 font-normal">
								<input
									type="radio"
									name="trigger-kind"
									checked={kind === "webhook"}
									onChange={() => setKind("webhook")}
								/>
								Webhook events
							</Label>
							<Label className="flex items-center gap-2 font-normal">
								<input
									type="radio"
									name="trigger-kind"
									checked={scheduled}
									onChange={() => setKind("schedule")}
								/>
								A schedule
							</Label>
							{reviews && (
								<Label className="flex items-center gap-2 font-normal">
									<input
										type="radio"
										name="trigger-kind"
										checked={reviewing}
										onChange={() => setKind("pullRequest")}
									/>
									Pull requests
								</Label>
							)}
						</fieldset>
					)}
					<div className="space-y-2">
						<Label htmlFor="trigger-name">Name</Label>
						<Input
							id="trigger-name"
							value={name}
							onChange={(event) => setName(event.target.value)}
							maxLength={80}
							placeholder={
								reviewing ? "Review pull requests" : scheduled ? "Standup" : "New issues"
							}
							autoFocus
							required
						/>
					</div>
					<div className="space-y-2">
						<Label htmlFor="trigger-prompt">Prompt</Label>
						<Textarea
							id="trigger-prompt"
							value={prompt}
							onChange={(event) => setPrompt(event.target.value)}
							rows={6}
							maxLength={10_000}
							placeholder={
								reviewing
									? "Review this pull request for defects"
									: scheduled
										? "Sum up what changed in the repository since yesterday"
										: "Triage this issue: {{data.title}}"
							}
							required
						/>
						<p className="text-xs text-muted-foreground">
							{reviewing ? (
								<>Write what the review should weigh; the pull request and its diff are added.</>
							) : scheduled ? (
								<>
									Write <code>{"{{data.scheduledFor}}"}</code> to put in the time the run was due.
								</>
							) : (
								<>
									Write <code>{"{{path}}"}</code> to put in a value from the event, such as{" "}
									<code>{"{{data.title}}"}</code>.
								</>
							)}
						</p>
					</div>
					{scheduled ? (
						<div className="space-y-2">
							<div className="grid grid-cols-[1fr_auto] gap-3">
								<div className="space-y-2">
									<Label htmlFor="trigger-cron">Schedule</Label>
									<Input
										id="trigger-cron"
										value={cron}
										onChange={(event) => setCron(event.target.value)}
										maxLength={100}
										placeholder={FIRST_SCHEDULE}
										spellCheck={false}
										autoComplete="off"
										className="font-mono"
										required
									/>
								</div>
								<div className="space-y-2">
									<Label htmlFor="trigger-time-zone">Time zone</Label>
									<Input
										id="trigger-time-zone"
										list="trigger-time-zones"
										value={timeZone}
										onChange={(event) => setTimeZone(event.target.value)}
										maxLength={64}
										spellCheck={false}
										autoComplete="off"
										className="w-48"
										required
									/>
									<datalist id="trigger-time-zones">
										{timeZones().map((zone) => (
											<option key={zone} value={zone} />
										))}
									</datalist>
								</div>
							</div>
							<p className="text-xs text-muted-foreground">
								A cron expression of five fields: minute, hour, day of the month, month and day of
								the week. <code>{FIRST_SCHEDULE}</code> is 9:00 on weekdays. It runs at most every{" "}
								{TRIGGER_LIMITS.scheduleMinutes} minutes.
							</p>
							{preview &&
								("problem" in preview ? (
									<p className="text-xs text-destructive">{preview.problem}</p>
								) : (
									<p className="text-xs">
										Next:{" "}
										{preview.runs.map((run) => formatInZone(run, schedule.timeZone)).join(" · ")}
									</p>
								))}
						</div>
					) : reviewing ? null : (
						<div className="space-y-2">
							<Label htmlFor="trigger-events">Events</Label>
							<Input
								id="trigger-events"
								value={events}
								onChange={(event) => setEvents(event.target.value)}
								maxLength={2000}
								placeholder="Every event"
								spellCheck={false}
								className="font-mono"
							/>
							<p className="text-xs text-muted-foreground">
								The event types to start a run on, as the sender names them in the event's{" "}
								<code>type</code>, separated by commas: <code>issue.created</code>. Others are
								skipped. Leave it empty for every event.
							</p>
						</div>
					)}
					{!scheduled && !reviewing && (
						<div className="space-y-2">
							<Label htmlFor="trigger-label">Label</Label>
							<Input
								id="trigger-label"
								value={label}
								onChange={(event) => setLabel(event.target.value)}
								maxLength={100}
								placeholder="No label"
								spellCheck={false}
								className="w-48"
							/>
							<p className="text-xs text-muted-foreground">
								Start a run only for issues with this label, such as <code>agent</code>. On{" "}
								<code>issue.updated</code> only when the label was just added. Leave it empty for no
								label filter.
							</p>
						</div>
					)}
					{!scheduled && !reviewing && (
						<div className="space-y-2">
							<Label htmlFor="trigger-assignee">Assignee</Label>
							<Input
								id="trigger-assignee"
								value={assignee}
								onChange={(event) => setAssignee(event.target.value)}
								maxLength={64}
								placeholder="Anyone"
								spellCheck={false}
								className="font-mono"
							/>
							<p className="text-xs text-muted-foreground">
								Start a run only for issues assigned to this Gateweave Track member, by the id Track
								gives them. On <code>issue.updated</code> only when they were just assigned or a
								Track source reopened the issue, and on a comment only when a person wrote it. Leave
								it empty for no assignee filter.
							</p>
							{trigger?.assigneeName && assignee.trim() === trigger.assignee && (
								<p className="text-xs text-muted-foreground">
									Track calls this member{" "}
									<span className="text-foreground">{trigger.assigneeName}</span>.
								</p>
							)}
						</div>
					)}
					{!scheduled && !reviewing && (
						<Label className="flex cursor-pointer items-start gap-3 font-normal">
							<Checkbox
								className="mt-0.5"
								checked={perIssue}
								onCheckedChange={(checked) => setPerIssue(checked === true)}
							/>
							<span className="space-y-1">
								<span className="block text-sm font-medium">One conversation per issue</span>
								<span className="block text-xs text-muted-foreground">
									An event about a Gateweave Track issue continues the conversation of its earlier
									events, with its sandbox's branch and pull request, rather than starting anew.
								</span>
							</span>
						</Label>
					)}
					<div className="space-y-2">
						<Label htmlFor="trigger-per-day">Runs a day</Label>
						<Input
							id="trigger-per-day"
							type="number"
							inputMode="numeric"
							min={1}
							max={TRIGGER_LIMITS.maxPerDay}
							value={perDay}
							onChange={(event) => setPerDay(event.target.value)}
							className="w-32"
							required
						/>
						<p className="text-xs text-muted-foreground">
							{reviewing
								? "Reviews past this wait, and are tried again later, until the next day."
								: scheduled
									? "Times past this are skipped until the next day."
									: `Events past this, or past ${TRIGGER_LIMITS.perMinute} a minute, are turned away for the sender to retry later.`}
						</p>
					</div>
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter className="gap-2">
						<Button type="button" variant="outline" onClick={onClose} disabled={pending}>
							Cancel
						</Button>
						<Button
							type="submit"
							disabled={
								pending ||
								!name.trim() ||
								!prompt.trim() ||
								(scheduled && (preview === null || "problem" in preview))
							}
						>
							{trigger ? "Save" : "Create trigger"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** The URL and the secret for the sender, shown once. */
function SecretShownDialog({
	shown,
	onClose,
}: {
	shown: TriggerSecretShown | MailReceiverMade;
	onClose: () => void;
}) {
	const secret = "secret" in shown ? shown.secret : null;
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-w-lg">
				<DialogHeader>
					<DialogTitle>{secret ? "Copy the secret now" : "Copy the Mail receiver URL"}</DialogTitle>
					<DialogDescription>
						{secret
							? "Give the sender this URL and secret. It signs each event with the secret, which is not shown again."
							: "In Mail, add a webhook for new messages in the selected inbox. Return here and choose Use the sender's secret to enter the secret Mail gives you."}
					</DialogDescription>
				</DialogHeader>
				<CopyField id="trigger-url" label="URL" value={shown.trigger.url} />
				{secret && <CopyField id="trigger-secret" label="Secret" value={secret} />}
				<DialogFooter>
					<Button onClick={onClose}>Done</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function CopyField({ id, label, value }: { id: string; label: string; value: string }) {
	return (
		<div className="space-y-2">
			<Label htmlFor={id}>{label}</Label>
			<div className="flex gap-2">
				<Input
					id={id}
					value={value}
					readOnly
					onFocus={(event) => event.target.select()}
					className="font-mono"
				/>
				<Button
					type="button"
					variant="outline"
					size="icon"
					aria-label={`Copy the ${label.toLowerCase()}`}
					onClick={() => copy(value, label)}
				>
					<Copy />
				</Button>
			</div>
		</div>
	);
}

/** Takes a secret the sender made, for senders that sign with their own, as Gateweave Track does. */
function PasteSecretDialog({
	name,
	onSave,
	onClose,
}: {
	name: string;
	onSave: (secret: string) => Promise<void>;
	onClose: () => void;
}) {
	const [value, setValue] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		setPending(true);
		setError(null);
		try {
			await onSave(value.trim());
			onClose();
		} catch (failure) {
			setError(message(failure));
		} finally {
			setPending(false);
		}
	}

	return (
		<Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
			<DialogContent className="max-w-md">
				<form onSubmit={onSubmit} className="space-y-4">
					<DialogHeader>
						<DialogTitle>Use the sender's secret</DialogTitle>
						<DialogDescription>
							Some senders make the secret themselves and show it once, as Gateweave Track does for
							a webhook. {name} checks deliveries with it from then on, instead of the secret it has
							now.
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-2">
						<Label htmlFor="trigger-sender-secret">Secret</Label>
						<Input
							id="trigger-sender-secret"
							type="password"
							autoComplete="off"
							spellCheck={false}
							value={value}
							onChange={(event) => setValue(event.target.value)}
							placeholder="whsec_…"
							maxLength={200}
							autoFocus
							required
						/>
					</div>
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter className="gap-2">
						<Button type="button" variant="outline" onClick={onClose} disabled={pending}>
							Cancel
						</Button>
						<Button type="submit" disabled={pending || !value.trim()}>
							{pending ? "Saving…" : "Use this secret"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
