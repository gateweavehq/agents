import { afterEach, describe, expect, it, vi } from "vitest";
import { checkReviewAdmission, type ReviewAdmissionExpected } from "../src";

afterEach(() => vi.unstubAllGlobals());

const expected: ReviewAdmissionExpected = {
	owner: "some-org",
	repo: "some.repo",
	repositoryId: "42",
	pullNumber: 12,
	commitSha: "a".repeat(40),
	branchRef: "fix/topic",
	reviewId: "90",
	reviewerId: "7",
	submittedAt: Date.parse("2025-01-02T03:04:05Z"),
};
const pull = {
	number: 12,
	state: "open",
	draft: false,
	head: { sha: expected.commitSha, ref: expected.branchRef, repo: { id: 42 } },
	base: { repo: { id: 42 } },
};
const review = {
	id: 90,
	state: "CHANGES_REQUESTED",
	commit_id: expected.commitSha,
	submitted_at: "2025-01-02T03:04:05Z",
	user: { id: 7, type: "User", login: "reviewer" },
};
const permission = { permission: "write", user: { id: 7 } };

function fake(answers: {
	pull?: unknown;
	pages?: unknown[][];
	permission?: unknown;
	link?: string;
}) {
	const asked: string[] = [];
	vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
		const url = new URL(input);
		asked.push(`${url.pathname}${url.search}`);
		expect(init.redirect).toBe("manual");
		expect(init.method).toBeUndefined();
		expect(new Headers(init.headers).get("authorization")).toBe("Bearer synthetic-token");
		if (url.pathname.endsWith("/permission"))
			return Response.json(answers.permission ?? permission);
		if (url.pathname.endsWith("/reviews")) {
			const page = Number(url.searchParams.get("page"));
			return Response.json(answers.pages?.[page - 1] ?? [review], {
				headers: page === 1 && answers.link ? { Link: answers.link } : undefined,
			});
		}
		return Response.json(answers.pull ?? pull);
	});
	return asked;
}

const check = (coordinates = expected) => checkReviewAdmission("synthetic-token", coordinates);

