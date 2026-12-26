import * as v from "valibot";
import { expect, it } from "vitest";
import {
	assigneeNameOf,
	assigneeSkip,
	eventType,
	issueOfEvent,
	labelSkip,
	nextScheduledRun,
	scheduleEvent,
	scheduleProblem,
	triggerInput,
	triggerMessage,
	triggerOf,
	triggerPatch,
	triggerSecret,
	triggerStarter,
} from "../src";
import { zodIssue } from "../src/zod-issue";

/** The first problem, in zod's words, or undefined when the value is taken. */
function firstProblem(schema: v.GenericSchema, value: unknown) {
	const read = v.safeParse(schema, value);
	return read.success ? undefined : zodIssue(read.issues[0]);
}

const EVENT = JSON.stringify({
	type: "issue.created",
	data: { title: "Login fails", labels: ["bug"], assignee: null },
});

it("fills the prompt from the event, and adds the event as it came", () => {
	const message = triggerMessage("Triage {{ data.title }} ({{data.labels}}).", EVENT);
	expect(message).toBe(
		`Triage Login fails (["bug"]).\n\nThe event, as it was sent:\n\n\`\`\`json\n${EVENT}\n\`\`\``,
	);
	// What the event does not hold is left out, prototype keys included.
	expect(triggerMessage("{{data.assignee}}|{{data.nope.deeper}}|{{constructor}}", EVENT)).toMatch(
		/^\|\|\n/,
	);
	expect(triggerMessage("Look at {{data}}", "not json")).toBe(
		"Look at \n\nThe event, as it was sent:\n\n```text\nnot json\n```",
	);
});

it("reads the event's type, when it has one", () => {
	expect(eventType(EVENT)).toBe("issue.created");
	expect(eventType(JSON.stringify({ type: 3 }))).toBeNull();
	expect(eventType("null")).toBeNull();
	expect(eventType("not json")).toBeNull();
});

it("names a trigger as the starter of its runs, and reads it back", () => {
	expect(triggerOf(triggerStarter("abc"))).toBe("abc");
	expect(triggerOf("user-ada")).toBeNull();
});

it("takes a sender's secret only as Standard Webhooks writes it", () => {
	const secret = "whsec_YSBzZW5kZXIncyBzZWNyZXQsIDMyIGJ5dGVzIGxvbmc=";
	expect(v.parse(triggerSecret, ` ${secret} `)).toBe(secret);
	expect(v.safeParse(triggerSecret, "whsec_short").success).toBe(false);
	expect(v.safeParse(triggerSecret, secret.replace("whsec_", "")).success).toBe(false);
});

it("starts on every event unless given event types, which it trims", () => {
	const input = {
		name: "New issues",
		prompt: "Triage it",
		target: { kind: "agent", agentId: "a" },
	};
	expect(v.parse(triggerInput, input).events).toBeNull();
	expect(v.parse(triggerInput, { ...input, events: [" issue.created "] }).events).toEqual([
		"issue.created",
	]);
	// A patch leaves the events alone, or sets them, or takes every event again.
	expect(v.parse(triggerPatch, {}).events).toBeUndefined();
	expect(v.parse(triggerPatch, { events: null }).events).toBeNull();
	expect(
		firstProblem(triggerPatch, {
			events: Array(21)
				.fill(0)
				.map((_, i) => `e${i}`),
		})?.message,
	).toBe("A trigger can start on up to 20 event types");
});

const NOW = Date.parse("2026-10-29T12:00:00Z");
const target = { kind: "agent", agentId: "agent-1" } as const;

it("reads a schedule in its time zone, summer time or not", () => {
	const weekdays = { cron: "0 9 * * 1-5", timeZone: "Europe/Istanbul" };
	expect(new Date(nextScheduledRun(weekdays, NOW) ?? 0).toISOString()).toBe(
		"2026-10-30T06:00:00.000Z",
	);
	// New York leaves summer time on 1 November: 1:30 moves from 5:30 to 6:30 UTC.
	const nightly = { cron: "30 1 * * *", timeZone: "America/New_York" };
	const runs: string[] = [];
	for (let at = NOW, step = 0; step < 4; step++) {
		at = nextScheduledRun(nightly, at) ?? 0;
		runs.push(new Date(at).toISOString());
	}
	expect(runs).toEqual([
		"2026-10-30T05:30:00.000Z",
		"2026-10-31T05:30:00.000Z",
		"2026-11-01T05:30:00.000Z",
		"2026-11-02T06:30:00.000Z",
	]);
});

