import { afterEach, describe, expect, it, vi } from "vitest";
import {
	FILE_READ_MAX_BYTES,
	fileAt,
	GitHubError,
	gitBlobId,
	PATH_WALK_MAX_DEPTH,
	readPathProblem,
	repositoryPathProblem,
	resolveRef,
} from "../src";

afterEach(() => {
	vi.unstubAllGlobals();
});

const repository = { owner: "acme", name: "site" };
const COMMIT = "c".repeat(40);
const TAG_OBJECT = "d".repeat(40);
const TREE = "e".repeat(40);

/** Answers each path from the table, and 404 for anything else; records what was asked. */
function github(table: Record<string, unknown>) {
	const asked: string[] = [];
	vi.stubGlobal("fetch", async (input: string) => {
		const url = new URL(input);
		const key = url.pathname + url.search;
		asked.push(key);
		if (!(key in table)) return Response.json({ message: "Not Found" }, { status: 404 });
		const value = table[key];
		// A blob is asked for raw: its bytes, as they are.
		if (value instanceof Uint8Array) {
			return new Response(new Uint8Array(value), {
				headers: { "content-length": String(value.length) },
			});
		}
		return Response.json(value);
	});
	return asked;
}

describe("resolving a branch or tag", () => {
	it("reads a branch through its exact ref, slashes kept", async () => {
		const asked = github({
			"/repos/acme/site/git/ref/heads/feat/x": {
				ref: "refs/heads/feat/x",
				object: { type: "commit", sha: COMMIT },
			},
		});
		expect(await resolveRef("ghs_x", repository, "feat/x")).toBe(COMMIT);
		expect(asked).toEqual(["/repos/acme/site/git/ref/heads/feat/x"]);
	});

	it("follows an annotated tag to its commit", async () => {
		github({
			"/repos/acme/site/git/ref/tags/v1": {
				ref: "refs/tags/v1",
				object: { type: "tag", sha: TAG_OBJECT },
			},
			[`/repos/acme/site/git/tags/${TAG_OBJECT}`]: { object: { type: "commit", sha: COMMIT } },
		});
		expect(await resolveRef("ghs_x", repository, "v1")).toBe(COMMIT);
	});

	it("is null for a name the repository does not have, a tag of a tree, or another ref", async () => {
		github({
			"/repos/acme/site/git/ref/tags/tree": {
				ref: "refs/tags/tree",
				object: { type: "tree", sha: TREE },
			},
			"/repos/acme/site/git/ref/heads/main": {
				ref: "refs/heads/main-old",
				object: { type: "commit", sha: COMMIT },
			},
		});
		expect(await resolveRef("ghs_x", repository, "nothing")).toBeNull();
		expect(await resolveRef("ghs_x", repository, "tree")).toBeNull();
		expect(await resolveRef("ghs_x", repository, "main")).toBeNull();
	});

	it("never hands a commit id to GitHub as a ref", async () => {
		const asked = github({});
		expect(await resolveRef("ghs_x", repository, COMMIT)).toBeNull();
		expect(asked).toEqual([
			`/repos/acme/site/git/ref/heads/${COMMIT}`,
			`/repos/acme/site/git/ref/tags/${COMMIT}`,
		]);
	});
});

const ROOT = "1".repeat(40);
const SRC = "2".repeat(40);
const VENDOR = "3".repeat(40);
const PINNED = "4".repeat(40);
const enc = (text: string) => new TextEncoder().encode(text);

/**
 * A commit whose root holds `src/x.ts`, an executable `run.sh`, `logo.png`, a symlink `link` to
 * `src/x.ts`, a submodule `vendor/lib` and `big.bin` over the limit, as GitHub's trees list them.
 */
