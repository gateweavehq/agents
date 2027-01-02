/**
 * A flow as its page edits it: the same shape the registry keeps, with fields still empty or
 * wrong. What is wrong is worked out here, in the page's words, by the schema that saves it.
 */
import {
	FLOW_FORMAT,
	FLOW_LIMITS,
	type FlowDefinitionInput,
	type FlowStep,
	flowDefinition,
} from "@gateweave/agents-model";
import { zodSafeParse } from "@gateweave/agents-model/schema";

/** What a step can be pointed at, by name. */
export interface FlowChoices {
	agents: { id: string; name: string }[];
	secrets: { envSetId: string; set: string; name: string }[];
	/** The library's Gateweave Track servers. */
	servers: { id: string; name: string }[];
}

export type DraftStep = FlowDefinitionInput["steps"][number];
export type DraftFlow = FlowDefinitionInput;
export type StepKind = DraftStep["kind"];

/** What each kind of step does, as the page offers it. */
export const STEP_KINDS: Record<StepKind, { label: string; hint: string }> = {
	agent: { label: "Ask an agent", hint: "An agent works on a prompt and hands on its answer." },
	approval: { label: "Wait for approval", hint: "A person sees what comes next and decides." },
	create_issue: { label: "Create an issue", hint: "A new issue in Gateweave Track." },
	update_issue: { label: "Update an issue", hint: "A status or a comment in Gateweave Track." },
	http: { label: "Send a web request", hint: "Calls another service at an https address." },
	condition: { label: "Check a condition", hint: "Goes on only if a value is as expected." },
	wait: { label: "Wait a while", hint: "Goes on after minutes, hours or days." },
};

/** The name a step shows: its own, or what it does. */
export function stepName(step: Pick<DraftStep, "name" | "kind">): string {
	return step.name?.trim() || STEP_KINDS[step.kind].label;
}

/** An id no step of the flow has: the step's results are read by it. */
function freeId(kind: StepKind, steps: readonly DraftStep[]): string {
	const base = { create_issue: "issue", update_issue: "update", http: "request" } as Partial<
		Record<StepKind, string>
	>;
	const start = base[kind] ?? kind;
	const taken = new Set(steps.map(({ id }) => id));
	for (let n = 1; ; n++) {
		const id = n === 1 ? start : `${start}_${n}`;
		if (!taken.has(id)) return id;
	}
}

/** A new step with nothing filled in that only a person can know. */
export function newStep(
	kind: StepKind,
	steps: readonly DraftStep[],
	choices: FlowChoices,
): DraftStep {
	const id = freeId(kind, steps);
	const serverId = choices.servers[0]?.id ?? "";
	switch (kind) {
		case "agent":
			return { id, kind, agentId: choices.agents[0]?.id ?? "", prompt: "" };
		case "approval":
			return { id, kind, message: "", approver: "admin", expiresSeconds: 7 * 24 * 60 * 60 };
		case "create_issue":
			return { id, kind, serverId, team: "", title: "", description: "" };
		case "update_issue":
			return { id, kind, serverId, issue: "" };
		case "http":
			return { id, kind, method: "POST", url: "", headers: [], body: "", timeoutSeconds: 30 };
		case "condition":
			return { id, kind, path: "", test: "equals", value: "" };
		case "wait":
			return { id, kind, seconds: 60 * 60 };
	}
}

/** The list with the step at `from` in place `to`; the same list when there is no such place. */
export function moveStep<T>(steps: T[], from: number, to: number): T[] {
	if (to < 0 || to >= steps.length || from === to) return steps;
	const moved = steps.toSpliced(from, 1);
	const [step] = steps.slice(from, from + 1);
	return step === undefined ? steps : moved.toSpliced(to, 0, step);
}

/** A value a step can use: its path, and what it is in words. */
export interface FlowValue {
	path: string;
	label: string;
}

const GIVES: Partial<Record<StepKind, [field: string, words: string][]>> = {
	agent: [["text", "answer"]],
	http: [
		["body", "answer"],
		["status", "status code"],
	],
	approval: [["by", "who approved"]],
	create_issue: [
		["key", "issue key"],
		["url", "issue address"],
	],
	update_issue: [["key", "issue key"]],
};

/** What the step at `index` can read: what started the run, and what the steps before it gave. */
export function valuesBefore(steps: readonly DraftStep[], index: number): FlowValue[] {
	return [
		{ path: "input", label: "What started the run" },
		...steps.slice(0, index).flatMap((step, at) =>
			(GIVES[step.kind] ?? []).map(([field, words]) => ({
				path: `steps.${step.id}.${field}`,
				label: `${at + 1}. ${stepName(step)}: ${words}`,
			})),
		),
	];
}

