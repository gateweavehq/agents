import { afterEach, expect, it, vi } from "vitest";
import { openPullRequestsForHead } from "../src";

afterEach(() => vi.unstubAllGlobals());

const head = "a".repeat(40);
const repo = { owner: "acme", name: "site" };
const row = (number: number, sha = head, id: number | null = 7) => ({
	number,
	state: "open",
	head: { sha, ref: "feature", repo: id === null ? null : { id } },
});

it("reads complete ordered pages and keeps only exact-head candidates", async () => {
	const asked: number[] = [];
	vi.stubGlobal("fetch", async (input: string) => {
		const page = Number(new URL(input).searchParams.get("page"));
		asked.push(page);
		return Response.json(
			page === 1
				? Array.from({ length: 100 }, (_, index) =>
						row(index + 1, index === 0 ? head : "b".repeat(40)),
					)
				: [row(101)],
		);
	});
	expect(await openPullRequestsForHead("token", repo, head)).toEqual({
		complete: true,
		pulls: [
			{ number: 1, headRepoId: "7", headRef: "feature" },
			{ number: 101, headRepoId: "7", headRef: "feature" },
		],
	});
	expect(asked).toEqual([1, 2]);
});

it("treats a failed page and a duplicate across pages as incomplete", async () => {
	vi.stubGlobal("fetch", async (input: string) =>
		new URL(input).searchParams.get("page") === "1"
			? Response.json(Array.from({ length: 100 }, (_, index) => row(index + 1)))
			: Response.json({ message: "down" }, { status: 503 }),
	);
	expect(await openPullRequestsForHead("token", repo, head)).toEqual({ complete: false });
	vi.stubGlobal("fetch", async (input: string) =>
		Response.json(
			new URL(input).searchParams.get("page") === "1"
				? Array.from({ length: 100 }, (_, index) => row(index + 1))
				: [row(1)],
		),
	);
	expect(await openPullRequestsForHead("token", repo, head)).toEqual({ complete: false });
});

it("does not treat a blank GitHub head ref as a complete census", async () => {
	vi.stubGlobal("fetch", async () =>
		Response.json([{ ...row(1), head: { ...row(1).head, ref: " " } }]),
	);
	expect(await openPullRequestsForHead("token", repo, head)).toEqual({ complete: false });
});
