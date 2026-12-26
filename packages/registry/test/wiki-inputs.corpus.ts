/**
 * What the wiki workflow and the pages might hand the wikis: page numbers, repository names, page
 * positions, failures, plans, pages and the tokens they used. What zod kept of each, or the error it
 * threw, was recorded on the parent of the commit that moved these readers to Valibot (AGT-391) in
 * wiki-inputs.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}];
const EMOJI = "\u{1F600}";

function cases(good: Record<string, unknown>, pools: Record<string, readonly unknown[]>) {
	const out: unknown[] = [good];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good, [key]: item });
	}
	out.push({ ...good, extra: 1 }, ...OTHER);
	return out;
}

const page = {
	title: "Overview",
	purpose: "What the repository is for",
	parent: null,
	notes: ["n"],
	files: ["src/a.ts"],
};
const plan = { steered: false, steeringProblem: null, notes: [], pages: [page] };
const tokens = { input: 10, output: 20, cacheRead: 0, cacheWrite: 1 };
const counts = [
	0,
	5,
	-1,
	1.5,
	Number.MAX_SAFE_INTEGER,
	Number.MAX_SAFE_INTEGER + 1,
	Number.NaN,
	Number.POSITIVE_INFINITY,
	"5",
	null,
	undefined,
];
const titles = [
	"  Overview  ",
	"\tOverview\n",
	"   ",
	"",
	"x".repeat(200),
	"x".repeat(201),
	` ${"x".repeat(200)} `,
	EMOJI.repeat(100),
	EMOJI.repeat(101),
	5,
	null,
	undefined,
];

export const WIKI_INPUTS = {
	pageNumber: [
		"1",
		"12",
		"1.2.3",
		"1.2.3.4.5",
		"1.2.3.4.5.6",
		"123",
		"1.",
		".1",
		"a",
		"",
		" 1",
		"1\n",
		...OTHER,
	],
	repositoryFullName: [
		"a/b",
		"ab",
		"",
		"x".repeat(300),
		"x".repeat(301),
		`${EMOJI}a`,
		EMOJI.repeat(150),
		EMOJI.repeat(151),
		...OTHER,
	],
	pagePosition: [0, 1, 30, 31, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, -0, ...OTHER],
	failure: [
		"",
		"why",
		"x".repeat(2000),
		"x".repeat(2001),
		EMOJI.repeat(1000),
		EMOJI.repeat(1001),
		...OTHER,
	],
	wikiPlanInput: [
		...cases(plan, {
			steered: [true, "true", null, undefined],
			steeringProblem: ["", "x".repeat(1000), "x".repeat(1001), 5, undefined],
			notes: [
				["x".repeat(10_000)],
				["x".repeat(10_001)],
				Array(100).fill("n"),
				Array(101).fill("n"),
				[5],
				"n",
				null,
			],
			pages: [[], Array(30).fill(page), Array(31).fill(page), [null], "x", null, undefined],
		}),
		...[
			...titles.map((title) => ({ ...page, title })),
			...titles.map((purpose) => ({ ...page, purpose })),
			...titles.map((parent) => ({ ...page, parent })),
			{ ...page, purpose: "x".repeat(10_000) },
			{ ...page, purpose: ` ${"x".repeat(10_000)}` },
			{ ...page, purpose: "x".repeat(10_001) },
			{ ...page, notes: ["x".repeat(10_001)] },
			{ ...page, notes: Array(101).fill("n") },
			{ ...page, notes: undefined },
			{ ...page, files: [] },
			{ ...page, files: [""] },
			{ ...page, files: [" "] },
			{ ...page, files: ["x".repeat(1024)] },
			{ ...page, files: ["x".repeat(1025)] },
			{ ...page, files: Array(50).fill("a") },
			{ ...page, files: Array(51).fill("a") },
			{ ...page, files: [5] },
			{ ...page, extra: 1 },
		].map((each) => ({ ...plan, pages: [each] })),
	],
	wikiPageInput: cases(
		{ body: "# Overview", sources: [{ path: "src/a.ts", lines: 3 }] },
		{
			body: [
				"",
				"x".repeat(60_200),
				"x".repeat(60_201),
				EMOJI.repeat(30_100),
				EMOJI.repeat(30_101),
				5,
				null,
				undefined,
			],
			sources: [
				[],
				Array(24).fill({ path: "a", lines: null }),
				Array(25).fill({ path: "a", lines: null }),
				...counts.map((lines) => [{ path: "a", lines }]),
				[{ path: "", lines: 1 }],
				[{ path: "x".repeat(1025), lines: 1 }],
				[{ lines: 1 }],
				[{ path: "a" }],
				[{ path: "a", lines: 1, extra: 1 }],
				[null],
				"x",
				null,
			],
		},
	),
	wikiUsage: [
		...cases({ tokens, model: "m" }, { tokens: [null, undefined, "x", {}] }),
		...(["input", "output", "cacheRead", "cacheWrite"] as const).flatMap((key) =>
			counts.map((count) => ({ tokens: { ...tokens, [key]: count } })),
		),
		{ tokens: { ...tokens, extra: 1 } },
	],
} satisfies Record<string, readonly unknown[]>;

export type WikiInput = keyof typeof WIKI_INPUTS;
