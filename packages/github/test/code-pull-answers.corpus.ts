/**
 * What GitHub might answer about a pull request, its files and a comparison. What zod kept of each,
 * or the error it threw, was recorded on the parent of the commit that moved these readers to
 * Valibot (AGT-391) in code-pull-answers.cases.json, in this order.
 */
const SHA = "c".repeat(40);
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const TEXT: readonly unknown[] = ["", "x", 5, null, undefined];
const MAYBE_TEXT: readonly unknown[] = ["", "x", 5, null, undefined, {}];
const COUNTS: readonly unknown[] = [
	0,
	1,
	-1,
	1.5,
	Number.MAX_SAFE_INTEGER + 1,
	Number.NaN,
	"1",
	null,
	undefined,
];
const FLAG: readonly unknown[] = [true, false, undefined, null, "true"];

function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	out.push({ ...good, extra: 1 }, ...OTHER);
	return out;
}

const pull = {
	number: 7,
	state: "open",
	draft: false,
	merged: false,
	merged_at: null,
	title: "t",
	body: "b",
	changed_files: 2,
	head: { sha: SHA, repo: { id: 3, name: "x" }, ref: "x" },
	base: { sha: SHA, repo: { id: 3 } },
	user: { login: "x" },
};
const file = {
	sha: SHA,
	filename: "a.ts",
	status: "modified",
	additions: 1,
	deletions: 2,
	changes: 3,
	previous_filename: "b.ts",
	patch: "@@",
	contents_url: `https://api.github.com/repos/a/b/contents/a.ts?ref=${SHA}`,
	blob_url: "x",
};
const fileCases = cases(file, {
	filename: TEXT,
	status: TEXT,
	additions: COUNTS,
	deletions: COUNTS,
	changes: COUNTS,
	previous_filename: TEXT,
	patch: TEXT,
	contents_url: TEXT,
});

export const CODE_PULL_ANSWERS = {
	pullSchema: cases(pull, {
		number: [...COUNTS, 2 ** 31],
		state: ["open", "closed", "merged", "OPEN", "", null, undefined],
		draft: FLAG,
		merged: FLAG,
		merged_at: ["2026-12-26T18:00:00Z", ...MAYBE_TEXT],
		title: TEXT,
		body: MAYBE_TEXT,
		changed_files: COUNTS,
		head: [
			{ sha: SHA, repo: null },
			{ sha: SHA },
			{ sha: SHA, repo: undefined },
			{ sha: SHA, repo: { id: 1.5 } },
			{ sha: SHA, repo: { id: "3" } },
			{ sha: SHA, repo: {} },
			{ sha: "x", repo: { id: 3 } },
			null,
		],
		base: [
			{ sha: SHA, repo: null },
			{ sha: SHA, repo: { id: Number.NaN } },
			{ sha: SHA },
			{ repo: { id: 3 } },
			null,
		],
	}),
	fileList: [
		[],
		[file, file],
		...fileCases.map((each) => [each]),
		[file, null],
		"x",
		null,
		undefined,
		{},
	],
	compareSchema: cases(
		{ merge_base_commit: { sha: SHA, commit: {} }, status: "ahead" },
		{ merge_base_commit: [{ sha: "x" }, {}, null, undefined, "x"] },
	),
} satisfies Record<string, readonly unknown[]>;

export type CodePullAnswer = keyof typeof CODE_PULL_ANSWERS;
