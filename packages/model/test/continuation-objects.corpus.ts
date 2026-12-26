/**
 * The objects that hold review continuation's ids and times, in the registry, the GitHub package
 * and the app, made by a seeded generator: a valid value, then fields swapped for others, dropped,
 * or added. continuation-objects.cases.json holds only the answers zod gave (AGT-391), and each
 * package's test reads the cases of its own schemas.
 */
import { IDS, TIMESTAMPS } from "./continuation-schema.corpus";

let seed = 3911;
function next(): number {
	seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
	return seed / 2_147_483_648;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

export const OBJECTS = [
	"reviewContinuationRepositoryBinding",
	"reviewContinuationObservation",
	"storedReviewContinuationConsent",
	"reviewContinuationInput",
	"reviewContinuationSnapshot",
	"runEvaluationExpectation",
	"reviewAdmissionExpected",
	"setReviewContinuationConsent",
] as const;
export type ObjectName = (typeof OBJECTS)[number];
export type ObjectCase = { schema: ObjectName; input: unknown };

const OTHER_TYPES: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const EMOJI = "\u{1F600}";
const text = (min: number, max: number, good: string): readonly unknown[] => [
	good,
	...(min > 0 ? ["".padEnd(min - 1, "a")] : [""]),
	"a".repeat(max),
	"a".repeat(max + 1),
	EMOJI.repeat(max),
	EMOJI.repeat(max + 1),
	...OTHER_TYPES,
];
const ROW_IDS = text(1, 64, "repo-1");
const INSTALLATION_IDS = text(1, 100, "100");
const SHORT_INSTALLATION_IDS = text(1, 64, "100");
const CONNECTIONS = text(1, 100, "nonce-1");
const EPOCHS = [
	"",
	"0",
	"epoch-7",
	"a".repeat(100),
	"a".repeat(101),
	EMOJI.repeat(101),
	...OTHER_TYPES,
];
const UUIDS: readonly unknown[] = [
	"4b0f5c3e-8a2d-4f6b-9c1e-2d3f4a5b6c7d",
	"4B0F5C3E-8A2D-4F6B-9C1E-2D3F4A5B6C7D",
	"00000000-0000-0000-0000-000000000000",
	"ffffffff-ffff-ffff-ffff-ffffffffffff",
	"FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF",
	"4b0f5c3e-8a2d-9f6b-9c1e-2d3f4a5b6c7d",
	"4b0f5c3e-8a2d-4f6b-7c1e-2d3f4a5b6c7d",
	"4b0f5c3e8a2d4f6b9c1e2d3f4a5b6c7d",
	"{4b0f5c3e-8a2d-4f6b-9c1e-2d3f4a5b6c7d}",
	"",
	...OTHER_TYPES,
];
const HEX64 = "0123456789abcdef".repeat(4);
const HEX40 = "0123456789abcdef0123456789abcdef01234567";
const HASHES: readonly unknown[] = [
	HEX64,
	"f".repeat(64),
	HEX64.toUpperCase(),
	HEX64.slice(1),
	`${HEX64}0`,
	"",
	...OTHER_TYPES,
];
const COMMITS: readonly unknown[] = [
	HEX40,
	HEX64,
	HEX40.toUpperCase(),
	HEX40.slice(1),
	`${HEX40}0`,
	"main",
	...OTHER_TYPES,
];
const COMMITS_40: readonly unknown[] = [
	HEX40,
	HEX64,
	HEX40.toUpperCase(),
	HEX40.slice(1),
	"",
	...OTHER_TYPES,
];
const NUMBERS: readonly unknown[] = [
	7,
	1,
	0,
	-2,
	1.5,
	Number.MAX_SAFE_INTEGER,
	2 ** 53,
	"7",
	...OTHER_TYPES,
];
const REVIEWER_LISTS: readonly unknown[] = [
	[],
	["42"],
	["42", "7", "42"],
	["0"],
	["42", 7],
	Array.from({ length: 20 }, (_, i) => String(i + 1)),
	Array.from({ length: 21 }, (_, i) => String(i + 1)),
	...OTHER_TYPES,
];
const SEGMENTS: readonly unknown[] = [
	"acme",
	"wid_gets.js",
	".",
	"..",
	"...",
	"a b",
	"a/b",
	"",
	"é",
	...OTHER_TYPES,
];
const BRANCH_REFS: readonly unknown[] = ["gateweave/conv-1", "", " ", EMOJI, ...OTHER_TYPES];
const PATHS: readonly unknown[] = [
	"src/a.ts",
	"a",
	"",
	".",
	"..",
	"../x",
	"/abs",
	"a//b",
	"a/./b",
	"a\\b",
	".git/config",
	"a/.git/b",
	"a\u0000b",
	"a".repeat(4096),
	"a".repeat(4097),
	`${"a/".repeat(2047)}b`,
	...OTHER_TYPES,
];

type Pools = Record<string, readonly unknown[]>;

const BINDING: Pools = {
	repositoryId: ROW_IDS,
	externalId: IDS,
	installationId: INSTALLATION_IDS,
	connection: CONNECTIONS,
	epoch: EPOCHS,
};
const bindingValue = () => ({
	repositoryId: "repo-1",
	externalId: "42",
	installationId: "100",
	connection: "nonce-1",
	epoch: "epoch-7",
});

const SHAPES: Record<ObjectName, { base: () => Record<string, unknown>; pools: Pools }> = {
	reviewContinuationRepositoryBinding: { base: bindingValue, pools: BINDING },
	reviewContinuationObservation: {
		base: () => ({ ...bindingValue(), policyRevision: UUIDS[0] }),
		pools: { ...BINDING, policyRevision: UUIDS },
	},
	storedReviewContinuationConsent: {
		base: () => ({
			...bindingValue(),
			registryId: HEX64,
			revision: UUIDS[0],
			reviewers: ["42", "7"],
			by: "member-1",
			at: 1_766_732_400_000,
		}),
		pools: {
			...BINDING,
			registryId: HASHES,
			revision: UUIDS,
			reviewers: REVIEWER_LISTS,
			by: ROW_IDS,
			at: TIMESTAMPS,
		},
	},
	reviewContinuationInput: {
		base: () => ({
			provider: "github",
			repositoryExternalId: "42",
			installationId: "100",
			pullNumber: 7,
			reviewCommit: HEX40,
			reviewId: "9001",
			reviewerId: "4182",
		}),
		pools: {
			provider: ["github", "gitlab", "GitHub", "", ...OTHER_TYPES],
			repositoryExternalId: IDS,
			installationId: INSTALLATION_IDS,
			pullNumber: NUMBERS,
			reviewCommit: COMMITS,
			reviewId: IDS,
			reviewerId: IDS,
		},
	},
	reviewContinuationSnapshot: {
		base: () => ({
			eligible: true,
			receiptId: "receipt-1",
			installationId: "100",
			expected: {
				owner: "acme",
				repo: "widgets",
				repositoryId: "42",
				pullNumber: 7,
				commitSha: HEX40,
				branchRef: "gateweave/conv-1",
				reviewId: "9001",
				reviewerId: "4182",
			},
			conversationId: "conv-1",
			runId: "run-1",
			provenance: {
				connection: "nonce-1",
				repositoryId: "repo-1",
				epoch: "epoch-7",
				submittedAt: 1_766_732_400_000,
				receivedAt: 1_766_732_400_100,
			},
			policyRevision: UUIDS[0],
			consentedAt: 1_766_732_300_000,
		}),
		pools: {
			eligible: [true, false, "true", ...OTHER_TYPES],
			receiptId: ROW_IDS,
			installationId: INSTALLATION_IDS,
			"expected.owner": ["acme", "", EMOJI, ...OTHER_TYPES],
			"expected.repositoryId": IDS,
			"expected.pullNumber": NUMBERS,
			"expected.commitSha": COMMITS,
			"expected.branchRef": BRANCH_REFS,
			"expected.reviewId": IDS,
			conversationId: ROW_IDS,
			runId: ROW_IDS,
			"provenance.connection": CONNECTIONS,
			"provenance.repositoryId": ROW_IDS,
			"provenance.epoch": EPOCHS,
			"provenance.submittedAt": TIMESTAMPS,
			"provenance.receivedAt": TIMESTAMPS,
			policyRevision: UUIDS,
			consentedAt: TIMESTAMPS,
			expected: [null, {}, "x", []],
			provenance: [null, {}, 5],
		},
	},
	runEvaluationExpectation: {
		base: () => ({
			verifierVersion: 1,
			repositoryId: "42",
			commit: HEX40,
			setupDigest: HEX64,
			path: "src/a.ts",
			beforeHash: HEX64,
			expectedHash: "f".repeat(64),
		}),
		pools: {
			verifierVersion: [1, 2, 0, "1", 1.5, ...OTHER_TYPES],
			repositoryId: IDS,
			commit: COMMITS_40,
			setupDigest: HASHES,
			path: PATHS,
			beforeHash: HASHES,
			expectedHash: HASHES,
		},
	},
	reviewAdmissionExpected: {
		base: () => ({
			owner: "acme",
			repo: "widgets",
			repositoryId: "42",
			pullNumber: 7,
			commitSha: HEX40,
			branchRef: "gateweave/conv-1",
			reviewId: "9001",
			reviewerId: "4182",
			submittedAt: 1_766_732_400_000,
		}),
		pools: {
			owner: SEGMENTS,
			repo: SEGMENTS,
			repositoryId: IDS,
			pullNumber: NUMBERS,
			commitSha: COMMITS_40,
			branchRef: BRANCH_REFS,
			reviewId: IDS,
			reviewerId: IDS,
			submittedAt: TIMESTAMPS,
		},
	},
	setReviewContinuationConsent: {
		base: () => ({ slug: "acme", repositoryId: "repo-1", reviewers: ["42"] }),
		pools: {
			slug: ["acme", "", EMOJI, "a".repeat(500), ...OTHER_TYPES],
			repositoryId: SHORT_INSTALLATION_IDS,
			reviewers: REVIEWER_LISTS,
		},
	},
};

function set(value: Record<string, unknown>, path: string, item: unknown, drop: boolean): void {
	const [head, rest] = path.split(".") as [string, string | undefined];
	if (rest === undefined) {
		if (drop) delete value[head];
		else value[head] = item;
		return;
	}
	const inner = value[head];
	if (inner && typeof inner === "object" && !Array.isArray(inner))
		set(inner as Record<string, unknown>, rest, item, drop);
}

function variant(name: ObjectName): unknown {
	const { base, pools } = SHAPES[name];
	if (next() < 0.03) return pick(OTHER_TYPES);
	const value = base();
	const changes = Math.floor(next() * 3) + (next() < 0.1 ? 0 : 1);
	for (let i = 0; i < changes; i++) {
		const path = pick(Object.keys(pools));
		set(value, path, pick(pools[path] as readonly unknown[]), next() < 0.12);
	}
	if (next() < 0.05) value.extra = "kept out";
	return value;
}

export function objectCases(random: number): ObjectCase[] {
	seed = 3911;
	const out: ObjectCase[] = [];
	for (const schema of OBJECTS) {
		out.push({ schema, input: SHAPES[schema].base() });
		const { base, pools } = SHAPES[schema];
		// Every value of every field once, on an otherwise valid object.
		for (const [path, pool] of Object.entries(pools)) {
			for (const item of pool) {
				const value = base();
				set(value, path, item, false);
				out.push({ schema, input: value });
			}
			const dropped = base();
			set(dropped, path, undefined, true);
			out.push({ schema, input: dropped });
		}
		for (let i = 0; i < random; i++) out.push({ schema, input: variant(schema) });
	}
	return out;
}