async function commitWith(blobs: Record<string, Uint8Array>, extra: Record<string, unknown> = {}) {
	const id = async (name: string) => gitBlobId(blobs[name] ?? new Uint8Array());
	const entry = async (path: string, mode = "100644") => ({
		path,
		mode,
		type: "blob",
		sha: await id(path),
		size: blobs[path]?.length ?? 0,
	});
	const root = [
		{ path: "src", mode: "040000", type: "tree", sha: SRC },
		{ path: "vendor", mode: "040000", type: "tree", sha: VENDOR },
		await entry("run.sh", "100755"),
		await entry("logo.png"),
		await entry("a.txt"),
		await entry(".gitmodules"),
		await entry("link", "120000"),
		{ path: "big.bin", mode: "100644", type: "blob", sha: TREE, size: FILE_READ_MAX_BYTES + 1 },
	];
	const src = [await entry("x.ts")];
	const vendor = [{ path: "lib", mode: "160000", type: "commit", sha: PINNED }];
	const table: Record<string, unknown> = {
		[`/repos/acme/site/git/commits/${COMMIT}`]: { tree: { sha: ROOT } },
		// The whole tree in one answer, as GitHub lists it with `recursive`.
		[`/repos/acme/site/git/trees/${ROOT}?recursive=1`]: {
			truncated: false,
			tree: [
				...root,
				...src.map((each) => ({ ...each, path: `src/${each.path}` })),
				...vendor.map((each) => ({ ...each, path: `vendor/${each.path}` })),
			],
		},
		[`/repos/acme/site/git/trees/${ROOT}`]: { truncated: false, tree: root },
		[`/repos/acme/site/git/trees/${SRC}`]: { truncated: false, tree: src },
		[`/repos/acme/site/git/trees/${VENDOR}`]: { truncated: false, tree: vendor },
	};
	for (const bytes of Object.values(blobs)) {
		table[`/repos/acme/site/git/blobs/${await gitBlobId(bytes)}`] = bytes;
	}
	return github({ ...table, ...extra });
}

