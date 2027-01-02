import { type FlowDefinitionInput, flowDefinition } from "@gateweave/agents-model";
import { zodSafeParse } from "@gateweave/agents-model/schema";
import { describe, expect, it } from "vitest";
import {
	cleanFlow,
	type DraftStep,
	type FlowChoices,
	firstDraft,
	flowProblems,
	inputJson,
	moveStep,
	newStep,
	READY_FLOWS,
	readsInput,
	STEP_KINDS,
	type StepKind,
	spanOf,
	valuesBefore,
} from "./flow-form";

const choices: FlowChoices = {
	agents: [{ id: "agent-1", name: "Writer" }],
	secrets: [],
	servers: [{ id: "server-1", name: "Track" }],
};
const nothing: FlowChoices = { agents: [], secrets: [], servers: [] };

const flow = (...steps: DraftStep[]): FlowDefinitionInput => ({
	format: 1,
	name: "Flow",
	trigger: { kind: "manual" },
	steps,
});
const agent = (id: string, prompt: string): DraftStep => ({
	id,
	kind: "agent",
	agentId: "agent-1",
	prompt,
});

describe("what is wrong with a flow", () => {
	it("is said beside the field that is wrong, in words for a person", () => {
		const kinds = Object.keys(STEP_KINDS) as StepKind[];
		const steps: DraftStep[] = [];
		for (const kind of kinds) steps.push(newStep(kind, steps, nothing));
		const problems = Object.fromEntries(flowProblems({ ...flow(...steps), name: " " }));
		expect(problems).toEqual({
			name: "Fill this in",
			"steps.0.agentId": "Choose an agent",
			"steps.0.prompt": "Fill this in",
			"steps.1.message": "Fill this in",
			"steps.2.serverId": "Choose a Gateweave Track server",
			"steps.2.team": "Fill this in",
			"steps.2.title": "Fill this in",
			"steps.3.serverId": "Choose a Gateweave Track server",
			"steps.3.issue": "Fill this in",
			"steps.3.status": "Give a status or a comment",
			"steps.4.url": "Fill this in",
			"steps.5.path": "Choose the value to check",
		});
	});

	it("names the text that reads a step which comes later or was removed", () => {
		const first = agent("first", "Go");
		const second = agent("second", "Use {{steps.first.text}}");
		expect(flowProblems(flow(first, second)).size).toBe(0);
		const turned = flowProblems(flow(...moveStep([first, second], 1, 0)));
		expect([...turned]).toEqual([
			["steps.0.prompt", "steps.first.text reads a step that has not run yet"],
		]);
		expect([...flowProblems(flow(second)).keys()]).toEqual(["steps.0.prompt"]);
	});

	it("covers the schedule, an emptied time and a list without steps", () => {
		const cron = { kind: "schedule" as const, schedule: { cron: "often", timeZone: "UTC" } };
		expect(flowProblems({ ...flow(agent("a", "Go")), trigger: cron }).has("cron")).toBe(true);
		const wait: DraftStep = { id: "wait", kind: "wait", seconds: Number.NaN };
		expect(flowProblems(flow(wait)).get("steps.0.seconds")).toBe(
			"Choose a time from 1 second to 30 days",
		);
		expect(flowProblems(flow()).get("steps")).toBe("Add a step");
	});

	it("asks for a credential to be a secret, beside the headers", () => {
		const request: DraftStep = {
			id: "send",
			kind: "http",
			method: "POST",
			url: "https://example.com",
			headers: [{ name: "Authorization", value: "Bearer abc" }],
		};
		expect(flowProblems(flow(request)).get("steps.0.headers")).toMatch(/environment set/);
	});
});

it("leaves out what was left empty, and a body that is not sent", () => {
	const cleaned = cleanFlow(
		flow(
			{ id: "u", kind: "update_issue", serverId: "s", issue: "WEB-1", status: " ", comment: "Hi" },
			{ id: "g", name: " ", kind: "http", method: "GET", url: "https://a.test", body: "hidden" },
		),
	);
	expect(cleaned.steps[0]).toMatchObject({ status: undefined, comment: "Hi" });
	expect(cleaned.steps[1]).toMatchObject({ name: undefined, body: undefined });
});

it("gives every step an id of its own, so that its results can be read", () => {
	const steps: DraftStep[] = [];
	for (let n = 0; n < 3; n++) steps.push(newStep("agent", steps, choices));
	expect(steps.map(({ id }) => id)).toEqual(["agent", "agent_2", "agent_3"]);
	const without = steps.toSpliced(1, 1);
	expect(newStep("agent", without, choices).id).toBe("agent_2");
});

it("offers only what comes before a step, under the paths the schema takes", () => {
	const steps = [agent("one", "Go"), agent("two", "Go"), agent("three", "Go")];
	const values = valuesBefore(steps, 1).map(({ path }) => path);
	expect(values).toEqual(["input", "steps.one.text"]);
	for (const path of values) {
		expect(flowProblems(flow(steps[0] as DraftStep, agent("two", `{{${path}}}`))).size).toBe(0);
	}
});

it("moves a step by one place, and not past either end", () => {
	const list = ["a", "b", "c"];
	expect(moveStep(list, 2, 1)).toEqual(["a", "c", "b"]);
	expect(moveStep(list, 0, -1)).toBe(list);
	expect(moveStep(list, 2, 3)).toBe(list);
});

describe("the ready flows", () => {
	it("need nothing but what only the workspace knows", () => {
		const open = Object.fromEntries(
			READY_FLOWS.map(({ id, make }) => [
				id,
				[...flowProblems(make(choices, "Europe/Istanbul")).keys()],
			]),
		);
		expect(open).toEqual({ release: ["steps.2.url"], form: ["steps.0.team"], summary: [] });
	});

	it("have a person approve a release before anything is sent", () => {
		const { steps } = firstDraft("release", choices, "UTC");
		expect(steps.map(({ kind }) => kind)).toEqual(["agent", "approval", "http"]);
	});

	it("are nothing when the address names another", () => {
		expect(firstDraft("constructor", choices, "UTC").steps).toEqual([]);
	});

	it("keep what came from outside apart, in the texts that read it", () => {
		const release = firstDraft("release", choices, "UTC");
		expect(readsInput(release)).toBe(true);
		expect(readsInput(firstDraft("summary", choices, "UTC"))).toBe(false);
	});
});

it("sends a text as JSON text, and JSON as it is", () => {
	expect(inputJson("Version 2")).toBe('"Version 2"');
	expect(inputJson('{"version": 2}')).toBe('{"version": 2}');
});

it("says a time in the largest unit that fits", () => {
	expect(spanOf(7200)).toEqual({ count: 2, unit: "hour" });
	expect(spanOf(7 * 86_400)).toEqual({ count: 7, unit: "day" });
	expect(spanOf(90)).toEqual({ count: 90, unit: "second" });
});

it("keeps a valid draft valid once it is cleaned", () => {
	for (const { make } of READY_FLOWS) {
		const draft = make(choices, "UTC");
		const filled = {
			...draft,
			steps: draft.steps.map((step) =>
				step.kind === "http"
					? { ...step, url: "https://example.com" }
					: step.kind === "create_issue"
						? { ...step, team: "WEB" }
						: step,
			),
		};
		expect(zodSafeParse(flowDefinition, cleanFlow(filled)).success).toBe(true);
	}
});
