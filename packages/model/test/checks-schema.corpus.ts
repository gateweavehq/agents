/**
 * A repository's checks as people type them, made by a seeded generator, so
 * checks-schema.cases.json holds only the answers zod gave (AGT-391): a digest of the list it gave
 * back, or each problem's path and words. The page shows the first problem.
 */
import { CHECK_LIMITS } from "../src";

let seed = 391;
function next(): number {
	seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
	return seed / 2_147_483_648;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

const EMOJI = "\u{1F600}";
const LONG = CHECK_LIMITS.commandLength;

const COMMANDS: readonly unknown[] = [
	"pnpm test",
	"  pnpm check  ",
	"",
	"   ",
	"pnpm\ttest",
	"pnpm test\n",
	"a\rb",
	"a\u0000b",
	"a\u007fb",
	"a\u0085b",
	"a\u2028b",
	"a\u200bb",
	"a".repeat(LONG),
	"a".repeat(LONG + 1),
	EMOJI.repeat(LONG),
	EMOJI.repeat(LONG + 1),
	` ${"a".repeat(LONG)}`,
	`${"a".repeat(LONG + 1)}\n`,
	" \n ",
	null,
	5,
	["pnpm"],
	{ command: "pnpm test" },
	undefined,
];

export function checksCases(random: number): unknown[] {
	seed = 391;
	const out: unknown[] = [[], "pnpm test", null, {}, 5];
	for (const command of COMMANDS) out.push([command], ["pnpm test", command]);
	for (const n of [CHECK_LIMITS.commands - 1, CHECK_LIMITS.commands, CHECK_LIMITS.commands + 1]) {
		out.push(Array.from({ length: n }, () => "pnpm test"));
		out.push(Array.from({ length: n }, () => ""));
	}
	for (let i = 0; i < random; i++) {
		const length = Math.floor(next() * (CHECK_LIMITS.commands + 3));
		out.push(Array.from({ length }, () => (next() < 0.6 ? "pnpm test" : pick(COMMANDS))));
	}
	return out;
}

export function digest(value: unknown): string {
	let hash = 2_166_136_261;
	for (const char of JSON.stringify(value) ?? "undefined") {
		hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16_777_619) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}
