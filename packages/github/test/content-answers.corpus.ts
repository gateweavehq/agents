/**
 * What GitHub might answer about branches, trees, commits and blob texts, and the ids callers pass.
 * What zod kept of each, or the error it threw, was recorded on the parent of the commit that moved
 * these readers to Valibot (AGT-391) in content-answers.cases.json, in this order.
 */
const SHA = "a".repeat(40);
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const IDS: readonly unknown[] = [
	SHA,
	"0".repeat(40),
	"A".repeat(40),
	"a".repeat(39),
	"a".repeat(41),
	`${SHA}\n`,
	"",
	5,
	null,
	undefined,
];

function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	out.push({ ...good, extra: 1 }, ...OTHER);
	return out;
}

const entry = { path: "src/a.ts", mode: "100644", type: "blob", sha: SHA, size: 10, url: "x" };
const blob = { text: "hello", isBinary: false, isTruncated: false, byteSize: 5 };

export const CONTENT_ANSWERS = {
	objectId: [...IDS, ...OTHER],
	branchSchema: cases(
		{ name: "main", commit: { sha: SHA, commit: { tree: { sha: SHA }, message: "m" }, url: "x" } },
		{
			commit: [
				{ sha: "A".repeat(40), commit: { tree: { sha: SHA } } },
				{ sha: SHA, commit: { tree: { sha: "x" } } },
				{ sha: SHA, commit: { tree: {} } },
				{ sha: SHA, commit: {} },
				{ sha: SHA },
				{ commit: { tree: { sha: SHA } } },
				null,
			],
		},
	),
	treeSchema: cases(
		{ sha: SHA, truncated: false, tree: [entry, { ...entry, type: "tree", size: undefined }] },
		{
			truncated: [true, false, "false", null, undefined],
			tree: [
				[],
				[{ ...entry, size: 0 }],
				[{ ...entry, size: -1 }],
				[{ ...entry, size: 1.5 }],
				[{ ...entry, size: Number.MAX_SAFE_INTEGER + 1 }],
				[{ ...entry, size: null }],
				[{ ...entry, size: "10" }],
				[{ ...entry, path: 5 }],
				[{ ...entry, mode: undefined }],
				[{ ...entry, type: null }],
				[{ ...entry, sha: "x" }],
				[null],
				"x",
				null,
			],
		},
	),
	textsSchema: cases(
		{
			data: {
				repository: { b0: blob, b1: null, b2: { text: null, isBinary: null, isTruncated: true } },
			},
		},
		{
			data: [
				null,
				undefined,
				{ repository: null },
				{ repository: {} },
				{ repository: { b0: { ...blob, text: 5 } } },
				{ repository: { b0: { ...blob, isBinary: undefined } } },
				{ repository: { b0: { isBinary: false, isTruncated: false } } },
				{ repository: { b0: undefined, b1: blob } },
				{ repository: { b0: { ...blob, isTruncated: null } } },
				{ repository: { b0: "x" } },
				{ repository: { "": blob, "b 1": blob, __proto__: blob } },
				{ repository: [] },
				{ repository: "x" },
				{},
				"x",
			],
			errors: [
				undefined,
				[],
				[{ message: "Something went wrong", type: "NOT_FOUND", path: ["repository"] }],
				[{ message: "m" }],
				[{ message: 5 }],
				[{ message: "m", type: null }],
				[null],
				null,
				"x",
			],
		},
	),
	commitSchema: cases(
		{ sha: SHA, tree: { sha: SHA, url: "x" }, parents: [{ sha: SHA, url: "x" }], message: "m" },
		{
			tree: [{ sha: "x" }, {}, null, undefined],
			parents: [
				[],
				[{ sha: SHA }, { sha: SHA }],
				[{ sha: "x" }],
				[{}],
				[null],
				"x",
				null,
				undefined,
			],
		},
	),
} satisfies Record<string, readonly unknown[]>;

export type ContentAnswer = keyof typeof CONTENT_ANSWERS;
