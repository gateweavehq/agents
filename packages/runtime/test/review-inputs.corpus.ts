/**
 * Inputs for submit_review, made by a seeded generator from a valid finding changed in one to three
 * places, so review-inputs.cases.json holds only the answers zod gave (AGT-391): a digest of what
 * it gave back, or the text the model read when it refused.
 */
import { REVIEW_LIMITS } from "@gateweave/agents-model";

type Json = { [key: string]: unknown };

const EMOJI = "\u{1F600}";

let seed = 391;
function next(): number {
	seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
	return seed / 2_147_483_648;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

const ODD: readonly unknown[] = [null, true, 5, "", [], {}, ["a"], 1.5, undefined];

/** Text around a length limit: at, below and past it, in plain letters, emoji and with spaces. */
function around(limit: number, min = 1): unknown[] {
	const out: unknown[] = [];
	for (const n of [min - 1, min, limit - 1, limit, limit + 1]) {
		if (n < 0) continue;
		out.push("a".repeat(n), EMOJI.repeat(n), ` ${"a".repeat(Math.max(0, n - 2))} `);
	}
	return out;
}

const COMMANDS: readonly unknown[] = [
	"pnpm test",
	"  pnpm test  ",
	"",
	"   ",
	"pnpm\ttest",
	"pnpm test\n",
	"a\rb",
	"a\u0000b",
	"a\u007fb",
	"a\u0085b",
	"a\u2028b",
	`${"a".repeat(300)}`,
	`${"a".repeat(301)}`,
	`${EMOJI.repeat(300)}`,
	` ${"a".repeat(300)}`,
	"\n",
	...ODD,
];

const FIELDS: Record<string, readonly unknown[]> = {
	severity: ["critical", "high", "medium", "low", "High", "info", ...ODD],
	path: ["src/a.ts", "./src/a.ts", ".", "./", "a", ".src", " ./a", ...ODD],
	line: [1, 0, -1, 2, 1.5, 2 ** 53, 2 ** 53 - 1, "3", Number.NaN, ...ODD],
	side: ["LEFT", "RIGHT", "left", "BOTH", ...ODD],
	title: [...around(REVIEW_LIMITS.title), "  \t ", ...ODD],
	failingCase: [...around(REVIEW_LIMITS.failingCase), "\n", ...ODD],
	criterion: [...around(REVIEW_LIMITS.criterion, 0), ...ODD],
	test: [
		...ODD,
		{ path: "test/a.test.ts", content: "it()", command: "pnpm test" },
		{ path: "test/a.test.ts", content: "it()" },
		{ path: "test/a.test.ts", content: "it()", command: "pnpm test", extra: 1 },
	],
};

const TEST_FIELDS: Record<string, readonly unknown[]> = {
	path: [...around(REVIEW_LIMITS.testPath), "   ", ...ODD],
	content: [
		"",
		"x",
		"x".repeat(REVIEW_LIMITS.testContent),
		"x".repeat(REVIEW_LIMITS.testContent + 1),
		...ODD,
	],
	command: COMMANDS,
};

function finding(): Json {
	return {
		severity: "high",
		path: "src/a.ts",
		line: 3,
		side: "RIGHT",
		title: "A title",
		failingCase: "When x, y",
		criterion: "z",
		test: { path: "test/a.test.ts", content: "it()", command: "pnpm test" },
	};
}

/** One object changed in one place: a key set to a value, or left out when the value is undefined. */
function changed(base: Json, key: string, value: unknown): Json {
	const entries = Object.entries(base).filter(([k]) => k !== key || value !== undefined);
	const out = Object.fromEntries(entries.map(([k, v]) => [k, k === key ? value : v]));
	if (value !== undefined && !(key in base)) out[key] = value;
	return out;
}

/** Each case: the input submit_review got. */
export function reviewCases(random: number): unknown[] {
	seed = 391;
	const out: unknown[] = [];
	const one = (f: Json) => {
		out.push({ findings: [f] });
	};
	one(finding());
	for (const [key, values] of Object.entries(FIELDS)) {
		for (const value of values) one(changed(finding(), key, value));
	}
	for (const [key, values] of Object.entries(TEST_FIELDS)) {
		for (const value of values) {
			const base = finding();
			one({ ...base, test: changed(base.test as Json, key, value) });
		}
	}
	one({ ...finding(), extra: 1 });
	for (let i = 0; i < random; i++) {
		let f = finding();
		const changes = 1 + Math.floor(next() * 3);
		for (let c = 0; c < changes; c++) {
			if (next() < 0.3) {
				const key = pick(Object.keys(TEST_FIELDS));
				const test = typeof f.test === "object" && f.test !== null ? (f.test as Json) : {};
				f = { ...f, test: changed(test, key, pick(TEST_FIELDS[key] ?? [])) };
			} else {
				const key = pick(Object.keys(FIELDS));
				f = changed(f, key, pick(FIELDS[key] ?? []));
			}
		}
		const count = pick([1, 1, 1, 2, 3]);
		out.push({ findings: Array.from({ length: count }, (_, at) => (at === 0 ? f : finding())) });
	}
	const bad = { ...finding(), path: "./a" };
	for (const n of [0, 1, 19, 20, 21]) out.push({ findings: Array.from({ length: n }, finding) });
	out.push({ findings: Array.from({ length: 21 }, () => bad) });
	out.push({ findings: [bad, { ...finding(), line: 0 }, finding()] });
	out.push(
		{},
		{ findings: null },
		{ findings: finding() },
		{ findings: "x" },
		{ findings: [], extra: 1 },
	);
	out.push(null, [], "x", 5);
	return out;
}