it("refuses schedules that are not five fields, never run, run too often or have no time zone", () => {
	const problem = (cron: string, timeZone = "UTC") => scheduleProblem({ cron, timeZone }, NOW);
	expect(problem("*/5 * * * *")).toBeNull();
	expect(problem("0 9 * * 1-5", "Europe/Istanbul")).toBeNull();
	expect(problem("0 9 * *")).toMatch(/^Write the schedule as a cron expression of five fields/);
	expect(problem("0 0 9 * * *")).toMatch(/five fields/);
	expect(problem("61 * * * *")).toMatch(/Invalid value for minute/);
	expect(problem("0 0 30 2 *")).toBe("This schedule never runs");
	expect(problem("*/2 * * * *")).toBe("A schedule can run at most every 5 minutes");
	// Every minute, but only on the first of the month.
	expect(problem("* * 1 * *")).toBe("A schedule can run at most every 5 minutes");
	expect(problem("0 9 * * *", "Mars/Olympus")).toMatch(/^Mars\/Olympus is not a time zone/);
});

it("takes a schedule or event types on a trigger, not both", () => {
	const schedule = { cron: "0 9 * * 1-5", timeZone: "Europe/Istanbul" };
	const base = { name: "Standup", prompt: "Sum up yesterday", target };
	expect(v.parse(triggerInput, { ...base, schedule })).toMatchObject({ schedule, events: null });
	expect(v.parse(triggerInput, base).schedule).toBeNull();
	expect(v.safeParse(triggerInput, { ...base, schedule, events: ["issue.created"] }).success).toBe(
		false,
	);
	expect(
		firstProblem(triggerInput, { ...base, schedule: { cron: "* * * * *", timeZone: "UTC" } }),
	).toMatchObject({
		path: ["schedule", "cron"],
		message: "A schedule can run at most every 5 minutes",
	});
	expect(v.safeParse(triggerPatch, { schedule, events: ["issue.created"] }).success).toBe(false);
	expect(v.parse(triggerPatch, { schedule: null, events: ["issue.created"] })).toMatchObject({
		schedule: null,
	});
});

it("gives a schedule's run an event a prompt can read", () => {
	const schedule = { cron: "0 9 * * 1-5", timeZone: "Europe/Istanbul" };
	const at = Date.parse("2026-10-30T06:00:00Z");
	const event = scheduleEvent(schedule, at);
	expect(eventType(event)).toBe("schedule");
	expect(triggerMessage("Standup for {{data.scheduledFor}}", event)).toMatch(
		/^Standup for 2026-10-30T06:00:00\.000Z\n/,
	);
});

const AGENT = { id: "label-agent", name: "agent" };
const NOT_ABOUT_AN_ISSUE =
	"It starts runs only on issues labeled agent, and the event is not about an issue";

/** A Gateweave Track webhook body about one issue, with the issue's labels as of the event. */
function about(type: string, labels: unknown[], rest: Record<string, unknown> = {}): string {
	return JSON.stringify({
		type,
		timestamp: "2026-10-29T12:00:00.000Z",
		data: { issue: { id: "TST-1", title: "Login fails", labels }, ...rest },
	});
}

it("starts runs on issues with the label, in any case, and says why it skips the rest", () => {
	expect(labelSkip("agent", about("issue.created", [AGENT]))).toBeNull();
	expect(labelSkip(" Agent ", about("issue.created", [{ id: "x", name: "AGENT" }]))).toBeNull();
	expect(labelSkip("agent", about("issue.created", [{ id: "bug", name: "bug" }]))).toBe(
		"It starts runs only on issues labeled agent",
	);
	expect(labelSkip("agent", about("issue.created", []))).toBe(
		"It starts runs only on issues labeled agent",
	);
});

it("on issue.updated, starts only when the label was just added", () => {
	const added = about("issue.updated", [{ id: "bug", name: "bug" }, AGENT], {
		updatedFrom: { labelIds: ["bug"] },
	});
	expect(labelSkip("agent", added)).toBeNull();

	const kept = about("issue.updated", [AGENT], { updatedFrom: { labelIds: ["label-agent"] } });
	expect(labelSkip("agent", kept)).toBe("The label agent was on the issue already");

	// Only the title changed: no labels were touched, so nothing is added.
	const title = about("issue.updated", [AGENT], { updatedFrom: { title: "Login" } });
	expect(labelSkip("agent", title)).toBe("The label agent was on the issue already");
});

