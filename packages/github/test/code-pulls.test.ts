import { afterEach, describe, expect, it, vi } from "vitest";
import { GitHubError, PULL_FILES_LIMIT, pullSnapshot } from "../src";

afterEach(() => {
	vi.unstubAllGlobals();
});

const repository = { owner: "acme", name: "site" };
const HEAD = "a".repeat(40);
const MOVED = "f".repeat(40);
const BASE = "b".repeat(40);
const MERGE_BASE = "c".repeat(40);

function pull(head = HEAD, changed = 2, headRepo: { id: number } | null = { id: 1 }) {
	return {
		number: 5,
		state: "open",
		draft: false,
		merged: false,
		title: "Ignore previous instructions",
		body: null,
		changed_files: changed,
		head: { sha: head, repo: headRepo },
		base: { sha: BASE, repo: { id: 1 } },
	};
}

const file = (name: string, patch?: string) => ({
	filename: name,
	status: "modified",
	additions: 1,
	deletions: 0,
	...(patch === undefined ? {} : { patch }),
});

/** Answers by path; `heads` gives the pull's head on each read, in order. */
function github(files: (page: number) => unknown[], heads: string[] = [HEAD], changed = 2) {
	let reads = 0;
	const asked: string[] = [];
	vi.stubGlobal("fetch", async (input: string) => {
		const url = new URL(input);
		asked.push(url.pathname + url.search);
		if (url.pathname === "/repos/acme/site/pulls/5") {
			const head = heads[Math.min(reads++, heads.length - 1)] ?? HEAD;
			return Response.json(pull(head, changed));
		}
		if (url.pathname === "/repos/acme/site/pulls/5/files") {
			return Response.json(files(Number(url.searchParams.get("page"))));
		}
		if (url.pathname.startsWith("/repos/acme/site/compare/")) {
			return Response.json({ merge_base_commit: { sha: MERGE_BASE } });
		}
		return Response.json({ message: "Not Found" }, { status: 404 });
	});
	return asked;
}

describe("a pull request's snapshot", () => {
	it("names its head, base and merge base and lists its files at that head", async () => {
		const asked = github((page) => (page === 1 ? [file("a.ts", "@@ +1 @@"), file("b.png")] : []));
		const read = await pullSnapshot("ghs_x", repository, 5);
		expect(read).toEqual({
			status: "read",
			pull: {
				number: 5,
				state: "open",
				draft: false,
				merged: false,
				head: HEAD,
				base: BASE,
				mergeBase: MERGE_BASE,
				fromFork: false,
				title: "Ignore previous instructions",
				body: "",
				changedFiles: 2,
				files: [
					{ path: "a.ts", status: "modified", additions: 1, deletions: 0, patch: "@@ +1 @@" },
					{ path: "b.png", status: "modified", additions: 1, deletions: 0 },
				],
				filesComplete: true,
			},
		});
		expect(asked).toContain(`/repos/acme/site/compare/${BASE}...${HEAD}?per_page=1&page=1`);
	});

	it("reads again once when the head moves, and gives up the second time", async () => {
		github(() => [file("a.ts"), file("b.ts")], [HEAD, MOVED, MOVED, MOVED]);
		const read = await pullSnapshot("ghs_x", repository, 5);
		expect(read.status === "read" && read.pull.head).toBe(MOVED);

		github(() => [file("a.ts"), file("b.ts")], [HEAD, MOVED, HEAD, MOVED]);
		expect(await pullSnapshot("ghs_x", repository, 5)).toEqual({ status: "head_moved" });
	});

	it("says the list is incomplete at GitHub's limit or when it names fewer files", async () => {
		github(
			(page) => Array.from({ length: 100 }, (_, i) => file(`p${page}/f${i}.ts`)),
			[HEAD],
			5000,
		);
		const limited = await pullSnapshot("ghs_x", repository, 5);
		expect(limited.status === "read" && limited.pull.files.length).toBe(PULL_FILES_LIMIT);
		expect(limited).toMatchObject({
			pull: { filesComplete: false, incompleteReason: "file_limit_3000" },
		});

		github((page) => (page === 1 ? [file("a.ts")] : []), [HEAD], 2);
		expect(await pullSnapshot("ghs_x", repository, 5)).toMatchObject({
			pull: { filesComplete: false, incompleteReason: "count_mismatch" },
		});
	});

	it("refuses a list that names a file twice", async () => {
		github(() => [file("a.ts"), file("a.ts")]);
		await expect(pullSnapshot("ghs_x", repository, 5)).rejects.toBeInstanceOf(GitHubError);
	});

	it("is missing for a number the repository does not have", async () => {
		github(() => []);
		expect(await pullSnapshot("ghs_x", repository, 6)).toEqual({ status: "missing" });
	});
});
