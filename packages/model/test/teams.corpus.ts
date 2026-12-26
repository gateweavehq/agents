/**
 * What owners and admins type for a project or a team (a name and a description), a change to a
 * project, a new team's lead, and the members, edges and lead a team page sends. What zod's
 * projectInput, projectPatch, newTeamInput and teamGraphInput made of each (their problems, or the
 * value kept) was recorded on the parent of the commit that added this file (AGT-391) in
 * teams.cases.json, in this order. teamInput is projectInput. The web forms reuse these.
 */

const EMOJI = "\u{1F600}";
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const text = (n: number, char = "a") => char.repeat(n);
/** Text either side of a limit, counted in characters and in code points. */
const around = (limit: number): unknown[] => [
	text(limit),
	text(limit + 1),
	text(limit, EMOJI),
	text(limit + 1, EMOJI),
];

export const PROJECT_NAMES: readonly unknown[] = [
	"Billing",
	"  Billing  ",
	"\tBilling\n",
	"",
	"   ",
	...around(100),
	` ${text(100)} `,
	...OTHER,
];
export const PROJECT_DESCRIPTIONS: readonly unknown[] = [
	"Our billing services",
	"  padded  ",
	"",
	"   ",
	null,
	...around(2000),
	` ${text(2000)} `,
	...OTHER,
];
export const MEMBER_IDS: readonly unknown[] = ["a-1", "  a-1  ", "", ...around(64), ...OTHER];
const MEMBER_KINDS: readonly unknown[] = ["agent", "team", "", "Agent", "user", ...OTHER];
const EDGE_KINDS: readonly unknown[] = ["delegate", "ask", "report", "", "Ask", "tell", ...OTHER];

const agent = (id: unknown) => ({ kind: "agent", id });
const team = (id: unknown) => ({ kind: "team", id });
const edge = (from: unknown, to: unknown, kind: unknown = "delegate") => ({ from, to, kind });
/** `n` agents, a-1 to a-n. */
const agents = (n: number) => Array.from({ length: n }, (_, i) => agent(`a-${i + 1}`));
/** `n` edges, each between two of `agents(20)` and no two alike. */
const edges = (n: number) =>
	Array.from({ length: 20 }, (_, i) => i + 1)
		.flatMap((from) =>
			Array.from({ length: 20 }, (_, i) => i + 1)
				.filter((to) => to !== from)
				.map((to) => edge(`a-${from}`, `a-${to}`)),
		)
		.slice(0, n);

/** A team of two agents and a team, led by a-1. */
export const goodGraph = () => ({
	lead: "a-1",
	members: [agent("a-1"), agent("a-2"), team("t-1")],
	edges: [edge("a-1", "a-2"), edge("a-1", "t-1", "ask"), edge("a-2", "a-1", "report")],
});

