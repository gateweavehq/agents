import { FLOW_LIMITS } from "@gateweave/agents-model";
import { useBlocker, useHydrated } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, ChevronRight, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { schedulePreview, timeZones } from "#/components/registry/triggers";
import { Button } from "#/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";
import { Input } from "#/components/ui/input";
import { ConfirmDialog } from "#/components/workspace/confirm-dialog";
import { formatInZone } from "#/lib/dates";
import {
	cleanFlow,
	type DraftFlow,
	type DraftStep,
	type FlowChoices,
	type FlowProblems,
	flowProblems,
	moveStep,
	newStep,
	problemsOf,
	STEP_KINDS,
	type StepKind,
	stepName,
	stepSummary,
	valuesBefore,
} from "#/lib/flow-form";
import { SELECT_CLASS } from "#/lib/select-class";
import { cn } from "#/lib/utils";
import { Field, StepForm } from "./step-form";

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * A flow as a plain list of steps, each with its own short form. What is wrong stands beside its
 * field once the field was changed, and everywhere once someone tries to save. Leaving the page
 * with changes that were not saved asks first.
 */
export function FlowEditor({
	first,
	choices,
	saveLabel,
	onSave,
	onUnsaved,
}: {
	first: DraftFlow;
	choices: FlowChoices;
	saveLabel: string;
	/** Saves it; its error is shown beside the button. */
	onSave: (definition: DraftFlow) => Promise<void>;
	/** Told whether there are changes that were not saved. */
	onUnsaved?: (unsaved: boolean) => void;
}) {
	const [draft, setDraft] = useState(first);
	const [saved, setSaved] = useState(first);
	const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
	const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
	const [tried, setTried] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [said, setSaid] = useState("");
	const form = useRef<HTMLFormElement>(null);
	// What takes the focus once the list has changed, as a selector in the form.
	const focusNext = useRef<string | null>(null);
	// The same for a step just added: the menu keeps the focus to itself until it has closed.
	const added = useRef<string | null>(null);
	const steps = draft.steps;
	const problems = flowProblems(draft);
	const shown = (key: string, message: string | undefined) =>
		tried || touched.has(key) ? message : undefined;
	// By what it says: a change that was taken back is none.
	const unsaved = JSON.stringify(draft) !== JSON.stringify(saved);
	useEffect(() => onUnsaved?.(unsaved), [onUnsaved, unsaved]);
	const leaving = useBlocker({
		shouldBlockFn: ({ current, next }) =>
			next.pathname !== current.pathname ||
			JSON.stringify(next.search) !== JSON.stringify(current.search),
		enableBeforeUnload: unsaved,
		disabled: !unsaved,
		withResolver: true,
	});

	// After every change: a moved step's button left the page for a moment, and lost the focus.
	useEffect(() => {
		if (!focusNext.current) return;
		form.current?.querySelector<HTMLElement>(focusNext.current)?.focus();
		focusNext.current = null;
	});

	const touch = (...keys: string[]) => setTouched((before) => new Set([...before, ...keys]));
	const setSteps = (next: DraftStep[]) => setDraft({ ...draft, steps: next });

	function change(index: number, step: DraftStep) {
		const before = steps[index];
		const fields = new Set([...Object.keys(step), ...Object.keys(before ?? {})]);
		const read = (from: DraftStep | undefined, field: string) =>
			(from as Record<string, unknown> | undefined)?.[field];
		touch(
			...[...fields]
				.filter((field) => read(step, field) !== read(before, field))
				.map((field) => `${step.id}.${field}`),
		);
		setSteps(steps.with(index, step));
	}

	function toggle(id: string) {
		const next = new Set(open);
		if (!next.delete(id)) next.add(id);
		setOpen(next);
	}

	function add(kind: StepKind) {
		const step = newStep(kind, steps, choices);
		setSteps([...steps, step]);
		setOpen(new Set([...open, step.id]));
		setSaid(`Added step ${steps.length + 1}: ${stepName(step)}`);
		added.current = `[data-step="${step.id}"] input`;
	}

	function move(index: number, by: -1 | 1) {
		const step = steps[index];
		const next = moveStep(steps, index, index + by);
		if (!step || next === steps) return;
		setSteps(next);
		setSaid(`${stepName(step)} is now step ${index + by + 1} of ${steps.length}`);
		// At either end the button pressed is off, so the other one has the focus.
		const way = index + by === 0 ? 1 : index + by === steps.length - 1 ? -1 : by;
		focusNext.current = `[data-step="${step.id}"] [data-move="${way}"]`;
	}

	function remove(index: number) {
		const step = steps[index];
		if (!step) return;
		const rest = steps.toSpliced(index, 1);
		setSteps(rest);
		setSaid(`Removed ${stepName(step)}`);
		const near = rest[Math.min(index, rest.length - 1)];
		focusNext.current = near ? `[data-step="${near.id}"] [data-toggle]` : "[data-add]";
	}

	async function save() {
		setError(null);
		if (problems.size > 0) {
			setTried(true);
			const wrong = steps.filter((_, index) => problemsOf(problems, index).size > 0);
			setOpen(new Set([...open, ...wrong.map(({ id }) => id)]));
			focusNext.current = '[aria-invalid="true"]';
			return;
		}
		setPending(true);
		try {
			await onSave(cleanFlow(draft));
			setSaved(draft);
			setTried(false);
			setTouched(new Set());
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : "Something went wrong");
		} finally {
			setPending(false);
		}
	}

	return (
		<form
			ref={form}
			noValidate
			className="space-y-8"
			onSubmit={(event) => {
				event.preventDefault();
				void save();
			}}
		>
			<section className="space-y-4">
				<Field label="Name" problem={shown("name", problems.get("name"))}>
					{(field) => (
						<Input
							{...field}
							value={draft.name}
							maxLength={FLOW_LIMITS.name}
							placeholder="Release announcement"
							onChange={(event) => {
								touch("name");
								setDraft({ ...draft, name: event.target.value });
							}}
						/>
					)}
				</Field>
				<TriggerFields draft={draft} problems={problems} onChange={setDraft} />
			</section>
			<section className="space-y-3">
				<h2 className="text-sm font-medium">Steps</h2>
				{steps.length === 0 ? (
					<p
						className={cn(
							"rounded-lg border p-6 text-center text-sm text-muted-foreground",
							tried && "border-destructive/40 text-destructive",
						)}
					>
						No steps yet. They run one after another, from the top.
					</p>
				) : (
					<ol className="divide-y rounded-lg border">
						{steps.map((step, index) => {
							const wrong = problemsOf(problems, index);
							return (
								<StepRow
									key={step.id}
									step={step}
									index={index}
									last={index === steps.length - 1}
									open={open.has(step.id)}
									unfinished={wrong.size}
									problems={
										new Map([...wrong].filter(([field]) => shown(`${step.id}.${field}`, "shown")))
									}
									steps={steps}
									choices={choices}
									onToggle={() => toggle(step.id)}
									onMove={(by) => move(index, by)}
									onRemove={() => remove(index)}
									onChange={(changed) => change(index, changed)}
								/>
							);
						})}
					</ol>
				)}
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							type="button"
							size="sm"
							variant="outline"
							data-add
							disabled={steps.length >= FLOW_LIMITS.steps}
						>
							<Plus />
							Add a step
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						align="start"
						className="max-w-[calc(100vw-2rem)]"
						onCloseAutoFocus={(event) => {
							if (!added.current) return;
							event.preventDefault();
							form.current?.querySelector<HTMLElement>(added.current)?.focus();
							added.current = null;
						}}
					>
						{(Object.keys(STEP_KINDS) as StepKind[]).map((kind) => (
							<DropdownMenuItem key={kind} onSelect={() => add(kind)}>
								<span>
									<span className="block">{STEP_KINDS[kind].label}</span>
									<span className="block text-xs text-muted-foreground">
										{STEP_KINDS[kind].hint}
									</span>
								</span>
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
				<p aria-live="polite" className="sr-only">
					{said}
				</p>
			</section>
			<div className="flex flex-wrap items-center gap-3">
				<Button type="submit" disabled={pending}>
					{saveLabel}
				</Button>
				{error ? (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				) : tried && problems.size > 0 ? (
					<p role="alert" className="text-sm text-destructive">
						{problems.size === 1 ? "One thing needs" : `${problems.size} things need`} your
						attention.
					</p>
				) : (
					unsaved && <p className="text-sm text-muted-foreground">Not saved yet.</p>
				)}
			</div>
			{leaving.status === "blocked" && (
				<ConfirmDialog
					title="Leave without saving?"
					confirmLabel="Leave"
					onConfirm={leaving.proceed}
					onClose={leaving.reset}
				>
					What you changed in this flow is lost.
				</ConfirmDialog>
			)}
		</form>
	);
}

function TriggerFields({
	draft,
	problems,
	onChange,
}: {
	draft: DraftFlow;
	problems: FlowProblems;
	onChange: (draft: DraftFlow) => void;
}) {
	const hydrated = useHydrated();
	const { trigger } = draft;
	const schedule = trigger.kind === "schedule" ? trigger.schedule : null;
	const preview =
		hydrated && schedule?.cron.trim() && schedule.timeZone.trim()
			? schedulePreview({ cron: schedule.cron.trim(), timeZone: schedule.timeZone.trim() })
			: null;
	return (
		<>
			<Field
				label="Starts"
				hint={
					trigger.kind === "manual" ? undefined : "An owner or admin can also start it by hand."
				}
			>
				{(field) => (
					<select
						{...field}
						className={cn(SELECT_CLASS, "sm:w-72")}
						value={trigger.kind}
						onChange={(event) => {
							const kind = event.target.value as typeof trigger.kind;
							onChange({
								...draft,
								trigger:
									kind === "schedule"
										? { kind, schedule: { cron: "0 9 * * 1", timeZone: browserZone() } }
										: { kind },
							});
						}}
					>
						<option value="manual">When someone starts it</option>
						<option value="webhook">When another service calls it</option>
						<option value="schedule">On a schedule</option>
					</select>
				)}
			</Field>
			{schedule && (
				<div className="space-y-2">
					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
						<Field label="Schedule" problem={problems.get("cron")}>
							{(field) => (
								<Input
									{...field}
									className="font-mono"
									value={schedule.cron}
									maxLength={100}
									spellCheck={false}
									autoComplete="off"
									onChange={(event) =>
										onChange({
											...draft,
											trigger: {
												kind: "schedule",
												schedule: { ...schedule, cron: event.target.value },
											},
										})
									}
								/>
							)}
						</Field>
						<Field label="Time zone" problem={problems.get("timeZone")}>
							{(field) => (
								<>
									<Input
										{...field}
										list={`${field.id}-zones`}
										value={schedule.timeZone}
										maxLength={64}
										spellCheck={false}
										autoComplete="off"
										onChange={(event) =>
											onChange({
												...draft,
												trigger: {
													kind: "schedule",
													schedule: { ...schedule, timeZone: event.target.value },
												},
											})
										}
									/>
									<datalist id={`${field.id}-zones`}>
										{hydrated && timeZones().map((zone) => <option key={zone} value={zone} />)}
									</datalist>
								</>
							)}
						</Field>
					</div>
					<p className="text-xs text-muted-foreground">
						A cron expression of five fields: minute, hour, day of the month, month and day of the
						week. <code>0 9 * * 1</code> is 9:00 every Monday.
					</p>
					{preview && "runs" in preview && (
						<p className="text-xs">
							Next: {preview.runs.map((run) => formatInZone(run, schedule.timeZone)).join(" · ")}
						</p>
					)}
				</div>
			)}
		</>
	);
}

function StepRow({
	step,
	index,
	last,
	open,
	unfinished,
	problems,
	steps,
	choices,
	onToggle,
	onMove,
	onRemove,
	onChange,
}: {
	step: DraftStep;
	index: number;
	last: boolean;
	open: boolean;
	/** How many of its fields keep the flow from being saved. */
	unfinished: number;
	/** The problems to show now. */
	problems: FlowProblems;
	steps: DraftStep[];
	choices: FlowChoices;
	onToggle: () => void;
	onMove: (by: -1 | 1) => void;
	onRemove: () => void;
	onChange: (step: DraftStep) => void;
}) {
	const name = stepName(step);
	const body = `step-${step.id}`;
	return (
		<li data-step={step.id}>
			<div className="flex flex-wrap items-center gap-1 p-2">
				<button
					type="button"
					data-toggle
					aria-expanded={open}
					aria-controls={body}
					onClick={onToggle}
					className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-1 text-left hover:bg-accent/50 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
				>
					<ChevronRight
						aria-hidden
						className={cn(
							"size-4 shrink-0 text-muted-foreground transition-transform",
							open && "rotate-90",
						)}
					/>
					<span className="min-w-0 flex-1">
						<span className="block text-sm font-medium break-words">
							{index + 1}. {name}
						</span>
						<span className="block truncate text-xs text-muted-foreground">
							{step.name?.trim() ? `${STEP_KINDS[step.kind].label} · ` : ""}
							{stepSummary(step, choices)}
						</span>
						{unfinished > 0 && (
							<span className="block text-xs text-amber-700 dark:text-amber-400">
								{unfinished === 1 ? "1 field to fill in" : `${unfinished} fields to fill in`}
							</span>
						)}
					</span>
				</button>
				<span className="flex">
					<Button
						type="button"
						variant="ghost"
						size="icon"
						data-move="-1"
						aria-label={`Move up: ${name}`}
						disabled={index === 0}
						onClick={() => onMove(-1)}
					>
						<ArrowUp />
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						data-move="1"
						aria-label={`Move down: ${name}`}
						disabled={last}
						onClick={() => onMove(1)}
					>
						<ArrowDown />
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						aria-label={`Remove: ${name}`}
						onClick={onRemove}
					>
						<Trash2 />
					</Button>
				</span>
			</div>
			<div id={body} hidden={!open} className="border-t bg-muted/20 p-4">
				{open && (
					<StepForm
						step={step}
						problems={problems}
						values={valuesBefore(steps, index)}
						choices={choices}
						onChange={onChange}
					/>
				)}
			</div>
		</li>
	);
}