it("starts on a comment on a labeled issue, and skips an event that is not about an issue", () => {
	expect(labelSkip("agent", about("comment.created", [AGENT]))).toBeNull();
	expect(labelSkip("agent", JSON.stringify({ type: "proposal.created", data: {} }))).toBe(
		NOT_ABOUT_AN_ISSUE,
	);
	expect(labelSkip("agent", "not json")).toBe(NOT_ABOUT_AN_ISSUE);
	// Whatever the sender sent is checked before it is used.
	expect(labelSkip("agent", about("issue.created", ["agent"]))).toBe(
		"It starts runs only on issues labeled agent",
	);
	expect(labelSkip("agent", JSON.stringify({ data: { issue: null } }))).toBe(NOT_ABOUT_AN_ISSUE);
});

it("trims a trigger's label, refuses an empty one, and refuses one on a schedule", () => {
	const schedule = { cron: "0 9 * * 1-5", timeZone: "Europe/Istanbul" };
	const base = { name: "Agent issues", prompt: "Work on it", target };
	expect(v.parse(triggerInput, { ...base, label: " agent " })).toMatchObject({ label: "agent" });
	expect(v.parse(triggerInput, base).label).toBeNull();
	expect(v.safeParse(triggerInput, { ...base, label: "   " }).success).toBe(false);
	expect(v.safeParse(triggerInput, { ...base, label: "x".repeat(101) }).success).toBe(false);
	expect(firstProblem(triggerInput, { ...base, schedule, label: "agent" })).toMatchObject({
		path: ["label"],
		message: "A scheduled trigger starts on its schedule, not on labels",
	});
	expect(v.parse(triggerPatch, { label: " agent " }).label).toBe("agent");
	expect(v.parse(triggerPatch, { label: null }).label).toBeNull();
	expect(v.safeParse(triggerPatch, { schedule, label: "agent" }).success).toBe(false);
	expect(v.safeParse(triggerPatch, { schedule, label: null }).success).toBe(true);
});

/** A Gateweave Track webhook body about an issue, with its assignee as of the event. */
function assigned(type: string, assigneeId: unknown, rest: Record<string, unknown> = {}): string {
	return JSON.stringify({
		type,
		timestamp: "2026-10-31T12:00:00.000Z",
		data: { issue: { id: "issue-1", key: "ENG-1", assigneeId }, ...rest },
	});
}

it("starts runs on issues assigned to the member, and on issue.updated only when just assigned", () => {
	expect(assigneeSkip("coder", assigned("issue.created", "coder"))).toBeNull();
	expect(assigneeSkip("coder", assigned("issue.created", "maya"))).toBe(
		"The issue is not assigned to its member",
	);
	expect(assigneeSkip("coder", assigned("issue.created", null))).toBe(
		"The issue is not assigned to its member",
	);

	// Assigned now, from nobody or from someone else.
	for (const before of [null, "maya"]) {
		const update = assigned("issue.updated", "coder", { updatedFrom: { assigneeId: before } });
		expect(assigneeSkip("coder", update)).toBeNull();
	}
	// It was the member's already, and only the title changed.
	const edited = assigned("issue.updated", "coder", { updatedFrom: { title: "Login" } });
	expect(assigneeSkip("coder", edited)).toBe("The issue was assigned to its member already");
	// Taken away from the member.
	const taken = assigned("issue.updated", "maya", { updatedFrom: { assigneeId: "coder" } });
	expect(assigneeSkip("coder", taken)).toBe("The issue is not assigned to its member");
});

