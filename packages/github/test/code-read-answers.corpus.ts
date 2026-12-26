/**
 * What GitHub might answer about refs, tags, commits and tree levels, and the ids callers pass.
 * What zod kept of each, or the error it threw, was recorded on the parent of the commit that moved
 * these readers to Valibot (AGT-391) in code-read-answers.cases.json, in this order.
 */
const SHA = "b".repeat(40);
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const IDS: readonly unknown[] = [
	SHA,
	"B".repeat(40),
	"b".repeat(39),
	"b".repeat(41),
	` ${SHA}`,
	"",
	5,
	null,
	undefined,
];
const TEXT: readonly unknown[] = ["", "x", 5, null, undefined];

function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	out.push({ ...good, extra: 1 }, ...OTHER);
	return out;
}

const target = { type: "commit", sha: SHA, url: "x" };
const objects = [
	{ type: "tag", sha: SHA },
	...TEXT.map((type) => ({ type, sha: SHA })),
	...IDS.map((sha) => ({ type: "commit", sha })),
	{ sha: SHA },
	{ type: "commit" },
	null,
	"x",
];
const entry = { path: "a.ts", mode: "100644", type: "blob", sha: SHA, size: 3 };

export const CODE_READ_ANSWERS = {
	objectId: [...IDS, ...OTHER],
	refSchema: cases(
		{ ref: "refs/tags/v1", node_id: "n", object: target },
		{ ref: TEXT, object: objects },
	),
	tagSchema: cases({ tag: "v1", object: target, message: "m" }, { object: objects }),
	commitSchema: cases(
		{ sha: SHA, tree: { sha: SHA, url: "x" } },
		{ tree: [...IDS.map((sha) => ({ sha })), {}, null, undefined] },
	),
	levelSchema: cases(
		{ sha: SHA, truncated: false, tree: [entry, { ...entry, type: "tree", size: undefined }] },
		{
			truncated: [true, false, "false", null, undefined],
			tree: [
				[],
				[{ ...entry, size: 0 }],
				[{ ...entry, size: -1 }],
				[{ ...entry, size: 1.5 }],
				[{ ...entry, size: null }],
				[{ ...entry, path: 5 }],
				[{ ...entry, mode: undefined }],
				[{ ...entry, sha: "x" }],
				[{ path: "a", mode: "100644", type: "blob", sha: SHA }],
				[null],
				"x",
				null,
			],
		},
	),
} satisfies Record<string, readonly unknown[]>;

export type CodeReadAnswer = keyof typeof CODE_READ_ANSWERS;
