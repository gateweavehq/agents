/**
 * What the Devin Track hook's setting and the message sender's setting and prepared dispatch might
 * hold. Whether zod kept each, and what it kept, was recorded on the parent of the commit that moved
 * these checks to Valibot (AGT-391) in devin-settings.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const OPAQUE: readonly unknown[] = [
	"a",
	"A1._:-",
	"-a",
	"a b",
	"",
	"a".repeat(128),
	"a".repeat(129),
	5,
	null,
];
const LANES: readonly unknown[] = [
	"review",
	"A",
	"1a",
	"",
	`a${"b".repeat(63)}`,
	`a${"b".repeat(64)}`,
	null,
];
const BINDINGS: readonly unknown[] = [
	"devin",
	"B",
	"",
	`a${"b".repeat(31)}`,
	`a${"b".repeat(32)}`,
	null,
];
const TRACK_IDS: readonly unknown[] = ["g/1 é", "", "x".repeat(64), "x".repeat(65), 5, null];
const TRUE_ONLY: readonly unknown[] = [true, false, "true", 1, null, undefined];
const SESSION = "devin-abcdefgh1";
const ORG = "org-abcdefgh1";
const SESSIONS: readonly unknown[] = [
	SESSION,
	"devin-abcdefgh",
	`devin-a${"b".repeat(128)}`,
	"devin--abcdefgh1",
	"",
	null,
];
const ORGS: readonly unknown[] = [
	ORG,
	"org-abcdefgh",
	`org-a${"b".repeat(127)}`,
	`org-a${"b".repeat(128)}`,
	"",
	null,
];
const DISPATCH = `dsp_${"0123456789abcdef".repeat(2)}`;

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

const hookLane = {
	lane: "review",
	bindingId: "devin",
	sessionHandle: "h-1",
	taskKey: "AGT-1",
	taskRevision: 3,
	registrationGeneration: "g-1",
	approvalId: "a-1",
};
const laneCases = cases(hookLane, {
	lane: LANES,
	bindingId: BINDINGS,
	sessionHandle: OPAQUE,
	taskKey: OPAQUE,
	taskRevision: [1, 0, -1, 1.5, "3", null],
	registrationGeneration: TRACK_IDS,
	approvalId: TRACK_IDS,
});
const binding = (bindingId: unknown, sessionId: unknown = SESSION) => ({ bindingId, sessionId });

export const SETTINGS_INPUTS = {
	hookSetting: cases(
		{
			enabled: true,
			admissionUrl: "https://track.example/admission",
			workspaceSlug: "acme",
			agentsWorkspaceId: "ws-1",
			trackWorkspaceId: "tw-1",
			admittedStates: ["in progress"],
			lanes: [hookLane],
		},
		{
			enabled: TRUE_ONLY,
			admissionUrl: ["", "not a link", "x".repeat(512), "x".repeat(513), 5, null],
			workspaceSlug: OPAQUE,
			agentsWorkspaceId: OPAQUE,
			trackWorkspaceId: OPAQUE,
			admittedStates: [
				[],
				Array(8).fill("s"),
				Array(9).fill("s"),
				[""],
				["x".repeat(65)],
				[5],
				"s",
				null,
			],
			lanes: [
				[],
				Array(8).fill(hookLane),
				Array(9).fill(hookLane),
				...laneCases.map((each) => [each]),
				"x",
				null,
			],
		},
	),
	senderSetting: cases(
		{
			enabled: true,
			orgId: ORG,
			sessions: [binding("review"), binding("build", "devin-zyxwvuts1")],
		},
		{
			enabled: TRUE_ONLY,
			orgId: ORGS,
			sessions: [
				[],
				[binding("review")],
				[binding("a"), binding("b"), binding("c")],
				...BINDINGS.map((id) => [binding(id), binding("build")]),
				...SESSIONS.map((id) => [binding("review", id), binding("build")]),
				[{ ...binding("review"), extra: 1 }, binding("build")],
				"x",
			],
		},
	),
	preparedDispatch: cases(
		{ orgId: ORG, bindingId: "devin", dispatchId: DISPATCH, message: "Please review" },
		{
			orgId: ORGS,
			bindingId: BINDINGS,
			dispatchId: [
				DISPATCH,
				DISPATCH.toUpperCase(),
				`${DISPATCH}0`,
				DISPATCH.slice(0, -1),
				"dsp_",
				"",
				null,
			],
			message: [
				"",
				"x",
				"x".repeat(16_000),
				"x".repeat(16_001),
				"😀".repeat(8_000),
				"😀".repeat(8_001),
				5,
				null,
			],
		},
	),
	dispatchId: [
		DISPATCH,
		`dsp_${"A".repeat(32)}`,
		`dsp_${"0".repeat(31)}`,
		`dsp_${"0".repeat(33)}`,
		"",
		...OTHER,
	],
} satisfies Record<string, readonly unknown[]>;

export type SettingsInput = keyof typeof SETTINGS_INPUTS;
