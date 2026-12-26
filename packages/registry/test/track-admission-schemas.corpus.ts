/**
 * What the Track admission read might be given or answered: its setting, a read's input, and
 * Track's positive and refusal envelopes. Whether zod kept each, and what it kept, was recorded on
 * the parent of the commit that moved these checks to Valibot (AGT-391) in
 * track-admission-schemas.cases.json, in this order.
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
const TRACK_IDS: readonly unknown[] = ["rotation/2", "", "x".repeat(64), "x".repeat(65), 5, null];
const REVISIONS: readonly unknown[] = [1, 0, -1, 1.5, 2 ** 53, "3", null];
const NUMBERS: readonly unknown[] = [0, -1, 1.5, Number.POSITIVE_INFINITY, Number.NaN, "1", null];
const textUpTo = (most: number): unknown[] => [
	"",
	"x",
	"x".repeat(most),
	"x".repeat(most + 1),
	5,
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

const positive = {
	ok: true,
	authenticated: true,
	workspaceId: "tw-1",
	taskKey: "AGT-1",
	taskRevision: 3,
	lane: "review",
	bindingId: "devin",
	registrationGeneration: "rotation/2",
	approvalId: "a-1",
	approvalExpiresAt: 1_700_000_600_000,
	trackTaskState: "in_progress",
	holds: ["a", "b"],
	evidenceAt: 1_700_000_000_000,
};

export const ADMISSION_INPUTS = {
	config: cases(
		{
			enabled: true,
			admissionUrl: "https://track.example/admission",
			workspaceSlug: "acme",
			agentsWorkspaceId: "ws-1",
			trackWorkspaceId: "tw-1",
			taskKey: "AGT-1",
			admittedStates: ["todo", "in_progress"],
		},
		{
			enabled: [true, false, "true", null, undefined],
			admissionUrl: textUpTo(2048),
			workspaceSlug: [...textUpTo(100), "ac\uD800me", "é", "😀".repeat(50), "😀".repeat(51)],
			agentsWorkspaceId: OPAQUE,
			trackWorkspaceId: OPAQUE,
			taskKey: OPAQUE,
			admittedStates: [
				[],
				Array(16).fill("s"),
				Array(17).fill("s"),
				[""],
				["x".repeat(65)],
				[5],
				"s",
				null,
			],
		},
	),
	readInput: cases(
		{
			lane: "review",
			bindingId: "devin",
			registrationGeneration: "g-1",
			approvalId: "a-1",
			taskRevision: 3,
		},
		{
			lane: LANES,
			bindingId: BINDINGS,
			registrationGeneration: TRACK_IDS,
			approvalId: TRACK_IDS,
			taskRevision: REVISIONS,
		},
	),
	positiveEnvelope: cases(positive, {
		ok: [true, false, "true", null],
		authenticated: [true, false, null],
		workspaceId: OPAQUE,
		taskKey: OPAQUE,
		taskRevision: REVISIONS,
		lane: LANES,
		bindingId: BINDINGS,
		registrationGeneration: TRACK_IDS,
		approvalId: TRACK_IDS,
		approvalExpiresAt: NUMBERS,
		trackTaskState: textUpTo(64),
		holds: [
			[],
			["a"],
			["b", "a"],
			["a", "a"],
			["A", "a"],
			Array.from({ length: 16 }, (_, i) => `h${String(i).padStart(2, "0")}`),
			Array.from({ length: 17 }, (_, i) => `h${String(i).padStart(2, "0")}`),
			["-a"],
			["a".repeat(129)],
			[5],
			"a",
			null,
		],
		evidenceAt: NUMBERS,
	}),
	refusalEnvelope: cases(
		{ ok: false, authenticated: true, reason: "task_not_found", evidenceAt: 1_700_000_000_000 },
		{
			ok: [false, true, "false", 0, null],
			authenticated: [true, false, null],
			reason: textUpTo(128),
			evidenceAt: NUMBERS,
		},
	),
} satisfies Record<string, readonly unknown[]>;

export type AdmissionInput = keyof typeof ADMISSION_INPUTS;