describe("review admission facts", () => {
	it("checks stored receipt IDs, pages in order, and effective write or admin permission", async () => {
		const asked = fake({
			pages: [[{ ...review, id: 89, state: "COMMENTED" }], [review]],
			link: '<https://untrusted.invalid/elsewhere?page=2>; rel="next"',
		});
		expect(await check()).toEqual({
			eligible: true,
			verified: expected,
		});
		expect(asked).toEqual([
			"/repos/some-org/some.repo/pulls/12",
			"/repos/some-org/some.repo/pulls/12/reviews?per_page=100&page=1",
			"/repos/some-org/some.repo/pulls/12/reviews?per_page=100&page=2",
			"/repos/some-org/some.repo/collaborators/reviewer/permission",
		]);
		fake({ permission: { permission: "admin", user: { id: 7 } } });
		expect((await check()).eligible).toBe(true);
	});

	it("refuses a redirect with a valid pull request body", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
			Response.json(pull, {
				status: 302,
				headers: { Location: "https://untrusted.invalid/pull" },
			}),
		);
		vi.stubGlobal("fetch", fetch);

		expect(await check()).toEqual({ eligible: false, reason: "pull_request" });
		expect(fetch).toHaveBeenCalledExactlyOnceWith(
			"https://api.github.com/repos/some-org/some.repo/pulls/12",
			expect.objectContaining({ redirect: "manual" }),
		);
	});

	it("matches equivalent second and millisecond timestamps", async () => {
		fake({ pages: [[{ ...review, submitted_at: "2025-01-02T03:04:05.000Z" }]] });
		expect(await check()).toEqual({ eligible: true, verified: expected });
	});

	it("refuses a live submission time that disagrees with the signed receipt", async () => {
		const asked = fake({ pages: [[{ ...review, submitted_at: "2025-01-02T03:04:06Z" }]] });
		expect(await check()).toEqual({ eligible: false, reason: "reviews" });
		expect(asked).toHaveLength(2);
	});

	it("refuses a noncanonical receipt ID or unsafe name segment before fetching", async () => {
		const asked = fake({});
		for (const changed of [{ reviewId: "090" }, { repo: ".." }]) {
			expect(await check({ ...expected, ...changed })).toEqual({
				eligible: false,
				reason: "invalid_expected",
			});
		}
		expect(asked).toHaveLength(0);
	});

	it.each([
		["wrong number", { ...pull, number: 13 }],
		["draft missing", { ...pull, draft: undefined }],
		["closed", { ...pull, state: "closed" }],
		["wrong head", { ...pull, head: { ...pull.head, sha: "b".repeat(40) } }],
		["wrong ref", { ...pull, head: { ...pull.head, ref: "other" } }],
		["fork", { ...pull, head: { ...pull.head, repo: { id: 43 } } }],
		["wrong base", { ...pull, base: { repo: { id: 43 } } }],
		["unsafe provider ID", { ...pull, base: { repo: { id: Number.MAX_SAFE_INTEGER + 1 } } }],
	])("rejects %s", async (_name, changed) => {
		const asked = fake({ pull: changed });
		expect(await check()).toEqual({ eligible: false, reason: "pull_request" });
		expect(asked).toHaveLength(1);
	});

	it.each([
		["pending", [{ ...review, state: "PENDING" }]],
		["wrong review", [{ ...review, id: 91 }]],
		["stale commit", [{ ...review, commit_id: "b".repeat(40) }]],
		["bot", [{ ...review, user: { ...review.user, type: "Bot" } }]],
		["invalid login", [{ ...review, user: { ...review.user, login: ".." } }]],
		["missing submission", [{ ...review, submitted_at: null }]],
		["malformed submission", [{ ...review, submitted_at: "2025-02-30T03:04:05Z" }]],
		["sub-millisecond submission", [{ ...review, submitted_at: "2025-01-02T03:04:05.0001Z" }]],
		["unsupported decision", [{ ...review, state: "UNKNOWN" }]],
		["later approval", [review, { ...review, id: 91, state: "APPROVED" }]],
		["later dismissal", [review, { ...review, id: 91, state: "DISMISSED" }]],
		["duplicate ids", [review, review]],
	])("rejects %s", async (_name, entries) => {
		fake({ pages: [entries] });
		expect(await check()).toEqual({ eligible: false, reason: "reviews" });
	});

	it("ignores later comments and pending reviews", async () => {
		fake({
			pages: [
				[
					review,
					{ ...review, id: 91, state: "COMMENTED" },
					{ id: 92, state: "PENDING", commit_id: null, user: review.user },
				],
			],
		});
		expect((await check()).eligible).toBe(true);
	});

	it("rejects a decisive review on a later page", async () => {
		fake({
			pages: [[review], [{ ...review, id: 91, state: "CHANGES_REQUESTED" }]],
			link: '<https://api.github.com/next?page=2>; rel="next"',
		});
		expect(await check()).toEqual({ eligible: false, reason: "reviews" });
	});

	it.each([
		["an empty continuation", '<https://api.github.com/next?page=2>; rel="next"', []],
		["a skipped page", '<https://api.github.com/next?page=3>; rel="next"', [review]],
		[
			"an advertised last page without a next page",
			'<https://api.github.com/last?page=3>; rel="last"',
			[review],
		],
		[
			"a traversal that ends before the advertised last page",
			'<https://api.github.com/next?page=2>; rel="next", <https://api.github.com/last?page=3>; rel="last"',
			[{ ...review, id: 91, state: "COMMENTED" }],
		],
	])("refuses %s", async (_name, link, nextPage) => {
		fake({ pages: [[review], nextPage], link });
		expect(await check()).toEqual({ eligible: false, reason: "reviews" });
	});

	it("refuses continuation beyond five pages", async () => {
		let count = 0;
		vi.stubGlobal("fetch", async (input: string) => {
			const url = new URL(input);
			if (!url.pathname.endsWith("/reviews")) return Response.json(pull);
			count++;
			return Response.json([{ ...review, id: count }], {
				headers: { Link: `<https://api.github.com/next?page=${count + 1}>; rel="next"` },
			});
		});
		expect(await check()).toEqual({ eligible: false, reason: "reviews" });
		expect(count).toBe(5);
	});

	it.each([
		["wrong immutable user", { permission: "write", user: { id: 8 } }],
		["read", { permission: "read", user: { id: 7 } }],
		["missing", { role_name: "admin", user: { id: 7 } }],
		["empty", {}],
	])("refuses permission %s", async (_name, answer) => {
		fake({ permission: answer });
		expect(await check()).toEqual({ eligible: false, reason: "permission" });
	});

	it("contains no provider text in outcomes or propagated errors", async () => {
		const secret = "synthetic-secret-response";
		vi.stubGlobal("fetch", async () => Response.json({ message: secret }, { status: 403 }));
		const denied = await check();
		expect(denied).toEqual({ eligible: false, reason: "pull_request" });
		expect(JSON.stringify(denied)).not.toContain(secret);
		vi.stubGlobal("fetch", async () => {
			throw new Error(secret);
		});
		const failed = await check();
		expect(failed).toEqual({ eligible: false, reason: "pull_request" });
		expect(JSON.stringify(failed)).not.toContain(secret);
		vi.stubGlobal("fetch", async (input: string) => {
			if (new URL(input).pathname.endsWith("/permission")) {
				return Response.json({ message: secret }, { status: 403 });
			}
			return new URL(input).pathname.endsWith("/reviews")
				? Response.json([review])
				: Response.json(pull);
		});
		const permissionDenied = await check();
		expect(permissionDenied).toEqual({ eligible: false, reason: "permission" });
		expect(JSON.stringify(permissionDenied)).not.toContain(secret);
	});
});
