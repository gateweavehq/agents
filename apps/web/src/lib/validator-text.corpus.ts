/**
 * What pages send to the server functions whose validators moved to Valibot, made by a seeded
 * generator. validator-text.cases.json holds what the zod validators answered at b71246b, before
 * any of them moved (AGT-391): the exact error message TanStack Start built from their problems,
 * or the value the handler got.
 */
import {
	KEYED_PROVIDERS,
	MEMORY_KINDS,
	MEMORY_SCOPES,
	MEMORY_STATES,
} from "@gateweave/agents-model";

let seed = 606;
function next(): number {
	seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
	return seed / 2_147_483_648;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

export const INPUTS = [
	"workspaceSlug",
	"invitationId",
	"githubDisconnect",
	"memoryList",
	"memoryCreate",
	"memoryEdit",
	"memoryTarget",
	"wikiPage",
	"wikiStart",
	"repositoryChecksSave",
	"reviewContinuationConsent",
] as const;
export type InputName = (typeof INPUTS)[number];
export type InputCase = { input: InputName; value: unknown };

const EMOJI = "\u{1F600}";
const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const SLUGS: readonly unknown[] = ["acme", "", " ", EMOJI, ...OTHER];
const text = (n: number, char = "a") => char.repeat(n);
/** Text either side of a limit, counted in characters and in code points. */
const around = (limit: number): unknown[] => [
	text(limit),
	text(limit + 1),
	text(limit, EMOJI),
	text(limit + 1, EMOJI),
];
const IDS: readonly unknown[] = ["m-1", "", ...around(64), ...OTHER];
const KINDS: readonly unknown[] = [...MEMORY_KINDS, "", "Fact", ...OTHER];
const SCOPES: readonly unknown[] = [...MEMORY_SCOPES, "", "team", ...OTHER];
const MEMORY_TEXT: readonly unknown[] = [
	"Ship on Fridays",
	"  padded  ",
	"",
	"   ",
	...around(2000),
	` ${text(2000)} `,
	...OTHER,
];
const SOURCE_LABELS: readonly unknown[] = ["Notes", "", "  ", ...around(200), ...OTHER];
const SOURCE_URLS: readonly unknown[] = [
	"https://example.com/a",
	"  https://example.com/b  ",
	"http://example.com",
	"ftp://example.com",
	"https://",
	"not a link",
	"",
	`https://example.com/${text(1980)}`,
	`https://example.com/${text(1981)}`,
	...OTHER,
];
const TIMES: readonly unknown[] = [1, 0, -1, 1.5, 2 ** 53, Number.MAX_SAFE_INTEGER, ...OTHER];
const TOPIC_KEYS: readonly unknown[] = [
	"release:2026",
	"Release.Notes",
	"  key  ",
	"",
	"-dash-first",
	"has space",
	"ü",
	...around(120),
	...OTHER,
];

const REVIEWER_LISTS: readonly unknown[] = [
	[],
	["42"],
	["42", "7", "42"],
	["0"],
	["01"],
	["42", 7],
	[String(2 ** 64), "1".repeat(20), "1".repeat(21)],
	Array.from({ length: 20 }, (_, i) => String(i + 1)),
	Array.from({ length: 21 }, (_, i) => String(i + 1)),
	Array.from({ length: 21 }, () => "x"),
	...OTHER,
];

type Bag = Record<string, unknown>;
type Shape = { base: () => Bag | string; pools: Record<string, readonly unknown[]> };

const SHAPES: Record<InputName, Shape> = {
	workspaceSlug: { base: () => "acme", pools: { "": SLUGS } },
	invitationId: { base: () => "inv-1", pools: { "": ["", ...around(128), ...OTHER] } },
	githubDisconnect: {
		base: () => ({ slug: "acme", installationId: "123" }),
		pools: { slug: SLUGS, installationId: ["", ...around(32), ...OTHER] },
	},
	memoryList: {
		base: () => ({ slug: "acme", filter: {} }),
		pools: {
			slug: SLUGS,
			filter: [null, "x", [], { search: "a" }],
			"filter.search": ["", "deploy", ...around(500), ...OTHER],
			"filter.kind": KINDS,
			"filter.scope": SCOPES,
			"filter.state": [...MEMORY_STATES, "", "gone", ...OTHER],
			"filter.offset": [0, 10, -1, 1.5, 100_000, 100_001, ...OTHER],
		},
	},
	memoryCreate: {
		base: () => ({ slug: "acme", memory: { text: "Ship on Fridays", kind: "fact" } }),
		pools: {
			slug: SLUGS,
			memory: [null, "x", []],
			"memory.text": MEMORY_TEXT,
			"memory.kind": KINDS,
			"memory.scope": SCOPES,
			"memory.scopeId": IDS,
			"memory.sourceLabel": SOURCE_LABELS,
			"memory.sourceUrl": SOURCE_URLS,
			"memory.expiresAt": TIMES,
			"memory.topicKey": TOPIC_KEYS,
			"memory.supersedes": IDS,
		},
	},
	memoryEdit: {
		base: () => ({ slug: "acme", memory: { id: "m-1", text: "Ship on Fridays", kind: "fact" } }),
		pools: {
			slug: SLUGS,
			memory: [null, "x", []],
			"memory.id": IDS,
			"memory.text": MEMORY_TEXT,
			"memory.kind": KINDS,
			"memory.sourceLabel": SOURCE_LABELS,
			"memory.sourceUrl": SOURCE_URLS,
			"memory.expiresAt": TIMES,
		},
	},
	memoryTarget: {
		base: () => ({ slug: "acme", memoryId: "m-1" }),
		pools: { slug: SLUGS, memoryId: IDS },
	},
	wikiPage: {
		base: () => ({ slug: "acme", repositoryId: "repo-1" }),
		pools: { slug: SLUGS, repositoryId: IDS, page: ["home", "", ...around(64), ...OTHER] },
	},
	wikiStart: {
		base: () => ({
			slug: "acme",
			repositoryId: "repo-1",
			choice: { provider: KEYED_PROVIDERS[0], model: "m" },
		}),
		pools: {
			slug: SLUGS,
			repositoryId: IDS,
			choice: [null, "x", []],
			"choice.provider": [...KEYED_PROVIDERS, "", "OpenAI", ...OTHER],
			"choice.model": ["gpt-5", "  gpt-5  ", "", "   ", ...around(200), ` ${text(200)} `, ...OTHER],
		},
	},
	repositoryChecksSave: {
		base: () => ({ slug: "acme", repositoryId: "repo-1", checks: ["pnpm test"] }),
		pools: {
			slug: SLUGS,
			repositoryId: IDS,
			checks: [
				[],
				["  pnpm check  "],
				[""],
				["   "],
				["pnpm\ttest"],
				["a\nb"],
				[text(300)],
				[text(301)],
				[text(301, EMOJI)],
				["a", "b", "c", "d", "e"],
				["a", "b", "c", "d", "e", "f"],
				["", "", "", "", "", ""],
				[5],
				[null, "x"],
				...OTHER,
			],
		},
	},
	reviewContinuationConsent: {
		base: () => ({ slug: "acme", repositoryId: "repo-1", reviewers: ["42"] }),
		pools: {
			slug: SLUGS,
			repositoryId: IDS,
			reviewers: REVIEWER_LISTS,
			extra: ["kept out"],
			other: [1],
		},
	},
};

/** The value with `item` at `path` ("" for the whole value), or with that key left out. */
function put(value: unknown, path: string, item: unknown, drop: boolean): unknown {
	if (path === "") return item;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
	const bag = value as Bag;
	const [head, rest] = path.split(".") as [string, string | undefined];
	if (rest === undefined) {
		if (drop) delete bag[head];
		else bag[head] = item;
	} else {
		put(bag[head], rest, item, drop);
	}
	return value;
}

/** Every pool item once in the base value, each key left out once, then `random` mixed changes. */
export function inputCases(random: number): InputCase[] {
	seed = 606;
	const out: InputCase[] = [];
	for (const input of INPUTS) {
		const { base, pools } = SHAPES[input];
		const paths = Object.keys(pools);
		out.push({ input, value: base() });
		for (const path of paths) {
			for (const item of pools[path] ?? []) {
				out.push({ input, value: put(base(), path, item, false) });
			}
			if (path !== "") out.push({ input, value: put(base(), path, undefined, true) });
		}
		for (let i = 0; i < random; i++) {
			let value: unknown = base();
			const changes = 1 + Math.floor(next() * 3);
			for (let j = 0; j < changes; j++) {
				const path = pick(paths);
				value = put(value, path, pick(pools[path] ?? []), path !== "" && next() < 0.12);
			}
			if (typeof value === "object" && value !== null && !Array.isArray(value) && next() < 0.1) {
				(value as Bag).extra = "kept out";
			}
			out.push({ input, value });
		}
	}
	return out;
}
