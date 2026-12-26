/**
 * What the Devin dispatcher might read: its setting, Track's admission evidence, the provider's
 * billing evidence, the re-read pins and a lane's final read. Whether zod kept each, and what it
 * kept, was recorded on the parent of the commit that moved these checks to Valibot (AGT-391) in
 * devin-dispatcher-schemas.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const OPAQUE: readonly unknown[] = [
	"a",
	"A1._:-",
	"1abc",
	"-abc",
	".abc",
	"a b",
	"a/b",
	"",
	"a".repeat(128),
	"a".repeat(129),
	"devin-1",
	"é",
	...OTHER,
];
const LANES: readonly unknown[] = [
	"review",
	"a",
	"a-1",
	"A",
	"1a",
	"a_b",
	"",
	`a${"b".repeat(63)}`,
	`a${"b".repeat(64)}`,
	5,
	null,
];
const BINDINGS: readonly unknown[] = [
	"devin",
	"a",
	"a-1",
	"B",
	"",
	`a${"b".repeat(31)}`,
	`a${"b".repeat(32)}`,
	null,
];
const NUMBERS: readonly unknown[] = [
	0,
	-1,
	1.5,
	1e300,
	Number.POSITIVE_INFINITY,
	Number.NEGATIVE_INFINITY,
	Number.NaN,
	"1",
	null,
];
const REVISIONS: readonly unknown[] = [1, 0, -1, 1.5, 2 ** 53, Number.POSITIVE_INFINITY, "1", null];
const FLAGS: readonly unknown[] = [true, false, "true", 1, null];
const TRUE_ONLY: readonly unknown[] = [true, false, "true", 1, null, undefined];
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

const lane = (name: string, binding: string, handle = `h-${name}`) => ({
	bindingId: binding,
	lane: name,
	sessionHandle: handle,
	dispatcherSender: "sender-1",
});
const standby = {
	primaryTaskKey: "AGT-1",
	primaryEpisodeId: "episode 1",
	blockedBy: "provider",
	scanComplete: true,
	preapprovedPositive: false,
};
const track = {
	authenticated: true,
	workspaceId: "ws-1",
	lane: "review",
	bindingId: "devin",
	ownerLane: "build",
	ownerBindingId: "codex",
	taskKey: "AGT-1",
	taskRevision: 3,
	trackTaskState: "in progress",
	trackApprovalPositive: true,
	evidenceAt: 1_700_000_000_000,
	approvalExpiresAt: 1_700_000_600_000,
	holds: ["hold-1"],
	standby,
};
const pins = {
	trackWorkspaceId: "ws-1",
	taskKey: "AGT-1",
	registrationGeneration: "g-1",
	approvalId: "approval-1",
	approvalExpiresAt: 1_700_000_600_000,
	taskRevision: 3,
	evidenceAt: 1_700_000_000_000,
};
const { standby: _, ...trackWithoutStandby } = track;

export const DISPATCHER_INPUTS = {
	dispatcherConfig: cases(
		{
			enabled: true,
			workspaceId: "ws-1",
			lanes: [lane("review", "devin"), lane("build", "codex")],
		},
		{
			enabled: TRUE_ONLY,
			workspaceId: OPAQUE,
			lanes: [
				[],
				[lane("review", "devin")],
				[lane("a", "b"), lane("c", "d"), lane("e", "f")],
				...OPAQUE.map((handle) => [
					lane("review", "devin", handle as string),
					lane("build", "codex"),
				]),
				...LANES.map((name) => [lane(name as string, "devin"), lane("build", "codex")]),
				...BINDINGS.map((id) => [lane("review", id as string), lane("build", "codex")]),
				[{ ...lane("review", "devin"), extra: 1 }, lane("build", "codex")],
				[{ ...lane("review", "devin"), dispatcherSender: "a".repeat(129) }, lane("build", "codex")],
				[null, lane("build", "codex")],
				"x",
				null,
			],
		},
	),
	trackEvidence: [
		...cases(track, {
			authenticated: TRUE_ONLY,
			workspaceId: OPAQUE,
			lane: LANES,
			bindingId: BINDINGS,
			ownerLane: LANES,
			ownerBindingId: BINDINGS,
			taskKey: OPAQUE,
			taskRevision: REVISIONS,
			trackTaskState: textUpTo(64),
			trackApprovalPositive: FLAGS,
			evidenceAt: NUMBERS,
			approvalExpiresAt: NUMBERS,
			holds: [
				[],
				Array(16).fill("h"),
				Array(17).fill("h"),
				["a".repeat(129)],
				["-x"],
				[5],
				"h",
				null,
			],
			standby: [
				undefined,
				null,
				{ ...standby, blockedBy: "nobody" },
				{ ...standby, primaryEpisodeId: "x".repeat(257) },
				{ ...standby, primaryEpisodeId: "" },
				{ ...standby, primaryTaskKey: "a b" },
				{ ...standby, scanComplete: "yes" },
				{ ...standby, extra: 1 },
				...["worker-authored", "policy", "unknown"].map((blockedBy) => ({ ...standby, blockedBy })),
			],
		}),
		trackWithoutStandby,
	],
	providerEvidence: cases(
		{
			billing: "free",
			freeEligibilityConfirmed: true,
			providerEvidenceAt: 1_700_000_000_000,
			tokenPresent: true,
		},
		{
			billing: ["free", "paid", "unknown", "Free", "", ...OTHER],
			freeEligibilityConfirmed: FLAGS,
			providerEvidenceAt: NUMBERS,
			tokenPresent: FLAGS,
		},
	),
	reReadPins: cases(pins, {
		trackWorkspaceId: OPAQUE,
		taskKey: OPAQUE,
		registrationGeneration: textUpTo(64),
		approvalId: textUpTo(64),
		approvalExpiresAt: NUMBERS,
		taskRevision: REVISIONS,
		evidenceAt: NUMBERS,
	}),
	finalLaneRead: cases(
		{ lane: "review", bindingId: "devin", evidence: track, reReadPins: pins },
		{
			lane: LANES,
			bindingId: BINDINGS,
			evidence: [
				trackWithoutStandby,
				{ ...track, authenticated: false },
				{ ...track, extra: 1 },
				null,
				{},
			],
			reReadPins: [{ ...pins, taskRevision: 0 }, { ...pins, extra: 1 }, null, undefined, {}],
		},
	),
} satisfies Record<string, readonly unknown[]>;

export type DispatcherInput = keyof typeof DISPATCHER_INPUTS;
