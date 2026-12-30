/**
 * What a scan of a repository sends the registry: its files, the assets and agents the adapters
 * found, and what they could not read. scans.cases.json records the results in this order.
 * For Junie we ran the original Zod 4.6.7 schemas from 2871860 with the expanded runtime
 * list, after reproducing all 678 answers with the original list (AGT-391).
 */
import { ASSET_KINDS, REPOSITORY_RUNTIMES } from "../src/vocabulary";
import { FILE_PATHS } from "./library.corpus";
import { METADATA } from "./setup-files.corpus";
import { sha256 } from "./sha256";

const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const text = (n: number, char = "a") => char.repeat(n);
const around = (n: number) => [text(n - 1), text(n), text(n + 1)];
/** Texts of 0, 1 and around `most` characters, a padded one, and values of another type. */
const sized = (most: number) => ["", "x", "  x  ", ...around(most), ...OTHER];
const SHA = "a".repeat(40);

export const OBJECT_IDS: readonly unknown[] = [
	SHA,
	"0123456789abcdef0123456789abcdef01234567",
	"A".repeat(40),
	"a".repeat(39),
	"a".repeat(41),
	`${"a".repeat(39)}g`,
	` ${"a".repeat(40)}`,
	"",
	...OTHER,
];
export const SIZES: readonly unknown[] = [
	0,
	1,
	2 ** 40,
	-1,
	1.5,
	2 ** 53,
	Number.POSITIVE_INFINITY,
	"1",
	...OTHER,
];
const CONTENTS: readonly unknown[] = ["# Agent", "", ...around(1_000_000), ...OTHER];

/**
 * The value with every list of more than three items written as its length, its first item and the
 * SHA-256 of its JSON, and every long text as its length, its start and its SHA-256, so the
 * recorded answers stay small and every part of a long value still counts.
 */
export function brief(value: unknown): unknown {
	if (typeof value === "string" && value.length > 4096) {
		return { textOf: value.length, start: value.slice(0, 8), sha256: sha256(value) };
	}
	if (Array.isArray(value)) {
		return value.length > 3
			? { length: value.length, first: brief(value[0]), sha256: sha256(JSON.stringify(value)) }
			: value.map(brief);
	}
	if (typeof value === "object" && value !== null) {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, brief(item)]));
	}
	return value;
}

/** Each pool item in an otherwise good value, each key left out, a key not named, then the whole value replaced. */
function cases(
	good: () => Record<string, unknown>,
	pools: Record<string, readonly unknown[]>,
): unknown[] {
	const out: unknown[] = [good()];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push({ ...good(), [key]: item });
	}
	for (const key of Object.keys(good())) {
		const value: Record<string, unknown> = good();
		delete value[key];
		out.push(value);
	}
	out.push({ ...good(), extra: "kept out" });
	out.push(...OTHER);
	return out;
}

const file = (extra: Record<string, unknown> = {}) => ({
	path: "SKILL.md",
	content: "# Skill",
	...extra,
});
export function files(): unknown[] {
	const out = cases(file, { path: FILE_PATHS, content: CONTENTS, blob: OBJECT_IDS, size: SIZES });
	// Without content: a blob and a size are needed, each checked.
	out.push({ path: "a.bin", blob: SHA, size: 10 });
	out.push({ path: "a.bin", blob: SHA });
	out.push({ path: "a.bin", size: 10 });
	out.push({ path: "a.bin" });
	out.push({ path: "a.bin", blob: "nope", size: 10 });
	out.push({ path: "a.bin", blob: "nope" });
	out.push({ path: "a.bin", size: -1 });
	out.push({ path: "a.bin", size: 1.5 });
	out.push({ path: "a.bin", size: "1" });
	out.push({ path: "../a.bin", blob: SHA });
	out.push({ path: 5, blob: SHA });
	out.push({ path: "a.bin", content: undefined, blob: SHA, size: 1 });
	return out;
}

const treeFile = (extra: Record<string, unknown> = {}) => ({
	path: "SKILL.md",
	blob: SHA,
	size: 7,
	symlink: false,
	...extra,
});
export function treeFiles(): unknown[] {
	return cases(treeFile, {
		path: FILE_PATHS,
		blob: OBJECT_IDS,
		size: SIZES,
		symlink: [true, "false", 0, ...OTHER],
		content: CONTENTS,
	});
}

const asset = (extra: Record<string, unknown> = {}) => ({
	kind: "skill",
	key: "skills/review",
	name: "review",
	description: null,
	path: "skills/review",
	files: [file()],
	metadata: {},
	...extra,
});
const many = <T>(n: number, item: (i: number) => T) => Array.from({ length: n }, (_, i) => item(i));
export function assets(): unknown[] {
	return cases(asset, {
		kind: [...ASSET_KINDS, "Skill", "", ...OTHER],
		key: sized(1200),
		name: sized(200),
		description: ["Reviews", "", ...around(2000), ...OTHER],
		path: FILE_PATHS,
		files: [
			[],
			many(500, (i) => file({ path: `f${i}.md` })),
			many(501, (i) => file({ path: `f${i}.md` })),
			[file(), file()],
			[file({ blob: SHA })],
			[file({ content: undefined })],
			[file(), null],
			"SKILL.md",
		],
		metadata: METADATA,
	});
}