it("starts again when a Track source reopens the member's issue, and on nothing else a source does", () => {
	const source = { id: "source", name: "Guard", type: "system" };
	const event = (
		updatedFrom: unknown,
		state: unknown,
		actor: unknown = source,
		assignee = "coder",
	) =>
		JSON.stringify({
			type: "issue.updated",
			timestamp: "2026-11-20T12:00:00.000Z",
			data: {
				actor,
				issue: { id: "issue-1", key: "TST-8", assigneeId: assignee, signal: { key: "k", state } },
				updatedFrom,
			},
		});
	// The finding came back after the issue was completed.
	expect(assigneeSkip("coder", event({ status: "done" }, "open"))).toBeNull();
	const already = "The issue was assigned to its member already";
	// The source closing the issue, or raising its priority, is not a new task.
	expect(assigneeSkip("coder", event({ status: "todo" }, "cleared"))).toBe(already);
	expect(assigneeSkip("coder", event({ status: "todo" }, "dismissed"))).toBe(already);
	expect(assigneeSkip("coder", event({ priority: 3 }, "open"))).toBe(already);
	// Only Track's source reopens: a person, an agent or Track otherwise moving it back does not.
	for (const actor of [
		{ id: "maya", name: "Maya", type: "person" },
		{ id: "triage", name: "Triage", type: "agent" },
		{ id: "github", name: "GitHub", type: "system" },
		{ id: "source", name: "Guard", type: "person" },
		"source",
		null,
	]) {
		expect(assigneeSkip("coder", event({ status: "done" }, "open", actor))).toBe(already);
	}
	// Someone else's issue stays someone else's.
	expect(assigneeSkip("coder", event({ status: "done" }, "open", source, "maya"))).toBe(
		"The issue is not assigned to its member",
	);
	// Whatever the sender sent is checked before it is used.
	expect(assigneeSkip("coder", event(["status"], "open"))).toBe(already);
	expect(assigneeSkip("coder", event({ status: "done" }, ["open"]))).toBe(already);
});

it("starts on a person's comment on the member's issue, and skips what is not about an issue", () => {
	const by = (type: unknown) => ({ actor: { id: "a", name: "A", type }, comment: { body: "Hi" } });
	expect(assigneeSkip("coder", assigned("comment.created", "coder", by("person")))).toBeNull();
	// Another agent's comment, Track's own, or one that does not say who wrote it starts nothing,
	// so two agents cannot keep each other going.
	for (const rest of [by("agent"), by("system"), by(["person"]), {}]) {
		expect(assigneeSkip("coder", assigned("comment.created", "coder", rest))).toBe(
			"Only a person's comment starts a run, not an agent's or Track's",
		);
	}
	expect(assigneeSkip("coder", assigned("comment.created", "maya", by("person")))).toBe(
		"The issue is not assigned to its member",
	);
	const notAboutAnIssue =
		"It starts runs only on issues assigned to its member, and the event is not about an issue";
	expect(assigneeSkip("coder", JSON.stringify({ type: "schedule", data: {} }))).toBe(
		notAboutAnIssue,
	);
	expect(assigneeSkip("coder", "not json")).toBe(notAboutAnIssue);
	// Whatever the sender sent is checked before it is used.
	expect(assigneeSkip("coder", assigned("issue.created", ["coder"]))).toBe(
		"The issue is not assigned to its member",
	);
	const odd = assigned("issue.updated", "coder", { updatedFrom: ["assigneeId"] });
	expect(assigneeSkip("coder", odd)).toBe("The issue was assigned to its member already");
});

it("trims a trigger's assignee, refuses what is not an id, and refuses one on a schedule", () => {
	const schedule = { cron: "0 9 * * 1-5", timeZone: "Europe/Istanbul" };
	const base = { name: "Assigned issues", prompt: "Work on it", target };
	expect(v.parse(triggerInput, { ...base, assignee: " Ab3_x-9 " })).toMatchObject({
		assignee: "Ab3_x-9",
	});
	expect(v.parse(triggerInput, base).assignee).toBeNull();
	for (const assignee of ["   ", "has space", "x".repeat(65), "maya@example.com"]) {
		expect(v.safeParse(triggerInput, { ...base, assignee }).success).toBe(false);
	}
	expect(firstProblem(triggerInput, { ...base, schedule, assignee: "coder" })).toMatchObject({
		path: ["assignee"],
		message: "A scheduled trigger starts on its schedule, not on assignees",
	});
	expect(v.parse(triggerPatch, { assignee: null }).assignee).toBeNull();
	expect(v.safeParse(triggerPatch, { schedule, assignee: "coder" }).success).toBe(false);
	expect(v.safeParse(triggerPatch, { schedule, assignee: null }).success).toBe(true);
});

