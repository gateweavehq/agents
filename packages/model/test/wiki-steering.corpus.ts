/**
 * The inputs wiki-steering.test.ts reads, made by a seeded generator so the cases file holds only
 * the answers. The answers were recorded from the zod schemas before the move (AGT-391); a case's
 * number finds its input again.
 */

const EMOJI = "\u{1F600}";

let seed = 391;
function next(): number {
	seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
	return seed / 2_147_483_648;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

/** Values a field can take instead of its own: wrong types, and texts at and past each limit. */
const ODD: readonly unknown[] = [
	undefined,
	null,
	"",
	"   ",
	" x ",
	0,
	1.5,
	true,
	[],
	{},
	["a"],
	"a".repeat(200),
	"a".repeat(201),
	`  ${"a".repeat(200)}  `,
	"a".repeat(10_001),
	// zod counted text in code points: an emoji is one character, though it is two UTF-16 units.
	EMOJI,
	EMOJI.repeat(150),
	EMOJI.repeat(200),
	EMOJI.repeat(201),
	`  ${EMOJI.repeat(200)}  `,
	EMOJI.repeat(6000),
	EMOJI.repeat(10_000),
	EMOJI.repeat(10_001),
	"\uD83D",
	"\uD83D".repeat(201),
	"\uDE00\uD83D".repeat(101),
];

function base(): Record<string, unknown> {
	const pages = Array.from({ length: 1 + Math.floor(next() * 4) }, (_, i) => ({
		title: `Page ${i}`,
		purpose: `Purpose ${i}`,
		...(i > 0 && next() < 0.5 ? { parent: `Page ${Math.floor(next() * i)}` } : {}),
		...(next() < 0.4
			? { page_notes: [{ content: "note", ...(next() < 0.5 ? { author: "Ada" } : {}) }] }
			: {}),
	}));
	return { repo_notes: next() < 0.5 ? [] : [{ content: "a note" }], pages };
}

function mutate(value: unknown, depth = 0): unknown {
	if (next() < 0.15 || depth > 4) return pick(ODD);
	if (Array.isArray(value)) {
		const copy = value.map((item) => (next() < 0.3 ? mutate(item, depth + 1) : item));
		if (next() < 0.1) copy.push(pick(ODD));
		if (next() < 0.1) copy.length = 0;
		return copy;
	}
	if (value && typeof value === "object") {
		const copy: Record<string, unknown> = { ...(value as Record<string, unknown>) };
		for (const key of Object.keys(copy)) {
			const roll = next();
			if (roll < 0.1) Reflect.deleteProperty(copy, key);
			else if (roll < 0.35) copy[key] = mutate(copy[key], depth + 1);
		}
		if (next() < 0.05) copy.extra = 1;
		return copy;
	}
	return next() < 0.5 ? pick(ODD) : value;
}

/** Each rule the steering file has, broken once on purpose. */
function broken(): unknown[] {
	const page = (title: string, parent?: string) => ({
		title,
		purpose: "p",
		...(parent ? { parent } : {}),
	});
	return [
		{ repo_notes: [], pages: [page("Same"), page("Same")] },
		{ repo_notes: [], pages: [page("A", "Nowhere")] },
		{ repo_notes: [], pages: [page("A", "B"), page("B", "A")] },
		{ repo_notes: Array.from({ length: 101 }, () => ({ content: "n" })), pages: [page("A")] },
		{ repo_notes: [], pages: Array.from({ length: 31 }, (_, i) => page(`P${i}`)) },
		{ repo_notes: [], pages: [page("Same"), page("Same"), page("X", "Gone")] },
		{ repo_notes: [], pages: [page(EMOJI.repeat(200)), page("B", EMOJI.repeat(200))] },
		{ repo_notes: [], pages: [page(EMOJI.repeat(201))] },
		[],
		null,
		3,
		"text",
		{},
		{ repo_notes: [] },
		{ pages: [] },
	];
}

/** The `.devin/wiki.json` texts: a few that are not JSON, each rule broken, then seeded changes. */
export function steeringTexts(count: number): string[] {
	seed = 391;
	const texts = [
		"{",
		"",
		"null",
		"[]",
		...broken().map((value) => JSON.stringify(value) ?? "null"),
	];
	for (let i = 0; texts.length < count; i++) {
		texts.push(JSON.stringify(i % 5 === 0 ? base() : mutate(base())) ?? "null");
	}
	return texts;
}

/** What a member sends to have a wiki written: every provider, and models at and past the limit. */
export function startInputs(): unknown[] {
	const inputs: unknown[] = [null, [], "x", {}];
	for (const provider of ["anthropic", "openai", "google", "other", "", 1, null]) {
		for (const model of [
			undefined,
			"",
			"  ",
			" gpt ",
			"m".repeat(200),
			"m".repeat(201),
			EMOJI.repeat(200),
			EMOJI.repeat(201),
			` ${EMOJI.repeat(200)} `,
			"\uD83D".repeat(201),
			5,
			null,
			["m"],
		]) {
			inputs.push({ provider, extra: 1, ...(model === undefined ? {} : { model }) });
		}
	}
	return inputs;
}

/** A short, stable name for an accepted steering file, so the cases file stays small. */
export function digest(value: unknown): string {
	let hash = 2_166_136_261;
	for (const char of JSON.stringify(value)) {
		hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16_777_619) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}
