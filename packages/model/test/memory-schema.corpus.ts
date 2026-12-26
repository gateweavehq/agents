/**
 * The inputs memory-schema.test.ts reads, made by a seeded generator so the cases file holds only
 * the answers, which were recorded from the zod schemas before the move (AGT-391).
 */

const EMOJI = "\u{1F600}";

let seed = 391;
function next(): number {
	seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
	return seed / 2_147_483_648;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

const TEXTS: readonly unknown[] = [
	"",
	"   ",
	" x ",
	"The API is written in Rust.",
	"a".repeat(64),
	"a".repeat(65),
	"a".repeat(2000),
	"a".repeat(2001),
	` ${"a".repeat(2000)} `,
	// zod counted text in code points: an emoji is one character, though it is two UTF-16 units.
	EMOJI,
	EMOJI.repeat(64),
	EMOJI.repeat(65),
	EMOJI.repeat(200),
	EMOJI.repeat(201),
	EMOJI.repeat(500),
	EMOJI.repeat(501),
	EMOJI.repeat(2000),
	EMOJI.repeat(2001),
	"\uD83D".repeat(65),
];

const LINKS: readonly unknown[] = [
	"https://example.com/notes",
	"  https://example.com/a b  ",
	"HTTPS://EXAMPLE.COM",
	"https:example.com",
	"https:/path",
	"https://exa\nmple.com",
	"https://example.com/\tx",
	"http://example.com",
	"javascript:alert(1)",
	"ftp://example.com",
	"example.com",
	"https://",
	"https://[::1]/",
	`https://example.com/${"a".repeat(1990)}`,
	`https://example.com/${"a".repeat(1981)}`,
	`https://example.com/${EMOJI.repeat(990)}`,
	"",
	"   ",
];

const NUMBERS: readonly unknown[] = [
	0,
	1,
	-1,
	1.5,
	-0.5,
	100_000,
	100_001,
	2 ** 53,
	-(2 ** 53),
	1e21,
	Number.NaN,
	Number.POSITIVE_INFINITY,
	"5",
	1_800_000_000_000,
];

const KEYS: readonly unknown[] = [
	"staging-url",
	"Staging-URL",
	" key ",
	"Bad Key",
	"-lead",
	"a.b:c_d-e",
	"a".repeat(80),
	"a".repeat(81),
	EMOJI,
	"\u0130stanbul",
	"",
];

const ODD: readonly unknown[] = [
	undefined,
	null,
	true,
	[],
	{},
	["a"],
	5,
	"fact",
	"agent",
	"workspace",
	"live",
	"rumor",
];

const FIELDS: Record<string, readonly unknown[]> = {
	text: TEXTS,
	query: TEXTS,
	search: TEXTS,
	id: TEXTS,
	scopeId: TEXTS,
	supersedes: TEXTS,
	sourceLabel: TEXTS,
	sourceUrl: LINKS,
	expiresAt: NUMBERS,
	offset: NUMBERS,
	limit: NUMBERS,
	topicKey: KEYS,
	kind: ["fact", "decision", "preference", "rumor", ""],
	scope: ["workspace", "agent", "repository", "person", "other"],
	state: ["live", "waiting", "forgotten", "other"],
};

export const MEMORY_SCHEMAS = [
	"memoryInput",
	"memoryEditInput",
	"memoryFilter",
	"rememberInput",
	"recallInput",
] as const;

const BASES: Record<(typeof MEMORY_SCHEMAS)[number], () => Record<string, unknown>> = {
	memoryInput: () => ({ text: "A note", kind: "fact" }),
	memoryEditInput: () => ({ id: "m-1", text: "A note", kind: "fact" }),
	memoryFilter: () => ({}),
	rememberInput: () => ({ text: "A note", kind: "fact" }),
	recallInput: () => ({ query: "" }),
};

/** Each case: a schema's name and an input, a valid one changed in one to three places. */
export function memoryCases(perSchema: number): { schema: string; input: unknown }[] {
	seed = 391;
	const out: { schema: string; input: unknown }[] = [];
	for (const schema of MEMORY_SCHEMAS) {
		for (let i = 0; i < perSchema; i++) {
			if (i % 50 === 49) {
				out.push({ schema, input: pick([null, [], "x", 5]) });
				continue;
			}
			const input = BASES[schema]();
			const changes = 1 + Math.floor(next() * 3);
			for (let c = 0; c < changes; c++) {
				const field = pick(Object.keys(FIELDS));
				const roll = next();
				if (roll < 0.1) Reflect.deleteProperty(input, field);
				else if (roll < 0.2) input[field] = pick(ODD);
				else input[field] = pick(FIELDS[field] ?? ODD);
			}
			if (next() < 0.05) input.extra = 1;
			out.push({ schema, input });
		}
	}
	return out;
}

/** A short, stable name for an accepted input's output, so the cases file stays small. */
export function digest(value: unknown): string {
	let hash = 2_166_136_261;
	for (const char of JSON.stringify(value)) {
		hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16_777_619) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}