/** Graphs a team page might send, good and bad. */
export function graphs(): unknown[] {
	const g = goodGraph;
	const out: unknown[] = [g()];
	for (const lead of MEMBER_IDS) out.push({ ...g(), lead });
	out.push({ ...g(), lead: "t-1" });
	out.push({ ...g(), lead: "a-9" });
	for (const id of MEMBER_IDS) out.push({ ...g(), members: [...g().members, agent(id)] });
	for (const kind of MEMBER_KINDS) {
		out.push({ ...g(), members: [{ kind, id: "a-1" }, agent("a-2"), team("t-1")] });
	}
	for (const kind of EDGE_KINDS) out.push({ ...g(), edges: [edge("a-1", "a-2", kind)] });
	for (const from of MEMBER_IDS) out.push({ ...g(), edges: [edge(from, "a-2")] });
	for (const to of MEMBER_IDS) out.push({ ...g(), edges: [edge("a-1", to)] });
	out.push({ ...g(), members: [] });
	out.push({ ...g(), edges: [] });
	out.push({ lead: "a-1", members: agents(50), edges: [] });
	out.push({ lead: "a-1", members: agents(51), edges: [] });
	out.push({ lead: "a-1", members: [...agents(51), agent("a-1")], edges: [] });
	out.push({ lead: "a-1", members: agents(20), edges: edges(200) });
	out.push({ lead: "a-1", members: agents(20), edges: edges(201) });
	out.push({ lead: "a-1", members: agents(20), edges: [...edges(201), edge("a-1", "a-1")] });
	out.push({ ...g(), members: [agent("a-1"), agent("a-1"), agent("a-2"), team("t-1")] });
	out.push({ ...g(), members: [agent("a-1"), team("a-1")] });
	out.push({ ...g(), edges: [edge("a-1", "a-2"), edge("a-1", "a-2")] });
	out.push({ ...g(), edges: [edge("a-1", "a-2"), edge("a-1", "a-2", "ask")] });
	out.push({ ...g(), edges: [edge("a-1", "a-1")] });
	out.push({ ...g(), edges: [edge("a-1", "x-9"), edge("x-9", "a-1")] });
	out.push({
		lead: "t-1",
		members: g().members,
		edges: [edge("a-1", "a-1"), edge("a-1", "z-1"), edge("a-2", "a-2"), edge("a-1", "a-1")],
	});
	// A failed check inside a member or an edge, with a problem for the list or the team.
	out.push({ ...g(), members: [agent("a-1"), agent(text(65)), agent(text(65))] });
	out.push({ ...g(), edges: [edge("a-1", text(65)), edge("a-1", text(65))] });
	out.push({ lead: text(65), members: [agent(text(65))], edges: [edge(text(65), text(65))] });
	out.push({ lead: "", members: [agent("")], edges: [] });
	// A wrong type inside a member or an edge, with a problem for the list or the team.
	out.push({ ...g(), members: [agent("a-1"), agent("a-1"), { kind: "robot", id: "a-3" }] });
	out.push({ ...g(), members: [agent("a-1"), agent("a-1"), null] });
	out.push({ ...g(), members: [agent("a-1"), agent(5)] });
	out.push({ ...g(), edges: [edge("a-1", "a-2"), edge("a-1", "a-2"), { from: "a-1" }] });
	out.push({ ...g(), edges: [edge("a-1", "a-1"), edge("a-1", "a-2", "tell")] });
	out.push({ ...g(), lead: 5, edges: [edge("a-1", "a-1")] });
	out.push({ ...g(), lead: "t-1", members: "none" });
	out.push({ ...g(), lead: "t-1", edges: "none" });
	out.push({ ...g(), members: [{ ...agent("a-1"), name: "kept out" }, agent("a-2"), team("t-1")] });
	out.push({ ...g(), edges: [{ ...edge("a-1", "a-2"), label: "kept out" }] });
	for (const key of ["lead", "members", "edges"]) {
		const graph: Record<string, unknown> = g();
		delete graph[key];
		out.push(graph);
	}
	out.push({ ...g(), extra: "kept out" });
	out.push(...OTHER);
	return out;
}

export type TeamsCase = { schema: "project" | "patch" | "newTeam" | "graph"; value: unknown };

/** Each pool item in an otherwise good value, each key left out, a key not named, then the whole value replaced. */
export function teamsCases(): TeamsCase[] {
	const out: TeamsCase[] = [];
	const project = () => ({ name: "Billing", description: "Our billing services" });
	out.push({ schema: "project", value: project() });
	for (const name of PROJECT_NAMES) out.push({ schema: "project", value: { ...project(), name } });
	for (const description of PROJECT_DESCRIPTIONS) {
		out.push({ schema: "project", value: { ...project(), description } });
	}
	out.push({ schema: "project", value: { description: "Our billing services" } });
	out.push({ schema: "project", value: { name: "Billing" } });
	out.push({ schema: "project", value: { ...project(), extra: "kept out" } });
	out.push({ schema: "project", value: { name: "", description: text(2001) } });
	for (const whole of OTHER) out.push({ schema: "project", value: whole });

	out.push({ schema: "patch", value: {} });
	for (const name of PROJECT_NAMES) out.push({ schema: "patch", value: { name } });
	for (const description of PROJECT_DESCRIPTIONS)
		out.push({ schema: "patch", value: { description } });
	out.push({ schema: "patch", value: project() });
	out.push({ schema: "patch", value: { name: "  ", description: 5 } });
	out.push({ schema: "patch", value: { extra: "kept out" } });
	for (const whole of OTHER) out.push({ schema: "patch", value: whole });

	const newTeam = () => ({ name: "Reviewers", description: null, lead: "a-1" });
	out.push({ schema: "newTeam", value: newTeam() });
	for (const lead of MEMBER_IDS) out.push({ schema: "newTeam", value: { ...newTeam(), lead } });
	for (const name of ["  Reviewers  ", "", text(101), 5]) {
		out.push({ schema: "newTeam", value: { ...newTeam(), name } });
	}
	for (const description of ["  ", text(2001), undefined]) {
		out.push({ schema: "newTeam", value: { ...newTeam(), description } });
	}
	out.push({ schema: "newTeam", value: { name: "Reviewers", description: null } });
	out.push({ schema: "newTeam", value: { ...newTeam(), extra: "kept out" } });
	out.push({ schema: "newTeam", value: { name: "", description: 5, lead: "" } });
	for (const whole of OTHER) out.push({ schema: "newTeam", value: whole });

	for (const graph of graphs()) out.push({ schema: "graph", value: graph });
	return out;
}
