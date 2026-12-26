/**
 * What GitHub might deliver to the webhook. What zod kept of each, in what key order, was recorded
 * on the parent of the commit that moved this reader to Valibot (AGT-391) in
 * webhook-payload.cases.json, in this order.
 */
const SHA = "a".repeat(40);
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const TEXT: readonly unknown[] = ["", "x", 5, null, undefined];
const IDS: readonly unknown[] = [
	1,
	0,
	-1,
	1.5,
	Number.MAX_SAFE_INTEGER,
	Number.MAX_SAFE_INTEGER + 1,
	Number.NaN,
	Number.POSITIVE_INFINITY,
	"1",
	"",
	"MDQ6VXNlcjE=",
	null,
	undefined,
	true,
	{},
];
const SHAS: readonly unknown[] = [
	SHA,
	"A".repeat(40),
	"a".repeat(39),
	"a".repeat(41),
	"g".repeat(40),
	` ${SHA}`,
	"",
	5,
	null,
	undefined,
];
const TIMES: readonly unknown[] = [
	"2026-12-26T18:00:00Z",
	"2026-12-26T18:00:00.123Z",
	"2026-12-26T18:00Z",
	"2026-12-26T18:00:00+00:00",
	"2026-12-26",
	"2026-02-30T18:00:00Z",
	"2024-02-29T18:00:00Z",
	"2026-12-26T24:00:00Z",
	"",
	5,
	null,
	undefined,
];

const pull = {
	number: 7,
	state: "open",
	merged: false,
	draft: true,
	head: { sha: SHA, ref: "duet/x", repo: { full_name: "gateweavehq/agents", id: 3 }, label: "x" },
	title: "t",
};
const mergeGroup = {
	base_sha: SHA,
	base_ref: "refs/heads/main",
	head_sha: SHA,
	head_ref: "gh-readonly-queue/main/pr-7",
};
const review = {
	id: 9,
	commit_id: SHA,
	state: "approved",
	submitted_at: "2026-12-26T18:00:00Z",
	user: { id: 4, type: "User", login: "x" },
	body: "text",
};
const good = {
	action: "opened",
	installation: { id: 11, account: { login: "x" } },
	ref: "refs/heads/main",
	after: SHA,
	before: SHA,
	repository: { id: 3, default_branch: "main", full_name: "gateweavehq/agents", private: true },
	pull_request: pull,
	merge_group: mergeGroup,
	review,
	sender: { login: "x" },
};

const at = (key: string, values: readonly unknown[], wrap: (item: unknown) => unknown) =>
	values.map((item) => ({ ...good, [key]: wrap(item) }));

export const WEBHOOK_PAYLOADS: unknown[] = [
	good,
	{},
	{ action: "push" },
	...["action", "ref", "after", "before"].flatMap((key) => at(key, TEXT, (item) => item)),
	...at("installation", IDS, (id) => ({ id })),
	...at("installation", [null, undefined, {}, "x"], (item) => item),
	...at("repository", IDS, (id) => ({ ...good.repository, id })),
	...at("repository", TEXT, (item) => ({ ...good.repository, default_branch: item })),
	...at("repository", TEXT, (item) => ({ ...good.repository, full_name: item })),
	...at("repository", [null, undefined, {}, { id: 3 }], (item) => item),
	...at("pull_request", [...IDS, 2 ** 31], (number) => ({ ...pull, number })),
	...at("pull_request", TEXT, (state) => ({ ...pull, state })),
	...at("pull_request", [true, false, undefined, null, "true", 0], (merged) => ({
		...pull,
		merged,
	})),
	...at("pull_request", [true, false, undefined, null, "false"], (draft) => ({ ...pull, draft })),
	...at("pull_request", SHAS, (sha) => ({ ...pull, head: { ...pull.head, sha } })),
	...at("pull_request", TEXT, (ref) => ({ ...pull, head: { ...pull.head, ref } })),
	...at(
		"pull_request",
		[undefined, null, {}, { full_name: 5 }, { full_name: "" }, "x"],
		(repo) => ({
			...pull,
			head: { ...pull.head, repo },
		}),
	),
	...at("pull_request", [undefined, null, {}, "x"], (head) => ({ ...pull, head })),
	...at("pull_request", [null, undefined, {}, { number: 1 }, { state: "open" }], (item) => item),
	...at("merge_group", SHAS, (base_sha) => ({ ...mergeGroup, base_sha })),
	...at("merge_group", SHAS, (head_sha) => ({ ...mergeGroup, head_sha })),
	...at("merge_group", TEXT, (base_ref) => ({ ...mergeGroup, base_ref })),
	...at("merge_group", TEXT, (head_ref) => ({ ...mergeGroup, head_ref })),
	...at("merge_group", [null, undefined, {}], (item) => item),
	...at("review", IDS, (id) => ({ ...review, id })),
	...at("review", SHAS, (commit_id) => ({ ...review, commit_id })),
	...at("review", TEXT, (state) => ({ ...review, state })),
	...at("review", TIMES, (submitted_at) => ({ ...review, submitted_at })),
	...at("review", IDS, (id) => ({ ...review, user: { ...review.user, id } })),
	...at("review", TEXT, (type) => ({ ...review, user: { ...review.user, type } })),
	...at("review", [undefined, null, {}, "x"], (user) => ({ ...review, user })),
	...at("review", [null, undefined, {}, { id: 1 }], (item) => item),
	...OTHER,
	"x",
	[good],
];
