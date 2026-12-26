/**
 * Inputs for the registry's reads of a review setup and of a review's counts, whose answers were
 * recorded from zod at 9011a2f (AGT-391) in review-setup.cases.json, in this order.
 */
const OTHER: readonly unknown[] = [null, undefined, true, "5", [], {}, Number.NaN];
const EMOJI = "\u{1F600}";

const plan = (fields: Record<string, unknown> = {}) => ({
	provider: "anthropic",
	model: "claude-sonnet-5-5",
	engine: "gateweave",
	repositoryId: "r-1",
	instructions: "Review it.",
	...fields,
});

const planFields: Record<string, readonly unknown[]> = {
	name: [
		"Reviewer",
		"  Reviewer  ",
		"",
		"   ",
		"x".repeat(200),
		"x".repeat(201),
		EMOJI.repeat(200),
		EMOJI.repeat(201),
		...OTHER,
	],
	provider: ["workers-ai", "", "OpenAI", ...OTHER],
	model: [" gpt-5 ", "", "a b", "x".repeat(201), ...OTHER],
	engine: ["claude-code", "", "aider", ...OTHER],
	repositoryId: ["", "x".repeat(64), "x".repeat(65), EMOJI.repeat(64), EMOJI.repeat(65), ...OTHER],
	instructions: [
		"",
		"x".repeat(256 * 1024),
		"x".repeat(256 * 1024 + 1),
		EMOJI.repeat(256 * 1024 + 1),
		...OTHER,
	],
};

const counts = (fields: Record<string, unknown> = {}) => ({
	found: 3,
	shown: 2,
	proven: 1,
	...fields,
});
const countValues: readonly unknown[] = [
	0,
	1000,
	1001,
	-1,
	1.5,
	"3",
	2 ** 53,
	Number.POSITIVE_INFINITY,
	...OTHER,
];

export type ReviewSetupCase = { schema: "plan" | "counts"; value: unknown };

export function reviewSetupCases(): ReviewSetupCase[] {
	const cases: ReviewSetupCase[] = [{ schema: "plan", value: plan() }];
	for (const [field, values] of Object.entries(planFields)) {
		for (const value of values) cases.push({ schema: "plan", value: plan({ [field]: value }) });
	}
	cases.push(
		{ schema: "plan", value: { ...plan(), extra: 1 } },
		{ schema: "plan", value: plan({ name: "", model: "", repositoryId: "", instructions: "" }) },
		...OTHER.map((value) => ({ schema: "plan" as const, value })),
		{ schema: "counts", value: counts() },
	);
	for (const field of ["found", "shown", "proven"]) {
		for (const value of countValues)
			cases.push({ schema: "counts", value: counts({ [field]: value }) });
	}
	cases.push(
		{ schema: "counts", value: { ...counts(), extra: 1 } },
		{ schema: "counts", value: { found: -1, shown: 1.5, proven: "x" } },
		...OTHER.map((value) => ({ schema: "counts" as const, value })),
	);
	return cases;
}
