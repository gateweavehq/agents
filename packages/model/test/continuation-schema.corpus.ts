/**
 * Review continuation's ids, times and reviewers, and the pull request a run reports, made by a
 * seeded generator, so continuation-schema.cases.json holds only the answers zod gave (AGT-391):
 * a digest of the value it gave back, or each problem's path and words.
 */

let seed = 391;
function next(): number {
	seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
	return seed / 2_147_483_648;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

export const SCHEMAS = [
	"canonicalGitHubId",
	"reviewTimestamp",
	"githubReviewSubmissionTime",
	"reviewContinuationReviewers",
	"runPullRequest",
] as const;
export type SchemaName = (typeof SCHEMAS)[number];
export type Case = { schema: SchemaName; input: unknown };

const OTHER_TYPES: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];

export const IDS: readonly unknown[] = [
	"1",
	"9",
	"42",
	"12345678901234567890",
	"99999999999999999999",
	"123456789012345678901",
	"0",
	"01",
	"-1",
	"+1",
	" 1",
	"1 ",
	"1\n",
	"1a",
	"1.0",
	"1e3",
	"",
	"\u0661",
	"\u{1D7CF}",
	1,
	12,
	1.5,
	...OTHER_TYPES,
];

export const TIMESTAMPS: readonly unknown[] = [
	1,
	0,
	-1,
	1.5,
	1_766_732_400_000,
	Number.MAX_SAFE_INTEGER,
	2 ** 53,
	1e21,
	Number.POSITIVE_INFINITY,
	Number.NEGATIVE_INFINITY,
	-0,
	...OTHER_TYPES,
];

const SUBMISSION_TIMES: readonly unknown[] = [
	"2026-12-26T07:00:00Z",
	"2026-12-26T07:00:00.1Z",
	"2026-12-26T07:00:00.12Z",
	"2026-12-26T07:00:00.123Z",
	"2026-12-26T07:00:00.1230Z",
	"2026-12-26T07:00:00.123000Z",
	"2026-12-26T07:00:00.1234Z",
	"2026-12-26T07:00:00.1231Z",
	"2026-12-26T07:00:00.Z",
	"2026-12-26T07:00Z",
	"2026-12-26T07:00:00",
	"2026-12-26T07:00:00+00:00",
	"2026-12-26T07:00:00z",
	"2026-12-26 07:00:00Z",
	"2026-12-26t07:00:00Z",
	"2026-12-26T24:00:00Z",
	"2026-12-26T23:59:60Z",
	"2026-02-29T00:00:00Z",
	"2024-02-29T00:00:00Z",
	"2100-02-29T00:00:00Z",
	"2000-02-29T00:00:00Z",
	"2026-04-31T00:00:00Z",
	"2026-13-01T00:00:00Z",
	"0000-01-01T00:00:00Z",
	"9999-12-31T23:59:59.999Z",
	"1970-01-01T00:00:00Z",
	"1970-01-01T00:00:00.001Z",
	"1969-12-31T23:59:59.999Z",
	"2026-12-26T07:00:00Z ",
	" 2026-12-26T07:00:00Z",
	"2026-12-26",
	"",
	...OTHER_TYPES,
];

function reviewerList(): unknown {
	if (next() < 0.1) return pick(OTHER_TYPES);
	const length = pick([0, 1, 2, 3, 5, 19, 20, 21, 25]);
	const known = ["7", "42", "1000", "999", "12345678901234567890", "3"];
	return Array.from({ length }, () => (next() < 0.85 ? pick(known) : pick(IDS)));
}

