/**
 * What the Devin watchdog might read: its setting, a page of a session's messages, a session's
 * details and an episode's key. Whether zod kept each, and what it kept, was recorded on the parent
 * of the commit that moved these checks to Valibot (AGT-391) in devin-watchdog-schemas.cases.json,
 * in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const SESSION = "devin-abcdefgh1";
const ORG = "org-abcdefgh1";
const SESSIONS: readonly unknown[] = [
	SESSION,
	"devin-abcdefgh",
	`devin-a${"b".repeat(127)}`,
	`devin-a${"b".repeat(128)}`,
	"devin--abcdefgh1",
	"Devin-abcdefgh1",
	"devin-abcdefgh_1",
	"",
	5,
	null,
];
const ORGS: readonly unknown[] = [
	ORG,
	"org-abcdefgh",
	`org-a${"b".repeat(127)}`,
	`org-a${"b".repeat(128)}`,
	"org--abcdefgh1",
	"",
	null,
];
const BINDINGS: readonly unknown[] = [
	"devin",
	"a-1",
	"A",
	"1a",
	"",
	`a${"b".repeat(31)}`,
	`a${"b".repeat(32)}`,
	null,
];

/** The good value, each pool item at its key, each key left out, a key not named, other values. */
function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	for (const key of Object.keys(good)) {
		const { [key]: _, ...rest } = good;
		out.push(rest);
	}
	out.push({ ...good, extra: 1 }, ...OTHER, "x", [good]);
	return out;
}

const binding = (bindingId: unknown, sessionId: unknown = SESSION) => ({ bindingId, sessionId });
const message = { event_id: "e-1", message: "GW-HANDOFF READY a-1", source: "devin" };
const ANYTHING: readonly unknown[] = [undefined, null, 0, "", "x", [], {}, { nested: [1] }, false];

export const WATCHDOG_INPUTS = {
	watchdogConfig: cases(
		{
			workspaceId: "ws-1",
			orgId: ORG,
			sessions: [binding("review"), binding("build", "devin-zyxwvuts1")],
		},
		{
			workspaceId: ["", "x", "x".repeat(128), "x".repeat(129), 5, null],
			orgId: ORGS,
			sessions: [
				[],
				[binding("review")],
				[binding("a"), binding("b"), binding("c")],
				...BINDINGS.map((id) => [binding(id), binding("build")]),
				...SESSIONS.map((id) => [binding("review", id), binding("build")]),
				[{ ...binding("review"), extra: 1 }, binding("build")],
				[null, binding("build")],
				"x",
			],
		},
	),
	messagePage: [
		...cases(
			{ items: [message, { ...message, extra: [1] }], end_cursor: "c-1", has_next_page: true },
			{
				items: [
					[],
					[{}],
					[{ extra: 1, event_id: 5 }],
					...ANYTHING.map((value) => [{ ...message, message: value }]),
					Array(200).fill(message),
					Array(201).fill(message),
					[null],
					["x"],
					[[]],
					"x",
				],
				end_cursor: ANYTHING,
				has_next_page: ANYTHING,
			},
		),
		{ has_next_page: false, items: [], end_cursor: null, z: 1, a: 2 },
	],
	sessionDetails: cases(
		{ status: "running", status_detail: "working", id: "devin-1" },
		{ status: ANYTHING, status_detail: ANYTHING },
	),
	episodeKey: [
		"k",
		"",
		"x".repeat(180),
		"x".repeat(181),
		"😀".repeat(90),
		"😀".repeat(91),
		...OTHER,
	],
} satisfies Record<string, readonly unknown[]>;

export type WatchdogInput = keyof typeof WATCHDOG_INPUTS;
