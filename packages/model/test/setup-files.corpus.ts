/**
 * What a setup kept as files says in its `setup.json`, and what a ready-made setup sends to be
 * imported with its assets' files. What zod's setupManifest and setupImportInput made of each
 * (their problems, or the value kept) was recorded on the parent of the commit that added this
 * file (AGT-391) in setup-files.cases.json, in this order.
 */
import { ASSET_KINDS } from "../src/vocabulary";
import { FILE_CONTENTS, FILE_PATHS, LIBRARY_NAMES } from "./library.corpus";
import { RUNTIME_LISTS } from "./setups.corpus";
import { PROJECT_DESCRIPTIONS, PROJECT_NAMES } from "./teams.corpus";

const OTHER: readonly unknown[] = [null, undefined, true, 5, "5", [], {}, Number.NaN];
const text = (n: number, char = "a") => char.repeat(n);
const around = (n: number) => [text(n - 1), text(n), text(n + 1)];
/** An object with `n` keys, k1 to kn, each holding `value`. */
const keyed = (n: number, value: unknown = "x") =>
	Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i + 1}`, value]));

export const ASSET_KIND_VALUES: readonly unknown[] = [
	...ASSET_KINDS,
	"Skill",
	"plugin",
	"",
	...OTHER,
];
export const ASSET_DESCRIPTIONS: readonly unknown[] = [
	"Reviews pull requests",
	"  padded  ",
	"",
	"   ",
	null,
	...around(2000),
	` ${text(2000)} `,
	...OTHER,
];
export const METADATA: readonly unknown[] = [
	{},
	{ model: "sonnet", tools: ["Read", "Grep"], max: 3, strict: true, note: null },
	keyed(50),
	keyed(51),
	keyed(51, 5),
	{ "": "x" },
	{ [text(100)]: "x" },
	{ [text(101)]: "x" },
	{ note: text(2000) },
	{ note: text(2001) },
	{ tools: Array.from({ length: 200 }, () => "t") },
	{ tools: Array.from({ length: 201 }, () => "t") },
	{ tools: [text(500)] },
	{ tools: [text(501)] },
	{ tools: ["Read", 5] },
	{ nested: { a: 1 } },
	{ count: Number.NaN },
	{ count: Number.POSITIVE_INFINITY },
	{ count: 1.5 },
	{ gone: undefined },
	{ [text(101)]: text(2001) },
	{ ...keyed(51), "": 5 },
	...OTHER,
];
export const ASK_URLS: readonly unknown[] = [
	"Your server's address",
	"  padded  ",
	"",
	"   ",
	...around(200),
	` ${text(200)} `,
	...OTHER,
];

const manifestAsset = (extra: Record<string, unknown> = {}) => ({
	kind: "skill",
	name: "review",
	path: "skills/review",
	...extra,
});
const file = (path: unknown, content: unknown = "Hi") => ({ path, content });
const importAsset = (extra: Record<string, unknown> = {}) => ({
	kind: "skill",
	name: "review",
	files: [file("SKILL.md")],
	...extra,
});
/** `n` assets, skill s1 to sn. */
const many = (n: number, asset: (extra: Record<string, unknown>) => Record<string, unknown>) =>
	Array.from({ length: n }, (_, i) => asset({ name: `s${i + 1}` }));

/** Each pool item in an otherwise good asset, each key left out, a key not named, then the whole asset replaced. */
function assetCases(
	asset: (extra: Record<string, unknown>) => Record<string, unknown>,
	pools: Record<string, readonly unknown[]>,
) {
	const out: unknown[] = [asset({})];
	for (const [key, pool] of Object.entries(pools)) {
		for (const item of pool) out.push(asset({ [key]: item }));
	}
	for (const key of Object.keys(asset({}))) {
		const value: Record<string, unknown> = asset({});
		delete value[key];
		out.push(value);
	}
	out.push(asset({ extra: "kept out" }));
	out.push(...OTHER);
	return out;
}

/** Lists of assets, good and bad, shared by both schemas. */
function assetLists(asset: (extra: Record<string, unknown>) => Record<string, unknown>): unknown[] {
	return [
		[],
		many(200, asset),
		many(201, asset),
		[...many(201, asset), asset({ name: "s1" })],
		[asset({}), asset({})],
		[asset({}), asset({ kind: "prompt" })],
		[asset({ name: "review" }), asset({ name: "  review  " })],
		[asset({}), asset({ name: "other" }), asset({}), asset({})],
		// A failed check inside an asset, with an asset named twice.
		[asset({ description: text(2001) }), asset({})],
		[asset({ name: text(201) }), asset({ name: text(201) })],
		// A wrong type inside an asset, with an asset named twice.
		[asset({}), asset({}), asset({ kind: "plugin" })],
		[asset({}), asset({}), null],
		"review",
	];
}

export function manifests(): unknown[] {
	const manifest = (assets: unknown = [manifestAsset()]) => ({
		name: "Standard",
		runtimes: ["claude-code"],
		assets,
	});
	const out: unknown[] = [manifest()];
	for (const name of PROJECT_NAMES) out.push({ ...manifest(), name });
	for (const description of PROJECT_DESCRIPTIONS) out.push({ ...manifest(), description });
	for (const runtimes of RUNTIME_LISTS) out.push({ ...manifest(), runtimes });
	const pools = {
		kind: ASSET_KIND_VALUES,
		name: LIBRARY_NAMES,
		description: ASSET_DESCRIPTIONS,
		path: FILE_PATHS,
		metadata: METADATA,
	};
	for (const asset of assetCases(manifestAsset, pools)) out.push(manifest([asset]));
	for (const askUrl of ASK_URLS)
		out.push(manifest([manifestAsset({ kind: "mcp-server", askUrl })]));
	out.push(manifest([manifestAsset({ askUrl: "Your address" })]));
	out.push(manifest([manifestAsset({ kind: "env-set", askUrl: "" })]));
	out.push(
		manifest([manifestAsset({ askUrl: "Your address" }), manifestAsset({ askUrl: "Again" })]),
	);
	out.push(
		manifest([
			manifestAsset({ kind: "mcp-server", askUrl: "A" }),
			manifestAsset({ kind: "mcp-server" }),
		]),
	);
	// An asset named twice before another that asks for an address it cannot have.
	out.push(
		manifest([manifestAsset(), manifestAsset(), manifestAsset({ name: "other", askUrl: "A" })]),
	);
	for (const assets of assetLists(manifestAsset)) out.push(manifest(assets));
	out.push({ ...manifest(), assets: undefined });
	out.push({ ...manifest(), extra: "kept out" });
	out.push({ name: "", runtimes: [], assets: [] });
	out.push(...OTHER);
	return out;
}

export function imports(): unknown[] {
	const input = (assets: unknown = [importAsset()]) => ({
		name: "Standard",
		description: null,
		runtimes: ["claude-code"],
		assets,
	});
	const out: unknown[] = [input()];
	for (const name of PROJECT_NAMES) out.push({ ...input(), name });
	for (const description of PROJECT_DESCRIPTIONS) out.push({ ...input(), description });
	out.push({ ...input(), description: undefined });
	for (const runtimes of RUNTIME_LISTS) out.push({ ...input(), runtimes });
	const fileLists: unknown[] = [
		[],
		Array.from({ length: 500 }, (_, i) => file(`f${i + 1}.md`)),
		Array.from({ length: 501 }, (_, i) => file(`f${i + 1}.md`)),
		[file("a.md"), file("a.md")],
		[file("../a"), file("../a")],
		[file("a.md"), file("a.md"), null],
		"SKILL.md",
		...FILE_PATHS.map((path) => [file(path)]),
		...FILE_CONTENTS.map((content) => [file("SKILL.md", content)]),
	];
	const pools = {
		kind: ASSET_KIND_VALUES,
		name: LIBRARY_NAMES,
		description: ASSET_DESCRIPTIONS,
		metadata: METADATA,
		files: fileLists,
	};
	for (const asset of assetCases(importAsset, pools)) out.push(input([asset]));
	for (const assets of assetLists(importAsset)) out.push(input(assets));
	out.push({ ...input(), assets: undefined });
	out.push({ ...input(), extra: "kept out" });
	out.push({ name: "", runtimes: [], assets: [] });
	out.push(...OTHER);
	return out;
}

export type SetupFilesCase = { schema: "manifest" | "import"; value: unknown };

export function setupFilesCases(): SetupFilesCase[] {
	return [
		...manifests().map((value) => ({ schema: "manifest" as const, value })),
		...imports().map((value) => ({ schema: "import" as const, value })),
	];
}