// The pull request: a valid one, then fields swapped for others, dropped, or added.
const REPOSITORIES: readonly unknown[] = [
	"acme/widgets",
	"a/b",
	"Acme-1/wid_gets.js",
	"acme/.",
	"acme/..",
	"./widgets",
	"acme/.github",
	"acme/w x",
	"acme/widgets/extra",
	"acme",
	"/widgets",
	"acme/",
	"",
	`${"a".repeat(100)}/${"b".repeat(100)}`,
	`${"a".repeat(101)}/b`,
	`${"a".repeat(100)}/${"b".repeat(101)}`,
	"acme/wid\u00e9gets",
	"acme/\u{1F600}",
	...OTHER_TYPES,
];
const NUMBERS: readonly unknown[] = [
	7,
	1,
	0,
	-3,
	2.5,
	Number.MAX_SAFE_INTEGER,
	2 ** 53,
	"7",
	...OTHER_TYPES,
];
const HEADS: readonly unknown[] = [
	"0123456789abcdef0123456789abcdef01234567",
	"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
	"0123456789ABCDEF0123456789abcdef01234567",
	"0123456789abcdef0123456789abcdef0123456",
	"0123456789abcdef0123456789abcdef012345678",
	"main",
	"",
	...OTHER_TYPES,
];
const BRANCHES: readonly unknown[] = [
	"gateweave/conv-1",
	"main",
	"feature/x]y",
	"HEAD",
	"-x",
	"/x",
	"x/",
	"x.",
	"x..y",
	"x//y",
	"x@{y",
	"x y",
	"x\ty",
	"x\u007fy",
	"x~y",
	"x^y",
	"x:y",
	"x?y",
	"x*y",
	"x[y",
	"x\\y",
	"a/.b",
	"a/b.lock",
	"a.lock/b",
	"\u{1F600}",
	"é",
	"a".repeat(255),
	"a".repeat(256),
	"\u{1F600}".repeat(255),
	"",
	...OTHER_TYPES,
];
const STATES: readonly unknown[] = ["open", "closed", "merged", "draft", "OPEN", ...OTHER_TYPES];
const DRAFTS: readonly unknown[] = [true, false, "true", 0, ...OTHER_TYPES];
const DRAFT_REASONS: readonly unknown[] = [
	"waiting for checks",
	"",
	"a".repeat(2000),
	"a".repeat(2001),
	"\u{1F600}".repeat(2000),
	"\u{1F600}".repeat(2001),
	...OTHER_TYPES,
];

const FIELDS: Record<string, readonly unknown[]> = {
	repository: REPOSITORIES,
	repositoryExternalId: IDS,
	number: NUMBERS,
	head: HEADS,
	branch: BRANCHES,
	state: STATES,
	draft: DRAFTS,
	draftReason: DRAFT_REASONS,
};

function pullRequest(): unknown {
	const full = next() < 0.5;
	const value: Record<string, unknown> = { repository: "acme/widgets", number: 7 };
	if (full) {
		Object.assign(value, {
			repositoryExternalId: "42",
			head: "0123456789abcdef0123456789abcdef01234567",
			branch: "gateweave/conv-1",
			state: "open",
			draft: false,
		});
	}
	const changes = 1 + Math.floor(next() * 3);
	for (let i = 0; i < changes; i++) {
		const field = pick(Object.keys(FIELDS));
		const roll = next();
		if (roll < 0.15) delete value[field];
		else value[field] = pick(FIELDS[field] as readonly unknown[]);
	}
	// The url usually follows the repository and number, as the runtime builds it.
	const roll = next();
	if (roll < 0.75)
		value.url = `https://github.com/${String(value.repository)}/pull/${String(value.number)}`;
	else if (roll < 0.85) value.url = "https://github.com/acme/widgets/pull/8";
	else if (roll < 0.9) value.url = `https://github.com/${"a".repeat(380)}`;
	else if (roll < 0.95) delete value.url;
	else value.url = pick(OTHER_TYPES);
	if (next() < 0.05) value.extra = "kept out";
	return value;
}

export function continuationCases(random: number): Case[] {
	seed = 391;
	const out: Case[] = [];
	for (const input of IDS) out.push({ schema: "canonicalGitHubId", input });
	for (const input of TIMESTAMPS) out.push({ schema: "reviewTimestamp", input });
	for (const input of SUBMISSION_TIMES) out.push({ schema: "githubReviewSubmissionTime", input });
	for (const input of OTHER_TYPES) out.push({ schema: "reviewContinuationReviewers", input });
	out.push(
		{ schema: "reviewContinuationReviewers", input: ["42", "7", "42", "1000", "999"] },
		{ schema: "reviewContinuationReviewers", input: Array.from({ length: 25 }, () => "7") },
		{ schema: "reviewContinuationReviewers", input: Array.from({ length: 21 }, () => "x") },
		{ schema: "runPullRequest", input: pullRequestOf({}) },
	);
	for (let i = 0; i < random; i++) {
		out.push({ schema: "reviewContinuationReviewers", input: reviewerList() });
		out.push({ schema: "runPullRequest", input: pullRequest() });
	}
	return out;
}

function pullRequestOf(fields: Record<string, unknown>): unknown {
	return {
		repository: "acme/widgets",
		number: 7,
		url: "https://github.com/acme/widgets/pull/7",
		...fields,
	};
}

export function digest(value: unknown): string {
	let hash = 2_166_136_261;
	for (const char of JSON.stringify(value) ?? "undefined") {
		hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16_777_619) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}