const agent = (extra: Record<string, unknown> = {}) => ({
	runtime: "claude-code",
	key: "main",
	name: "Claude Code",
	description: null,
	model: null,
	path: null,
	metadata: {},
	assets: [],
	...extra,
});
export function agents(): unknown[] {
	return cases(agent, {
		runtime: [...REPOSITORY_RUNTIMES, "Claude-Code", "", ...OTHER],
		key: sized(1200),
		name: sized(200),
		description: ["Writes code", "", ...around(2000), ...OTHER],
		model: ["sonnet", "", ...around(200), ...OTHER],
		path: [".claude/agents/review.md", ...FILE_PATHS],
		metadata: METADATA,
		assets: [
			["skills/review"],
			[""],
			many(5000, (i) => `k${i}`),
			many(5001, (i) => `k${i}`),
			["a", 5],
			[null],
			"skills/review",
		],
	});
}

const problem = (extra: Record<string, unknown> = {}) => ({
	path: "settings.json",
	message: "Not valid JSON",
	...extra,
});
export function problems(): unknown[] {
	return cases(problem, { path: FILE_PATHS, message: sized(500) });
}

const scan = (extra: Record<string, unknown> = {}) => ({
	commit: SHA,
	scannedAt: 1,
	agents: [agent({ assets: ["skills/review"] })],
	assets: [asset()],
	problems: [],
	files: [treeFile()],
	...extra,
});
export function scans(): unknown[] {
	const out = cases(scan, {
		commit: OBJECT_IDS,
		scannedAt: [
			0,
			Date.UTC(2026, 11, 26),
			-1,
			1.5,
			2 ** 53,
			Number.POSITIVE_INFINITY,
			"1",
			...OTHER,
		],
		agents: [
			[],
			many(500, (i) => agent({ key: `a${i}` })),
			many(501, (i) => agent({ key: `a${i}` })),
			[agent(), agent()],
			[agent(), agent({ runtime: "codex" })],
			[agent({ assets: ["nowhere"] })],
			[agent({ assets: ["skills/review", "nowhere", "skills/review", "else"] })],
			[agent(), agent({ assets: ["nowhere"] }), agent()],
			[agent(), null],
		],
		assets: [
			[],
			many(5000, (i) => asset({ key: `k${i}` })),
			many(5001, (i) => asset({ key: `k${i}` })),
			[asset(), asset()],
			[asset({ files: [file(), file(), file({ path: "b.md" }), file({ path: "b.md" })] })],
			[asset(), asset({ files: [file(), file()] })],
			[asset(), null],
		],
		problems: [
			many(100, (i) => problem({ message: `p${i}` })),
			many(101, (i) => problem({ message: `p${i}` })),
			[problem(), problem()],
			[problem({ path: null })],
			[problem({ message: "" })],
		],
		files: [
			[],
			many(10_000, (i) => treeFile({ path: `f${i}` })),
			many(10_001, (i) => treeFile({ path: `f${i}` })),
			[treeFile(), treeFile()],
			[treeFile(), treeFile({ symlink: true }), treeFile()],
			[treeFile(), null],
		],
	});
	// Every check of the whole scan at once, in zod's order.
	out.push(
		scan({
			files: [treeFile(), treeFile()],
			assets: [asset({ files: [file(), file()] }), asset({ files: [file(), file()] })],
			agents: [agent({ assets: ["nowhere"] }), agent({ assets: ["skills/review", "else"] })],
		}),
	);
	// A failed check elsewhere, so zod still checked the whole scan.
	out.push(scan({ commit: "nope", files: [treeFile(), treeFile()] }));
	out.push(scan({ assets: [asset({ name: "" }), asset({ name: "" })] }));
	out.push(scan({ agents: [agent({ key: "", assets: ["nowhere"] })] }));
	out.push(scan({ files: [treeFile({ size: -1 }), treeFile({ size: -1 })] }));
	// A wrong type elsewhere, so zod did not.
	out.push(scan({ scannedAt: "1", files: [treeFile(), treeFile()] }));
	out.push(
		scan({
			assets: [asset({ kind: "plugin!" }), asset()],
			agents: [agent({ assets: ["nowhere"] })],
		}),
	);
	out.push(scan({ files: [treeFile(), treeFile(), treeFile({ symlink: "no" })] }));
	out.push(
		scan({
			assets: [asset({ files: [file({ path: "a.bin" })] })],
			agents: [agent({ assets: ["nowhere"] })],
		}),
	);
	return out;
}

export type ScansCase = {
	schema:
		| "path"
		| "objectId"
		| "metadata"
		| "file"
		| "treeFile"
		| "asset"
		| "agent"
		| "problem"
		| "scan";
	value: unknown;
};

export function scansCases(): ScansCase[] {
	const of = (schema: ScansCase["schema"], values: readonly unknown[]) =>
		values.map((value) => ({ schema, value }));
	return [
		...of("path", FILE_PATHS),
		...of("objectId", OBJECT_IDS),
		...of("metadata", METADATA),
		...of("file", files()),
		...of("treeFile", treeFiles()),
		...of("asset", assets()),
		...of("agent", agents()),
		...of("problem", problems()),
		...of("scan", scans()),
	];
}