it("takes a name for a trigger's assignee only with the assignee", () => {
	const base = { name: "Assigned issues", prompt: "Work on it", target };
	expect(
		v.parse(triggerInput, { ...base, assignee: "coder", assigneeName: "  Coder " }),
	).toMatchObject({ assignee: "coder", assigneeName: "Coder" });
	expect(v.parse(triggerInput, { ...base, assignee: "coder" }).assigneeName).toBeNull();
	for (const assigneeName of ["   ", "x".repeat(201)]) {
		expect(v.safeParse(triggerInput, { ...base, assignee: "coder", assigneeName }).success).toBe(
			false,
		);
	}
	expect(firstProblem(triggerInput, { ...base, assigneeName: "Coder" })).toMatchObject({
		path: ["assigneeName"],
		message: "Give the member's id with their name",
	});
	expect(v.parse(triggerPatch, { assignee: "maya" }).assigneeName).toBeUndefined();
	expect(v.safeParse(triggerPatch, { assignee: null, assigneeName: "Maya" }).success).toBe(false);
	expect(v.safeParse(triggerPatch, { assignee: null, assigneeName: null }).success).toBe(true);
});

it("reads what an event calls the member an issue is assigned to", () => {
	const about = (assignee: unknown) =>
		JSON.stringify({ type: "issue.updated", data: { issue: { id: "issue-1", assignee } } });
	expect(assigneeNameOf("coder", about({ id: "coder", name: " Coder Bot " }))).toBe("Coder Bot");
	// Someone else's issue, nobody's, or a name that is not one, names no one.
	expect(assigneeNameOf("coder", about({ id: "maya", name: "Maya" }))).toBeNull();
	expect(assigneeNameOf("coder", about(null))).toBeNull();
	for (const name of [7, "  ", "x".repeat(201)]) {
		expect(assigneeNameOf("coder", about({ id: "coder", name }))).toBeNull();
	}
	expect(assigneeNameOf("coder", "not json")).toBeNull();
	expect(assigneeNameOf("coder", JSON.stringify({ type: "schedule", data: {} }))).toBeNull();
});

it("names the issue an event is about across workspaces, and nothing for other events", () => {
	const about = (data: unknown) => JSON.stringify({ type: "comment.created", data });
	expect(
		issueOfEvent(about({ workspace: { id: "w-1" }, issue: { id: "issue-1", key: " ENG-1 " } })),
	).toEqual({ subject: "w-1:issue-1", key: "ENG-1" });
	expect(issueOfEvent(about({ workspace: { id: "w-1" }, issue: { id: "issue-1" } }))).toEqual({
		subject: "w-1:issue-1",
		key: null,
	});
	// The same issue id in another workspace is another issue.
	expect(issueOfEvent(about({ workspace: { id: "w-2" }, issue: { id: "issue-1" } }))?.subject).toBe(
		"w-2:issue-1",
	);
	// Whatever the sender sent is checked before it is used.
	for (const data of [
		{ issue: { id: "issue-1" } },
		{ workspace: { id: "w-1" } },
		{ workspace: { id: "w-1" }, issue: { id: 7 } },
		{ workspace: { id: "w-1" }, issue: { id: "" } },
		{ workspace: { id: "w-1" }, issue: { id: "x".repeat(65) } },
		{ workspace: "w-1", issue: { id: "issue-1" } },
	]) {
		expect(issueOfEvent(about(data))).toBeNull();
	}
	expect(issueOfEvent(scheduleEvent({ cron: "0 9 * * *", timeZone: "UTC" }, 0))).toBeNull();
	expect(issueOfEvent("not json")).toBeNull();
});

it("keeps a conversation per issue only when asked, and never on a schedule", () => {
	const schedule = { cron: "0 9 * * 1-5", timeZone: "Europe/Istanbul" };
	const base = { name: "Assigned issues", prompt: "Work on it", target };
	expect(v.parse(triggerInput, base).perIssue).toBe(false);
	expect(v.parse(triggerInput, { ...base, perIssue: true }).perIssue).toBe(true);
	expect(firstProblem(triggerInput, { ...base, schedule, perIssue: true })).toMatchObject({
		path: ["perIssue"],
		message: "A scheduled trigger's runs are about no issue, so each has its own conversation",
	});
	expect(v.safeParse(triggerPatch, { schedule, perIssue: true }).success).toBe(false);
	expect(v.safeParse(triggerPatch, { schedule, perIssue: false }).success).toBe(true);
});
