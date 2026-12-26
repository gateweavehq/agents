/**
 * The plain values the registry's methods take beside their objects. What zod's inline schemas
 * made of each (its problems, or the value kept) was recorded on the parent of the commit that
 * added this file (AGT-391) in inline-checks.cases.json, in this order. A kept text over 4,096
 * characters is recorded as its length and SHA-256.
 */
import { REVIEW_MESSAGE_LIMIT } from "@gateweave/agents-model";

const OTHER: readonly unknown[] = [null, undefined, true, false, 5, "5", [], {}, Number.NaN];
const text = (n: number, char = "a") => char.repeat(n);
const EMOJI = "\u{1F600}";
const around = (n: number) => [text(n - 1), text(n), text(n + 1)];
const texts = (most: number) => [
	"",
	" ",
	"x",
	"  x  ",
	...around(most),
	` ${text(most)} `,
	`${text(most - 1)}${EMOJI}`,
	`${text(most)}${EMOJI}`,
	...OTHER,
];
const NUMBERS: readonly unknown[] = [
	0,
	1,
	-1,
	1.5,
	-0,
	2 ** 53,
	Number.MAX_SAFE_INTEGER,
	Number.POSITIVE_INFINITY,
	Number.NEGATIVE_INFINITY,
	"1",
	...OTHER,
];

export const CHECKS = {
	setterName: texts(200),
	headerMap: [{}, { a: "b" }, { a: 1 }, { a: "b", c: null }, { "": "" }, [["a", "b"]], ...OTHER],
	wholeNumber: NUMBERS,
	positiveWhole: NUMBERS,
	flag: OTHER,
	digestText: [
		text(64),
		text(63),
		text(65),
		"",
		`${text(63)}${EMOJI}`,
		`${text(62)}${EMOJI}`,
		...OTHER,
	],
	text1000: texts(1000),
	text200: texts(200),
	text500: texts(500),
	setupLink: [
		"https://setup.example.com",
		" https://setup.example.com ",
		"mailto:x@example.com",
		"http://localhost:3000/x",
		"nope",
		" nope ",
		"",
		"//example.com",
		`https://a.example/${text(1981)}`,
		`https://a.example/${text(1982)}`,
		` https://a.example/${text(1982)} `,
		`https://a.example/${text(1981)} `,
		` ${text(2000)}`,
		// Tabs and line breaks: dropped from a link zod kept, and not measured; kept in no link.
		"https://setup.example.com/a\nb",
		" https://setup.example.com/\r\na\tb ",
		"https://setup.example.com/\u000ba",
		"not a\nlink",
		`https://a.example/${text(1981)}\n\n`,
		`https://a.example/${text(1980)}\t\n\r`,
		...OTHER,
	],
	evidenceHead: [text(40), text(39), text(41), text(40, "A"), ` ${text(40)}`, "", ...OTHER],
	evidencePullNumber: [...NUMBERS, Number.MAX_SAFE_INTEGER + 1],
	optionalVersion: NUMBERS,
	text100AtMost: texts(100),
	reviewMessage: ["", "hi", text(REVIEW_MESSAGE_LIMIT), text(REVIEW_MESSAGE_LIMIT + 1), ...OTHER],
	requestId: [
		"0c8b9f1e-3a5d-4c2b-9e7f-1a2b3c4d5e6f",
		"0C8B9F1E-3A5D-4C2B-9E7F-1A2B3C4D5E6F",
		"00000000-0000-0000-0000-000000000000",
		"0c8b9f1e-3a5d-4c2b-9e7f-1a2b3c4d5e6",
		"0c8b9f1e3a5d4c2b9e7f1a2b3c4d5e6f",
		"0c8b9f1e-3a5d-0c2b-9e7f-1a2b3c4d5e6f",
		" 0c8b9f1e-3a5d-4c2b-9e7f-1a2b3c4d5e6f",
		"",
		...OTHER,
	],
	applicationState: ["open", "merged", "closed", "Open", "draft", "", ...OTHER],
	repositoryProvider: ["github", "gitlab", "GitHub", "bitbucket", "", ...OTHER],
} as const;

export type CheckName = keyof typeof CHECKS;

export function inlineCases(): { check: CheckName; value: unknown }[] {
	return (Object.keys(CHECKS) as CheckName[]).flatMap((check) =>
		CHECKS[check].map((value) => ({ check, value })),
	);
}