describe("reading a file at a commit", () => {
	it("returns its text through the commit's trees, checked against the blob id", async () => {
		const text = "export const x = 1;\n".repeat(20);
		const asked = await commitWith({ "x.ts": enc(text) });
		const read = await fileAt("ghs_x", repository, COMMIT, "src/x.ts");
		expect(read).toMatchObject({ status: "text", path: "src/x.ts", size: enc(text).length });
		expect(read.status === "text" && read.text).toBe(text);
		// Never the contents API, which answers a symlink with its target's bytes.
		expect(asked.some((each) => each.includes("/contents/"))).toBe(false);
		// One listing of the whole tree, not a request per folder: a Worker has few to spend.
		expect(asked).toEqual([
			`/repos/acme/site/git/commits/${COMMIT}`,
			`/repos/acme/site/git/trees/${ROOT}?recursive=1`,
			`/repos/acme/site/git/blobs/${await gitBlobId(enc(text))}`,
		]);
	});

	it("reads a regular .gitmodules, which only a write refuses", async () => {
		await commitWith({ ".gitmodules": enc('[submodule "lib"]\n') });
		expect(await fileAt("ghs_x", repository, COMMIT, ".gitmodules")).toMatchObject({
			status: "text",
		});
	});

	it("walks a folder at a time when GitHub cuts the whole listing, with the same checks", async () => {
		const text = enc("export const x = 1;\n");
		const asked = await commitWith(
			{ "x.ts": text },
			{ [`/repos/acme/site/git/trees/${ROOT}?recursive=1`]: { truncated: true, tree: [] } },
		);
		expect(await fileAt("ghs_x", repository, COMMIT, "src/x.ts")).toMatchObject({
			status: "text",
		});
		expect(asked).toContain(`/repos/acme/site/git/trees/${SRC}`);
		expect(await fileAt("ghs_x", repository, COMMIT, "vendor/lib")).toEqual({
			status: "not_a_file",
		});
		expect(await fileAt("ghs_x", repository, COMMIT, "gone.txt")).toEqual({ status: "missing" });
		expect(await fileAt("ghs_x", repository, COMMIT, "a.txt/x")).toEqual({ status: "missing" });
	});

	it("uses an entry a cut listing did send, without walking", async () => {
		const text = enc("export const x = 1;\n");
		const asked = await commitWith(
			{ "x.ts": text },
			{
				[`/repos/acme/site/git/trees/${ROOT}?recursive=1`]: {
					truncated: true,
					tree: [
						{
							path: "src/x.ts",
							mode: "100644",
							type: "blob",
							sha: await gitBlobId(text),
							size: 20,
						},
					],
				},
			},
		);
		expect(await fileAt("ghs_x", repository, COMMIT, "src/x.ts")).toMatchObject({
			status: "text",
		});
		expect(asked).not.toContain(`/repos/acme/site/git/trees/${ROOT}`);
	});

	it("refuses a path deeper than the walk goes, in a tree too large to list whole", async () => {
		const asked = await commitWith(
			{},
			{ [`/repos/acme/site/git/trees/${ROOT}?recursive=1`]: { truncated: true, tree: [] } },
		);
		expect(PATH_WALK_MAX_DEPTH).toBe(24);
		// 25 parts: 24 folders and the file.
		const deep = `${"d/".repeat(24)}f.ts`;
		expect(await fileAt("ghs_x", repository, COMMIT, deep)).toEqual({
			status: "path_too_deep",
			limit: PATH_WALK_MAX_DEPTH,
		});
		// Refused before a single folder is asked for.
		expect(asked).not.toContain(`/repos/acme/site/git/trees/${ROOT}`);
		// One that fits the walk is walked, and missing is still missing.
		const fits = `${"d/".repeat(23)}f.ts`;
		expect(await fileAt("ghs_x", repository, COMMIT, fits)).toEqual({ status: "missing" });
	});

	it("reads an executable file as a file", async () => {
		await commitWith({ "run.sh": enc("#!/bin/sh\necho hi\n") });
		expect(await fileAt("ghs_x", repository, COMMIT, "run.sh")).toMatchObject({ status: "text" });
	});

	it("says binary for bytes that are not UTF-8 text, and keeps them back", async () => {
		const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
		await commitWith({ "logo.png": bytes });
		expect(await fileAt("ghs_x", repository, COMMIT, "logo.png")).toEqual({
			status: "binary",
			path: "logo.png",
			blob: await gitBlobId(bytes),
			size: 7,
		});
	});

	it("refuses bytes that are not the blob the tree named", async () => {
		const real = enc("real\n");
		await commitWith(
			{ "a.txt": real },
			{ [`/repos/acme/site/git/blobs/${await gitBlobId(real)}`]: enc("fake\n") },
		);
		await expect(fileAt("ghs_x", repository, COMMIT, "a.txt")).rejects.toBeInstanceOf(GitHubError);
	});

	it("never reads a symlink, even one to a real file, nor a submodule, a folder or a large file", async () => {
		const target = enc("export const x = 1;\n");
		const asked = await commitWith({ "x.ts": target, link: enc("src/x.ts") });
		expect(await fileAt("ghs_x", repository, COMMIT, "link")).toEqual({ status: "not_a_file" });
		expect(asked.some((each) => each.includes("/git/blobs/"))).toBe(false);
		expect(await fileAt("ghs_x", repository, COMMIT, "vendor/lib")).toEqual({
			status: "not_a_file",
		});
		expect(await fileAt("ghs_x", repository, COMMIT, "src")).toEqual({ status: "not_a_file" });
		expect(await fileAt("ghs_x", repository, COMMIT, "big.bin")).toEqual({
			status: "too_large",
			path: "big.bin",
			size: FILE_READ_MAX_BYTES + 1,
		});
		expect(await fileAt("ghs_x", repository, COMMIT, "gone.txt")).toEqual({ status: "missing" });
		// A file in place of a folder on the way is no path at all.
		expect(await fileAt("ghs_x", repository, COMMIT, "a.txt/x")).toEqual({ status: "missing" });
	});

	it("does not call an entry missing from a listing GitHub cut", async () => {
		await commitWith(
			{},
			{
				[`/repos/acme/site/git/trees/${ROOT}?recursive=1`]: { truncated: true, tree: [] },
				[`/repos/acme/site/git/trees/${ROOT}`]: { truncated: true, tree: [] },
			},
		);
		await expect(fileAt("ghs_x", repository, COMMIT, "gone.txt")).rejects.toBeInstanceOf(
			GitHubError,
		);
	});

	it("takes only a commit id", async () => {
		github({});
		await expect(fileAt("ghs_x", repository, "main", "a.txt")).rejects.toThrow();
	});
});

describe("a path to read", () => {
	it("takes what Git holds that only a write refuses, inside the same bounds", () => {
		for (const path of [".gitmodules", "docs/.GITMODULES", "con.txt", "a:b", "trailing."]) {
			expect(readPathProblem(path), path).toBeNull();
		}
		expect(repositoryPathProblem(".gitmodules")).not.toBeNull();
		for (const path of ["", "/etc/passwd", "a//b", "a/../b", "./a", "a\\b", "a\u0000b"]) {
			expect(readPathProblem(path), path).not.toBeNull();
		}
		expect(readPathProblem("x".repeat(256))).not.toBeNull();
		expect(readPathProblem("a/".repeat(2049))).not.toBeNull();
	});
});
