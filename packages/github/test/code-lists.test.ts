import { afterEach, describe, expect, it, vi } from "vitest";
import { folderAt, listPulls, PATH_WALK_MAX_DEPTH } from "../src";

afterEach(() => {
	vi.unstubAllGlobals();
});

const repository = { owner: "acme", name: "site" };
const COMMIT = "c".repeat(40);
const ROOT = "e".repeat(40);
const SRC = "f".repeat(40);
const BLOB = "b".repeat(40);

function github(table: Record<string, unknown>, headers: Record<string, string> = {}) {
	const asked: string[] = [];
	vi.stubGlobal("fetch", async (input: string) => {
		const url = new URL(input);
		const key = url.pathname + url.search;
		asked.push(key);
		if (!(key in table)) return Response.json({ message: "Not Found" }, { status: 404 });
		return Response.json(table[key], { headers });
	});
	return asked;
}

const entry = (path: string, mode: string, type: string, sha = BLOB, size?: number) => ({
	path,
	mode,
	type,
	sha,
	...(size === undefined ? {} : { size }),
});

const trees = (truncated = false) => ({
	[`/repos/acme/site/git/commits/${COMMIT}`]: { tree: { sha: ROOT } },
	[`/repos/acme/site/git/trees/${ROOT}`]: {
		truncated,
		tree: [
			entry("src", "040000", "tree", SRC),
			entry("run", "100755", "blob", BLOB, 4),
			entry("link", "120000", "blob", BLOB, 9),
			entry("vendor", "160000", "commit"),
		],
	},
	[`/repos/acme/site/git/trees/${SRC}`]: {
		truncated: false,
		tree: [entry("a.ts", "100644", "blob", BLOB, 2)],
	},
});

describe("listing one folder", () => {
	it("names what each entry is, and passes on GitHub's truncated", async () => {
		github(trees(true));
		expect(await folderAt("ghs_x", repository, COMMIT)).toEqual({
			status: "listed",
			truncated: true,
			entries: [
				{ name: "src", type: "folder" },
				{ name: "run", type: "file", size: 4 },
				{ name: "link", type: "symlink", size: 9 },
				{ name: "vendor", type: "submodule" },
			],
		});
	});

	it("reads a folder by its path, and never through a symlink, a submodule or a file", async () => {
		github(trees());
		expect(await folderAt("ghs_x", repository, COMMIT, "src")).toMatchObject({
			entries: [{ name: "a.ts", type: "file", size: 2 }],
		});
		for (const path of ["link", "vendor", "run"]) {
			expect(await folderAt("ghs_x", repository, COMMIT, path)).toEqual({ status: "not_a_folder" });
		}
		for (const path of ["none", "vendor/inside", "link/inside"]) {
			expect(await folderAt("ghs_x", repository, COMMIT, path)).toEqual({ status: "missing" });
		}
		const deep = Array.from({ length: PATH_WALK_MAX_DEPTH + 1 }, () => "a").join("/");
		expect(await folderAt("ghs_x", repository, COMMIT, deep)).toMatchObject({
			status: "path_too_deep",
		});
	});
});

const pull = (number: number) => ({
	number,
	title: `Change ${number}`,
	user: null,
	head: { sha: COMMIT },
	base: { sha: ROOT },
	updated_at: "2024-01-01T00:00:00Z",
});
const listPath = (page: number) => `/repos/acme/site/pulls?state=open&per_page=30&page=${page}`;
const next = (page: number) => ({
	link: `<https://api.github.com/repositories/1/pulls?page=${page}>; rel="next"`,
});

describe("listing pull requests", () => {
	it("gives a page and whether another follows, never requesting the Link's URL", async () => {
		const asked = github({ [listPath(1)]: [pull(2), pull(1)] }, next(2));
		const page = await listPulls("ghs_x", repository, "open", 1);
		expect(page.more).toBe(true);
		expect(page.pulls[0]).toEqual({
			number: 2,
			title: "Change 2",
			author: null,
			draft: false,
			head: COMMIT,
			base: ROOT,
			updatedAt: "2024-01-01T00:00:00Z",
		});
		expect(asked).toEqual([listPath(1)]);
	});

	it.each([
		["a Link that repeats this page", [pull(3)], next(2), 2, []],
		["a Link that goes back", [pull(3)], next(1), 2, []],
		["a Link that skips a page", [pull(3)], next(4), 2, []],
		["an empty page that leads onwards", [], next(3), 2, []],
		["a number twice on a page", [pull(3), pull(3)], {}, 2, []],
		["a number an earlier page gave", [pull(3)], {}, 2, [3]],
	])("refuses %s", async (_name, list, headers, page, seen) => {
		github({ [listPath(page)]: list }, headers as Record<string, string>);
		await expect(listPulls("ghs_x", repository, "open", page, seen)).rejects.toThrow(/GitHub/);
	});
});
