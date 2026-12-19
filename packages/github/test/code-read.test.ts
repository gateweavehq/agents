import { afterEach, describe, expect, it, vi } from "vitest";
import { FILE_READ_MAX_BYTES, fileAt, GitHubError, gitBlobId, resolveRef } from "../src";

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
		return Response.json(table[key]);
	});
	return asked;
}

async function file(path: string, bytes: Uint8Array) {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return {
		type: "file",
		path,
		sha: await gitBlobId(bytes),
		size: bytes.length,
		encoding: "base64",
		content: btoa(binary).replace(/(.{60})/g, "$1\n"),
	};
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

describe("reading a file at a commit", () => {
	it("returns its text, checked against the blob id", async () => {
		const bytes = new TextEncoder().encode("export const x = 1;\n".repeat(20));
		github({ [`/repos/acme/site/contents/src/x.ts?ref=${COMMIT}`]: await file("src/x.ts", bytes) });
		const read = await fileAt("ghs_x", repository, COMMIT, "src/x.ts");
		expect(read).toMatchObject({ status: "text", path: "src/x.ts", size: bytes.length });
		expect(read.status === "text" && read.text).toBe("export const x = 1;\n".repeat(20));
	});

	it("says binary for bytes that are not UTF-8 text, and keeps them back", async () => {
		const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
		github({ [`/repos/acme/site/contents/logo.png?ref=${COMMIT}`]: await file("logo.png", bytes) });
		expect(await fileAt("ghs_x", repository, COMMIT, "logo.png")).toEqual({
			status: "binary",
			path: "logo.png",
			blob: await gitBlobId(bytes),
			size: 7,
		});
	});

	it("refuses bytes that are not the blob GitHub named", async () => {
		const answer = await file("a.txt", new TextEncoder().encode("real\n"));
		github({
			[`/repos/acme/site/contents/a.txt?ref=${COMMIT}`]: { ...answer, content: btoa("fake\n") },
		});
		await expect(fileAt("ghs_x", repository, COMMIT, "a.txt")).rejects.toBeInstanceOf(GitHubError);
	});

	it("tells a folder, a symlink, a submodule, a large file and a missing one apart", async () => {
		github({
			[`/repos/acme/site/contents/src?ref=${COMMIT}`]: [],
			[`/repos/acme/site/contents/link?ref=${COMMIT}`]: {
				type: "symlink",
				path: "link",
				sha: TREE,
				size: 4,
			},
			[`/repos/acme/site/contents/vendor/lib?ref=${COMMIT}`]: {
				type: "submodule",
				path: "vendor/lib",
				sha: TREE,
				size: 0,
			},
			[`/repos/acme/site/contents/big.bin?ref=${COMMIT}`]: {
				type: "file",
				path: "big.bin",
				sha: TREE,
				size: FILE_READ_MAX_BYTES + 1,
				encoding: "none",
				content: "",
			},
		});
		expect(await fileAt("ghs_x", repository, COMMIT, "src")).toEqual({ status: "not_a_file" });
		expect(await fileAt("ghs_x", repository, COMMIT, "link")).toEqual({ status: "not_a_file" });
		expect(await fileAt("ghs_x", repository, COMMIT, "vendor/lib")).toEqual({
			status: "not_a_file",
		});
		expect(await fileAt("ghs_x", repository, COMMIT, "big.bin")).toEqual({
			status: "too_large",
			path: "big.bin",
			size: FILE_READ_MAX_BYTES + 1,
		});
		expect(await fileAt("ghs_x", repository, COMMIT, "gone.txt")).toEqual({ status: "missing" });
	});

	it("takes only a commit id", async () => {
		github({});
		await expect(fileAt("ghs_x", repository, "main", "a.txt")).rejects.toThrow();
	});
});
