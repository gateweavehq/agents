/**
 * What GitHub might answer about commits, branches, pull requests, their reviews and a
 * collaborator's permission. What zod made of each (its problems, or the value kept) was recorded
 * on the parent of the commit that moved these readers to Valibot (AGT-391) in
 * answers.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const SHA = "a".repeat(40);
const SHAS: readonly unknown[] = [
	SHA,
	"0123456789abcdef0123456789abcdef01234567",
	"A".repeat(40),
	"a".repeat(39),
	"a".repeat(41),
	"a".repeat(64),
	` ${SHA}`,
	"",
	...OTHER,
];
const POSITIVE: readonly unknown[] = [
	1,
	0,
	-1,
	1.5,
	-0,
	2 ** 53,
	Number.MAX_SAFE_INTEGER,
	Number.POSITIVE_INFINITY,
	"1",
	...OTHER,
];
const COUNTS: readonly unknown[] = [0, 3, -1, 1.5, 2 ** 53, "3", null];
const TEXTS: readonly unknown[] = ["", "x", 5, null, undefined, {}];
const URLS: readonly unknown[] = [
	"https://github.com/acme/app/pull/7",
	"  https://github.com/acme/app/pull/7  ",
	"https://github.com/acme/a\npp/pull/7",
	"http://example.com",
	"mailto:a@b.c",
	"not a link",
	"",
	...OTHER,
];
const TIMES: readonly unknown[] = [
	"2026-12-26T17:00:00Z",
	"2026-12-26T17:00:00.123Z",
	"2026-12-26T17:00:00+01:00",
	"2026-12-26",
	"yesterday",
	"",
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

const repo = (id: unknown) => ({ id, name: "app" });
const REPOS: readonly unknown[] = [repo(42), repo(0), repo(2 ** 53), repo("42"), {}, null, "x"];
const pull = {
	number: 7,
	html_url: "https://github.com/acme/app/pull/7",
	title: "Add a thing",
	state: "open",
	merged: false,
	merged_at: null,
	head: { sha: SHA, ref: "feature", repo: repo(42) },
	base: { ref: "main", repo: repo(42) },
	draft: false,
	body: null,
	node_id: "PR_1",
	updated_at: "2026-12-26T17:00:00Z",
	additions: 3,
	deletions: 1,
	changed_files: 2,
};
const review = {
	id: 9,
	state: "CHANGES_REQUESTED",
	commit_id: SHA,
	submitted_at: "2026-12-26T17:00:00Z",
	user: { id: 5, type: "User", login: "octo" },
	body: "Please fix",
};
const file = { filename: "a.ts", status: "modified" };

export const ANSWERS = {
	objectId: SHAS,
	shaSchema: cases({ sha: SHA }, { sha: SHAS }),
	refSchema: cases(
		{ object: { sha: SHA, type: "commit" } },
		{ object: [{ sha: "x" }, {}, ...OTHER] },
	),
	commitSchema: cases({ tree: { sha: SHA } }, { tree: [{ sha: "x" }, {}, ...OTHER] }),
	compareSchema: cases(
		{ status: "ahead", ahead_by: 1 },
		{ status: ["diverged", "ahead", "behind", "identical", "Ahead", "", ...OTHER] },
	),
	pullSchema: cases(pull, {
		number: POSITIVE,
		html_url: URLS,
		title: TEXTS,
		state: ["open", "closed", "merged", "", ...OTHER],
		merged: [true, false, "true", null],
		merged_at: ["2026-12-26T17:00:00Z", null, 5, ""],
		head: [
			{ sha: SHA, ref: "x" },
			{ sha: "x", ref: "x" },
			{ sha: SHA },
			{ sha: SHA, ref: 5 },
			...OTHER,
		],
		base: [{ ref: "main" }, { ref: 5 }, {}, null, "x"],
		draft: [true, "false", null],
		body: ["", "text", null, 5],
		node_id: TEXTS,
		updated_at: TIMES,
		additions: COUNTS,
		deletions: COUNTS,
		changed_files: COUNTS,
	}),
	pullRepositories: cases(
		{ head: { repo: repo(42) }, base: { repo: repo(43) } },
		{
			head: [...REPOS.map((each) => ({ repo: each })), {}, ...OTHER],
			base: [...REPOS.map((each) => ({ repo: each })), {}, ...OTHER],
		},
	),
	pullReviews: [
		[],
		[{ commit_id: SHA, body: "x", state: "COMMENTED" }],
		[{ commit_id: SHA, body: 5, state: "COMMENTED" }],
		[{ commit_id: "x", body: "x" }],
		[null],
		...OTHER,
	],
	openPullRow: cases(
		{ number: 7, state: "open", head: { sha: SHA, ref: " feature ", repo: { id: 42 } } },
		{
			number: POSITIVE,
			state: ["open", "closed", ...OTHER],
			head: [
				{ sha: SHA, ref: "x" },
				{ sha: SHA, ref: "x", repo: null },
				{ sha: SHA, ref: "  " },
				{ sha: SHA, ref: "" },
				{ sha: SHA, ref: "x", repo: { id: 0 } },
				{ sha: SHA, ref: "x", repo: { id: "42" } },
				{ sha: "x", ref: "x" },
				...OTHER,
			],
		},
	),
	observedPull: cases(
		{ state: "closed", head: { sha: SHA, repo: { id: 42 } } },
		{
			state: ["open", "closed", "merged", ...OTHER],
			head: [{ sha: SHA, repo: null }, { sha: SHA }, { sha: SHA, repo: { id: -1 } }, ...OTHER],
		},
	),
	changedFilesSchema: cases(
		{
			merge_base_commit: { sha: SHA },
			files: [file, { ...file, status: "renamed", previous_filename: "b.ts" }],
		},
		{
			merge_base_commit: [{ sha: "x" }, {}, ...OTHER],
			files: [
				[],
				[{ ...file, status: "unchanged" }],
				[{ ...file, status: "deleted" }],
				[{ ...file, previous_filename: 5 }],
				[{ status: "added" }],
				[null],
				...OTHER,
			],
		},
	),
	convertSchema: cases(
		{ data: { convertPullRequestToDraft: { pullRequest: { id: "PR_1", isDraft: true } } } },
		{
			data: [null, {}, { convertPullRequestToDraft: null }, { convertPullRequestToDraft: [] }, "x"],
			errors: [[], [{ message: "Not allowed" }], [{ message: 5 }], [{}], null, "x"],
		},
	),
	admissionPull: cases(pull, {
		number: POSITIVE,
		state: ["open", "closed", ...OTHER],
		draft: [false, true, "false", 0, null, undefined],
		head: [
			{ sha: SHA, ref: "x", repo: repo(42) },
			{ sha: SHA, ref: "x" },
			{ sha: SHA, ref: "x", repo: repo(0) },
			{ sha: "x", ref: "x", repo: repo(42) },
			...OTHER,
		],
		base: [{ repo: repo(42) }, { repo: null }, {}, ...OTHER],
	}),
	reviewPage: [
		[],
		[review],
		[{ ...review, id: "9" }],
		[{ ...review, commit_id: null, submitted_at: null, user: null }],
		[{ ...review, submitted_at: undefined }],
		[{ ...review, user: { id: 5 } }],
		[{ ...review, state: 5 }],
		Array.from({ length: 100 }, (_, i) => ({ ...review, id: i + 1 })),
		Array.from({ length: 101 }, (_, i) => ({ ...review, id: i + 1 })),
		[null],
		...OTHER,
	],
	permissionAnswer: cases(
		{ permission: "write", user: { id: 5, login: "octo" }, role_name: "write" },
		{
			permission: TEXTS,
			user: [{ id: 0 }, { id: "5" }, { id: 2 ** 53 }, {}, ...OTHER],
		},
	),
	providerRepository: [...REPOS, ...OTHER],
} satisfies Record<string, readonly unknown[]>;

export type AnswerName = keyof typeof ANSWERS;
