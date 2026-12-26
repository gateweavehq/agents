/**
 * What a release trigger and release links might read: GitHub release deliveries, the opaque ids of
 * a scope, the fixture mapping setting, the link a run sends and Track's receipt. Whether zod kept
 * each, and what it kept, was recorded on the parent of the commit that moved these readers to
 * Valibot (AGT-391) in release-readers.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const EMOJI = "\u{1F600}";
const TAG = "v0.0.0-launch-1";
const REPO = "gateweave-fixture/mmo-71";
const DIGEST = "d".repeat(64);

function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	out.push({ ...good, extra: 1 }, ...OTHER);
	return out;
}

const TAGS: readonly unknown[] = [
	TAG,
	"v0.0.0-a",
	`v0.0.0-${"a".repeat(80)}`,
	`v0.0.0-${"a".repeat(81)}`,
	"v0.0.0-",
	"v0.0.0-A",
	"v0.0.1-a",
	"v0.0.0-a_b",
	` ${TAG}`,
	`${TAG}\n`,
	5,
	null,
];
const data = {
	repo: REPO,
	tag: TAG,
	product: "MMO",
	url: `https://github.com/${REPO}/releases/tag/${TAG}`,
	image: "https://example.com/a.png",
	changelog: "Fixed it",
};
const pad = (length: number) => `https://e.com/${"a".repeat(length - 14)}`;
const LINKS: readonly unknown[] = [
	pad(300),
	pad(301),
	` ${pad(299)}`,
	` ${pad(300)} `,
	"  https://e.com/x  ",
	"https://e.com/a\tb",
	"http://e.com/x",
	"mailto:a@b",
	"x:",
	"e.com",
	"",
	5,
	null,
	undefined,
];
const fixtureA = { tag: TAG, sourceId: "src-a", secretSlot: "a" };
const fixtureB = { tag: "v0.0.0-launch-2", sourceId: "src-b", secretSlot: "b" };
const OPAQUE: readonly unknown[] = [
	"a",
	"A.b_c:d-e",
	"x".repeat(128),
	"x".repeat(129),
	EMOJI,
	"_a",
	".a",
	"a b",
	"a/b",
	"",
	5,
	null,
	undefined,
];
const payload = {
	kind: "release_link",
	releaseKey: `release:${REPO}@${TAG}:linkedin`,
	agentsWorkspaceId: "w1",
	agentsRunId: "r1",
	flowRevision: "f1",
	signedSourceDigest: DIGEST,
};

export const RELEASE_READERS = {
	releaseEvent: cases(
		{ type: "release.published", data },
		{
			type: ["release.created", "", null, undefined],
			data: [
				...cases(data, {
					repo: ["gateweave-fixture/other", "", null, undefined],
					tag: TAGS,
					product: [
						"",
						"x".repeat(80),
						"x".repeat(81),
						EMOJI.repeat(40),
						EMOJI.repeat(41),
						5,
						undefined,
					],
					url: LINKS,
					image: [...LINKS, "https://", " https://e.com/x", "HTTPS://e.com/x"],
					changelog: [
						"",
						" ",
						"x".repeat(2000),
						"x".repeat(2001),
						"\u00e9".repeat(1000),
						"\u00e9".repeat(1001),
						EMOJI.repeat(500),
						EMOJI.repeat(501),
						5,
						undefined,
					],
				}),
			],
		},
	),
	opaque: [...OPAQUE, ...OTHER],
	mapping: [
		[fixtureA, fixtureB],
		[fixtureA, fixtureA],
		[fixtureA],
		[fixtureA, fixtureB, fixtureB],
		[fixtureA, { ...fixtureB, extra: 1 }],
		[fixtureA, { ...fixtureB, secretSlot: "c" }],
		[fixtureA, { ...fixtureB, sourceId: "x".repeat(64) }],
		[fixtureA, { ...fixtureB, sourceId: "x".repeat(65) }],
		[fixtureA, { ...fixtureB, sourceId: "-x" }],
		...TAGS.map((tag) => [fixtureA, { ...fixtureB, tag }]),
		[fixtureA, { tag: TAG, sourceId: "s" }],
		[fixtureA, null],
		{ 0: fixtureA, 1: fixtureB },
		...OTHER,
	],
	payload: cases(payload, {
		kind: ["release", null, undefined],
		releaseKey: ["a", "a@b/c:d", "x".repeat(200), "x".repeat(201), "/a", "a b", "", 5],
		agentsWorkspaceId: OPAQUE,
		agentsRunId: OPAQUE,
		flowRevision: OPAQUE,
		signedSourceDigest: [DIGEST.toUpperCase(), "d".repeat(63), "d".repeat(65), "", 5, null],
	}),
	receipt: [{ ok: true }, { ok: false }, { ok: "true" }, { ok: true, id: 1 }, { ok: 1 }, ...OTHER],
} satisfies Record<string, readonly unknown[]>;

export type ReleaseReader = keyof typeof RELEASE_READERS;