/** Whether anything in the flow reads what it was started with. */
export function readsInput(definition: DraftFlow): boolean {
	return definition.steps.some(
		(step) =>
			(step.kind === "condition" && /^input\b/.test(step.path)) ||
			/\{\{\s*input\b/.test(JSON.stringify(step)),
	);
}

/** The draft as it is sent: fields left empty are left out. */
export function cleanFlow(draft: DraftFlow): DraftFlow {
	return { ...draft, steps: draft.steps.map(cleanStep) };
}

function cleanStep(step: DraftStep): DraftStep {
	const name = step.name?.trim() || undefined;
	switch (step.kind) {
		case "http":
			// A GET sends no body, so none is kept that nobody sees.
			return { ...step, name, body: step.method === "GET" ? undefined : step.body || undefined };
		case "condition":
			return { ...step, name, value: step.test === "exists" ? undefined : step.value };
		case "update_issue":
			return {
				...step,
				name,
				status: step.status?.trim() || undefined,
				comment: step.comment?.trim() ? step.comment : undefined,
			};
		default:
			return { ...step, name };
	}
}

/** What is wrong with a flow, by where it is: `name`, `cron` or `steps.1.prompt`. */
export type FlowProblems = ReadonlyMap<string, string>;

const MISSING: Record<string, string> = {
	agentId: "Choose an agent",
	serverId: "Choose a Gateweave Track server",
	headers: "Give each header a name and a value, or remove it",
	path: "Choose the value to check",
	steps: "Add a step",
};
const RANGES: Record<string, string> = {
	seconds: "Choose a time from 1 second to 30 days",
	expiresSeconds: "Choose a time from 1 minute to 30 days",
	timeoutSeconds: `Choose 1 to ${FLOW_LIMITS.requestSeconds} seconds`,
};

/** A schema's problem in words for a person: its own where it has any, or what the field needs. */
function inWords(field: string, issue: { message: string; code?: unknown; maximum?: unknown }) {
	const ranged = RANGES[field];
	if (ranged) return ranged;
	if (issue.code === "too_big") return `Use at most ${issue.maximum} characters`;
	if (/^(Too small|Too big|Invalid input)/.test(issue.message)) {
		return MISSING[field] ?? "Fill this in";
	}
	return field === "path" && issue.code !== "custom" ? (MISSING.path ?? "") : issue.message;
}

/** Everything that keeps the draft from being saved; the first problem of each field. */
export function flowProblems(draft: DraftFlow): FlowProblems {
	const problems = new Map<string, string>();
	const read = zodSafeParse(flowDefinition, cleanFlow(draft));
	if (read.success) return problems;
	for (const issue of read.error.issues) {
		const [top, index, field] = issue.path;
		const inStep = top === "steps" && index !== undefined;
		const named = String((inStep ? field : issue.path.at(-1)) ?? "steps");
		const at = inStep ? `steps.${String(index)}.${named}` : named;
		if (!problems.has(at)) problems.set(at, inWords(named, issue));
	}
	return problems;
}

/** The fields of one step that are wrong. */
export function problemsOf(problems: FlowProblems, index: number): FlowProblems {
	const prefix = `steps.${index}.`;
	return new Map(
		[...problems].flatMap(([at, message]) =>
			at.startsWith(prefix) ? [[at.slice(prefix.length), message] as const] : [],
		),
	);
}

const empty = (name: string): DraftFlow => ({
	format: FLOW_FORMAT,
	name,
	trigger: { kind: "manual" },
	steps: [],
});

/** A flow that is ready but for what only the workspace knows: its agent, its team. */
export interface ReadyFlow {
	id: "release" | "form" | "summary";
	title: string;
	text: string;
	make: (choices: FlowChoices, timeZone: string) => DraftFlow;
}

export const READY_FLOWS: readonly ReadyFlow[] = [
	{
		id: "release",
		title: "Release announcement",
		text: "A new release comes in, an agent drafts the announcement, and a person approves it before it is sent on.",
		make: (choices) => ({
			...empty("Release announcement"),
			trigger: { kind: "webhook" },
			steps: [
				{
					id: "draft",
					name: "Draft the announcement",
					kind: "agent",
					agentId: choices.agents[0]?.id ?? "",
					prompt:
						"Write a short announcement of this release for the people who use the product: what is new and what it means for them. Answer with the announcement alone.\n\n{{input}}",
				},
				{
					id: "approval",
					name: "Approve the announcement",
					kind: "approval",
					message: "Send this announcement?\n\n{{steps.draft.text}}",
					approver: "admin",
					expiresSeconds: 7 * 24 * 60 * 60,
				},
				{
					id: "send",
					name: "Send it on",
					kind: "http",
					method: "POST",
					url: "",
					headers: [{ name: "Content-Type", value: "application/json" }],
					body: '{"text": "{{steps.draft.text}}"}',
					timeoutSeconds: 30,
				},
			],
		}),
	},
	{
		id: "form",
		title: "Form answers to issues",
		text: "Someone fills in a form, and their answer becomes an issue in Gateweave Track.",
		make: (choices) => ({
			...empty("Form answers to issues"),
			trigger: { kind: "webhook" },
			steps: [
				{
					id: "issue",
					name: "Create the issue",
					kind: "create_issue",
					serverId: choices.servers[0]?.id ?? "",
					team: "",
					title: "New form answer",
					description: "{{input}}",
				},
			],
		}),
	},
	{
		id: "summary",
		title: "Weekly summary",
		text: "Every Monday morning, an agent sums up the week before.",
		make: (choices, timeZone) => ({
			...empty("Weekly summary"),
			trigger: { kind: "schedule", schedule: { cron: "0 9 * * 1", timeZone } },
			steps: [
				{
					id: "summary",
					name: "Write the summary",
					kind: "agent",
					agentId: choices.agents[0]?.id ?? "",
					prompt:
						"Sum up what changed in the past seven days: what was finished, what is still open and what needs a decision. Keep it to one page.",
				},
			],
		}),
	},
];

/** The draft a new flow begins with: a ready one by its id, or an empty one. */
export function firstDraft(from: string | undefined, choices: FlowChoices, zone: string) {
	return READY_FLOWS.find(({ id }) => id === from)?.make(choices, zone) ?? empty("");
}

/** What the steps of an approval's action are, once their ids are names. */
export function nameOfChoice(
	choices: FlowChoices,
	step: FlowStep,
): { label: string; name: string } | null {
	const in_ = (list: { id: string; name: string }[], id: string, gone: string) =>
		list.find((each) => each.id === id)?.name ?? gone;
	if (step.kind === "agent") {
		return { label: "Agent", name: in_(choices.agents, step.agentId, "An agent that was removed") };
	}
	if (step.kind === "create_issue" || step.kind === "update_issue") {
		return {
			label: "Track server",
			name: in_(choices.servers, step.serverId, "A server that was removed"),
		};
	}
	return null;
}

const SPANS = [
	["day", 24 * 60 * 60],
	["hour", 60 * 60],
	["minute", 60],
	["second", 1],
] as const;
export type SpanUnit = (typeof SPANS)[number][0];

export const SPAN_SECONDS = Object.fromEntries(SPANS) as Record<SpanUnit, number>;

/** A time in the largest unit that says it in whole numbers: 7200 is 2 hours. */
export function spanOf(seconds: number): { count: number; unit: SpanUnit } {
	const [unit, size] = SPANS.find(([, each]) => seconds >= each && seconds % each === 0) ?? [
		"second",
		1,
	];
	return { count: seconds / size, unit };
}

export function spanText(seconds: number): string {
	const { count, unit } = spanOf(seconds);
	return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

const TESTS = { equals: "is", not_equals: "is not", contains: "contains", exists: "is there" };
export const CONDITION_TESTS = Object.entries(TESTS) as [keyof typeof TESTS, string][];

/** One line on what a step does, for the closed list. */
export function stepSummary(step: DraftStep, choices: FlowChoices): string {
	switch (step.kind) {
		case "agent":
			return choices.agents.find(({ id }) => id === step.agentId)?.name ?? "No agent chosen";
		case "http":
			return `${step.method} ${step.url || "no address yet"}`;
		case "wait":
			return Number.isFinite(step.seconds) ? spanText(step.seconds) : "No time chosen";
		case "condition":
			return step.path
				? [step.path, TESTS[step.test], step.test === "exists" ? "" : `"${step.value ?? ""}"`]
						.join(" ")
						.trim()
				: "No value chosen";
		case "approval":
			return step.approver === "member" ? "Any member answers" : "An owner or admin answers";
		case "create_issue":
			return step.team ? `In team ${step.team}` : "No team yet";
		case "update_issue":
			return step.issue || "No issue yet";
	}
}

/** What a person wrote to start a run with, as JSON text: JSON stays as it is, a text is one. */
export function inputJson(text: string): string {
	try {
		JSON.parse(text);
		return text;
	} catch {
		return JSON.stringify(text);
	}
}
