import { createHash, createHmac, createVerify, generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	appJwt,
	branchCommit,
	branchHead,
	changedFiles,
	controlsInstallation,
	createBranch,
	createCommit,
	createCommitStatus,
	createReview,
	GitHubApp,
	type GitHubError,
	importAppKey,
	moveBranch,
	openPullRequest,
	openPullRequestFrom,
	pkcePair,
	pullRequest,
	pullRequestReviewExists,
	readTextAt,
	readTexts,
	readTree,
	textAt,
	updatePullRequest,
	userInstallations,
	verifyWebhook,
} from "../src";
import { request } from "../src/app";
import { FakeGit } from "./fake-git";

const { privateKey: pkcs1, publicKey } = generateKeyPairSync("rsa", {
	modulusLength: 2048,
	privateKeyEncoding: { type: "pkcs1", format: "pem" },
	publicKeyEncoding: { type: "spki", format: "pem" },
});
const { privateKey: pkcs8 } = generateKeyPairSync("rsa", {
	modulusLength: 2048,
	privateKeyEncoding: { type: "pkcs8", format: "pem" },
	publicKeyEncoding: { type: "spki", format: "pem" },
});

function decode(part: string | undefined) {
	return JSON.parse(Buffer.from(part ?? "", "base64url").toString("utf8"));
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("appJwt", () => {
	it("signs with the PKCS#1 key GitHub hands out, as GitHub expects", async () => {
		const now = Date.UTC(2026, 9, 28, 12);
		const jwt = await appJwt("12345", await importAppKey(pkcs1), now);
		const [header, payload, signature] = jwt.split(".");

		expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
		// Issued a minute early against clock drift, and valid for less than ten minutes.
		expect(decode(payload)).toEqual({ iss: "12345", iat: now / 1000 - 60, exp: now / 1000 + 480 });
		const verify = createVerify("RSA-SHA256").update(`${header}.${payload}`);
		expect(verify.verify(publicKey, Buffer.from(signature ?? "", "base64url"))).toBe(true);
	});

	it("reads PKCS#8 keys, and keys whose newlines were escaped", async () => {
		await expect(importAppKey(pkcs8)).resolves.toBeDefined();
		await expect(importAppKey(pkcs1.replace(/\n/g, "\\n"))).resolves.toBeDefined();
	});
});

describe("verifyWebhook", () => {
	const body = JSON.stringify({ action: "added", installation: { id: 1 } });
	const sign = (secret: string, text: string) =>
		`sha256=${createHmac("sha256", secret).update(text).digest("hex")}`;

	it("accepts the body signed with the secret, and nothing else", async () => {
		expect(await verifyWebhook("s3cret", body, sign("s3cret", body))).toBe(true);
		expect(await verifyWebhook("s3cret", body, sign("other", body))).toBe(false);
		expect(await verifyWebhook("s3cret", `${body} `, sign("s3cret", body))).toBe(false);
		expect(await verifyWebhook("s3cret", body, null)).toBe(false);
		expect(await verifyWebhook("s3cret", body, "sha1=abc")).toBe(false);
	});
});

describe("pkcePair", () => {
	it("makes the S256 challenge of its verifier", async () => {
		const { verifier, challenge } = await pkcePair();
		expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
	});
});

describe("repository contents", () => {
	const repository = { owner: "acme", name: "site" };
	const sha = (char: string) => char.repeat(40);

	it("reads a branch's head, branch names with slashes included", async () => {
		const calls: string[] = [];
		vi.stubGlobal("fetch", async (input: string) => {
			calls.push(input);
			return Response.json({ commit: { sha: sha("a"), commit: { tree: { sha: sha("b") } } } });
		});
		expect(await branchHead("ghs_x", repository, "release/2.0")).toEqual({
			commit: sha("a"),
			tree: sha("b"),
		});
		expect(calls).toEqual(["https://api.github.com/repos/acme/site/branches/release/2.0"]);
	});

	it("lists the files of a tree, marking symlinks and leaving out folders and submodules", async () => {
		vi.stubGlobal("fetch", async () =>
			Response.json({
				sha: sha("b"),
				truncated: false,
				tree: [
					{ path: "docs", mode: "040000", type: "tree", sha: sha("c") },
					{ path: "AGENTS.md", mode: "100644", type: "blob", sha: sha("d"), size: 12 },
					{ path: "CLAUDE.md", mode: "120000", type: "blob", sha: sha("e"), size: 9 },
					{ path: "vendor/lib", mode: "160000", type: "commit", sha: sha("f") },
				],
			}),
		);
		expect(await readTree("ghs_x", repository, sha("b"))).toEqual({
			truncated: false,
			files: [
				{ path: "AGENTS.md", blob: sha("d"), size: 12, symlink: false },
				{ path: "CLAUDE.md", blob: sha("e"), size: 9, symlink: true },
			],
		});
	});

	it("reads texts fifty blobs per request, and none for binary or truncated blobs", async () => {
		const requests: { query: string; variables: unknown }[] = [];
		vi.stubGlobal("fetch", async (_input: string, init?: RequestInit) => {
			const body = JSON.parse(String(init?.body)) as { query: string; variables: unknown };
			requests.push(body);
			const answer: Record<string, unknown> = {};
			for (const [, alias, id] of body.query.matchAll(/(b\d+): object\(oid: "([0-9a-f]{40})"\)/g)) {
				answer[alias ?? ""] =
					id === sha("0")
						? { text: null, isBinary: true, isTruncated: false }
						: id === sha("1")
							? { text: "partial", isBinary: false, isTruncated: true }
							: { text: `text of ${id?.slice(0, 4)}`, isBinary: false, isTruncated: false };
			}
			return Response.json({ data: { repository: answer } });
		});
		const ids = Array.from({ length: 60 }, (_, index) => index.toString(16).padStart(40, "a"));
		const texts = await readTexts("ghs_x", repository, [...ids, sha("0"), sha("1"), ids[0] ?? ""]);

		expect(requests).toHaveLength(2);
		expect(requests[0]?.variables).toEqual({ owner: "acme", name: "site" });
		expect(texts.size).toBe(62);
		expect(texts.get(ids[0] ?? "")).toBe("text of aaaa");
		expect(texts.get(sha("0"))).toBeNull();
		expect(texts.get(sha("1"))).toBeNull();
	});

	it.each([
		["beside an error", { errors: [{ message: "Something went wrong" }] }],
		["with no error", {}],
	])("fails when a blob is left null %s, and takes none of them as empty", async (_, extra) => {
		vi.stubGlobal("fetch", async () =>
			Response.json({ data: { repository: { b0: null } }, ...extra }),
		);
		await expect(readTexts("ghs_x", repository, [sha("3")])).rejects.toMatchObject({
			status: 502,
		});
	});

	it("fails when GitHub answers without the repository", async () => {
		vi.stubGlobal("fetch", async () =>
			Response.json({ data: { repository: null }, errors: [{ message: "Could not resolve" }] }),
		);
		await expect(readTexts("ghs_x", repository, [sha("2")])).rejects.toThrow("Could not resolve");
	});
});

describe("repository writes", () => {
	const repository = { owner: "acme", name: "site" };
	const sha = (char: string) => char.repeat(40);

	/** Answers each request with the next answer, and records what was asked. */
	function github(...answers: Response[]) {
		const calls: { route: string; body: unknown }[] = [];
		vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
			calls.push({
				route: `${init?.method ?? "GET"} ${input.replace("https://api.github.com", "")}`,
				body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
			});
			return answers.shift() ?? Response.json({ message: "Not Found" }, { status: 404 });
		});
		return calls;
	}

	it("tells a file that is not there from one that cannot be read", async () => {
		github(
			Response.json({ message: "Not Found" }, { status: 404 }),
			Response.json({ message: "Forbidden" }, { status: 403 }),
			Response.json({ message: "Forbidden" }, { status: 403 }),
			Response.json({ message: "Server Error" }, { status: 500 }),
		);
		expect(await readTextAt("ghs_x", repository, "gone.json", sha("e"))).toBeNull();
		await expect(readTextAt("ghs_x", repository, "denied.json", sha("e"))).rejects.toMatchObject({
			status: 403,
		});
		// `textAt` still takes a denied read, as a file too large to be read, for no text.
		expect(await textAt("ghs_x", repository, "denied.json", sha("e"))).toBeNull();
		await expect(textAt("ghs_x", repository, "broken.json", sha("e"))).rejects.toMatchObject({
			status: 500,
		});
	});

	it("lists the files a branch changes and reads a file at a commit", async () => {
		const calls = github(
			Response.json({
				merge_base_commit: { sha: sha("e") },
				files: [
					{ filename: "test/a.test.ts", status: "removed" },
					{ filename: "b.ts", status: "renamed", previous_filename: "a.ts" },
				],
			}),
			new Response('{"scripts":{}}'),
			Response.json({ message: "Not Found" }, { status: 404 }),
		);
		expect(await changedFiles("ghs_x", repository, "main", "gateweave/c-1")).toEqual({
			files: [
				{ path: "test/a.test.ts", status: "removed" },
				{ path: "b.ts", status: "renamed", previousPath: "a.ts" },
			],
			mergeBase: sha("e"),
			complete: true,
		});
		expect(await textAt("ghs_x", repository, "a b/package.json", sha("e"))).toBe('{"scripts":{}}');
		expect(await textAt("ghs_x", repository, "gone.json", sha("e"))).toBeNull();
		expect(calls.map((call) => call.route)).toEqual([
			"GET /repos/acme/site/compare/main...gateweave%2Fc-1?per_page=1&page=1",
			`GET /repos/acme/site/contents/a%20b/package.json?ref=${sha("e")}`,
			`GET /repos/acme/site/contents/gone.json?ref=${sha("e")}`,
		]);
	});

	it("commits files as content on top of the parent's tree, then nothing else", async () => {
		const calls = github(
			Response.json({ sha: sha("c"), truncated: false, tree: [] }, { status: 201 }),
			Response.json({ sha: sha("d") }, { status: 201 }),
		);
		const commit = await createCommit("ghs_x", repository, {
			parent: sha("a"),
			tree: sha("b"),
			files: [{ path: ".claude/skills/review/SKILL.md", content: "Review.\n" }],
			message: "Apply the Reviewers setup",
		});

		expect(commit).toBe(sha("d"));
		expect(calls).toEqual([
			{
				route: "POST /repos/acme/site/git/trees",
				body: {
					base_tree: sha("b"),
					tree: [
						{
							path: ".claude/skills/review/SKILL.md",
							mode: "100644",
							type: "blob",
							content: "Review.\n",
						},
					],
				},
			},
			{
				route: "POST /repos/acme/site/git/commits",
				body: { message: "Apply the Reviewers setup", tree: sha("c"), parents: [sha("a")] },
			},
		]);
	});

	it("creates, reads and moves branches whose names hold slashes", async () => {
		const calls = github(
			Response.json({ ref: "refs/heads/gateweave/setup-x" }, { status: 201 }),
			Response.json({ object: { sha: sha("d") } }),
			Response.json({ object: { sha: sha("e") } }),
		);
		await createBranch("ghs_x", repository, "gateweave/setup-x", sha("d"));
		expect(await branchCommit("ghs_x", repository, "gateweave/setup-x")).toBe(sha("d"));
		await moveBranch("ghs_x", repository, "gateweave/setup-x", sha("e"), true);
		expect(await branchCommit("ghs_x", repository, "gone")).toBeNull();

		expect(calls.map((call) => call.route)).toEqual([
			"POST /repos/acme/site/git/refs",
			"GET /repos/acme/site/git/ref/heads/gateweave/setup-x",
			"PATCH /repos/acme/site/git/refs/heads/gateweave/setup-x",
			"GET /repos/acme/site/git/ref/heads/gone",
		]);
		expect(calls[0]?.body).toEqual({ ref: "refs/heads/gateweave/setup-x", sha: sha("d") });
		expect(calls[2]?.body).toEqual({ sha: sha("e"), force: true });
	});

	it("opens, reads and updates pull requests, telling merged from closed", async () => {
		const pull = (state: string, merged: boolean | undefined, mergedAt: string | null) =>
			Response.json({
				number: 7,
				html_url: "https://github.com/acme/site/pull/7",
				title: "Apply the Reviewers setup",
				state,
				...(merged === undefined ? {} : { merged }),
				merged_at: mergedAt,
				head: { ref: "gateweave/setup-x", sha: sha("d"), repo: { id: 7 } },
				base: { ref: "main", repo: { id: 7 } },
				additions: 10,
				deletions: 3,
				changed_files: 2,
			});
		const calls = github(
			pull("open", false, null),
			pull("closed", true, "2026-10-28T12:00:00Z"),
			pull("closed", undefined, null),
		);

		const opened = await openPullRequest("ghs_x", repository, {
			title: "Apply the Reviewers setup",
			body: "Pins",
			head: "gateweave/setup-x",
			base: "main",
		});
		expect(opened).toEqual({
			number: 7,
			url: "https://github.com/acme/site/pull/7",
			title: "Apply the Reviewers setup",
			state: "open",
			head: sha("d"),
			headRef: "gateweave/setup-x",
			baseRef: "main",
			repositoryId: "7",
			additions: 10,
			deletions: 3,
			changedFiles: 2,
		});
		const merged = await pullRequest("ghs_x", repository, 7);
		expect(merged?.state).toBe("merged");
		expect(merged).not.toHaveProperty("repositoryId");
		const updated = await updatePullRequest("ghs_x", repository, 7, { title: "T", body: "B" });
		expect(updated).toMatchObject({ state: "closed", repositoryId: "7" });
		expect(await pullRequest("ghs_x", repository, 8)).toBeNull();

		expect(calls.map((call) => call.route)).toEqual([
			"POST /repos/acme/site/pulls",
			"GET /repos/acme/site/pulls/7",
			"PATCH /repos/acme/site/pulls/7",
			"GET /repos/acme/site/pulls/8",
		]);
		expect(calls[0]?.body).toEqual({
			title: "Apply the Reviewers setup",
			body: "Pins",
			head: "gateweave/setup-x",
			base: "main",
		});
	});

	it("writes a commit status on its exact head", async () => {
		const fake = new FakeGit();
		vi.stubGlobal("fetch", fake.fetch);
		const commit = await fake.seed({ "a.ts": "one" });
		await createCommitStatus(fake.token, fake.repository, commit, {
			state: "failure",
			description: "Gateweave is missing the check-edit evidence's why",
			targetUrl: "https://github.com/acme/site/pull/5",
			context: "gateweave/check-evidence",
		});
		expect(fake.statuses).toEqual([
			{
				commit,
				state: "failure",
				description: "Gateweave is missing the check-edit evidence's why",
				targetUrl: "https://github.com/acme/site/pull/5",
				context: "gateweave/check-evidence",
			},
		]);
		await expect(
			createCommitStatus(fake.readToken, fake.repository, commit, {
				state: "pending",
				description: "pending",
				context: "gateweave/check-evidence",
			}),
		).rejects.toMatchObject({ status: 403 });
	});

	it("posts a review only as comments, recording every request", async () => {
		const fake = new FakeGit();
		vi.stubGlobal("fetch", fake.fetch);
		const commit = await fake.seed({ "a.ts": "one" });
		fake.branches.set("gateweave/reviewed", commit);
		fake.pulls.push({
			number: 12,
			title: "T",
			body: "B",
			head: "gateweave/reviewed",
			base: "main",
		});
		await createReview(fake.token, fake.repository, 12, {
			commitId: commit,
			body: "A second reader's findings",
			event: "COMMENT",
			comments: [{ path: "a.ts", line: 1, side: "RIGHT", body: "Finding" }],
		});
		expect(fake.requests).toEqual(["POST /repos/acme/site/pulls/12/reviews"]);
		expect(fake.reviews).toEqual([
			{
				commitId: commit,
				body: "A second reader's findings",
				event: "COMMENT",
				comments: [{ path: "a.ts", line: 1, side: "RIGHT", body: "Finding" }],
			},
		]);
		await expect(
			createReview(fake.readToken, fake.repository, 12, {
				commitId: commit,
				body: "x",
				event: "COMMENT",
				comments: [],
			}),
		).rejects.toMatchObject({ status: 403 });
		await createReview(fake.token, fake.repository, 12, {
			commitId: commit,
			body: "x",
			event: "APPROVE" as never,
			comments: [],
		});
		expect(fake.reviews[1]?.event).toBe("COMMENT");
		expect(
			fake.requests.filter((route) => route.includes("/check-runs") || route.includes("/statuses")),
		).toEqual([]);
	});

	it("finds exactly the review already posted", async () => {
		const fake = new FakeGit();
		vi.stubGlobal("fetch", fake.fetch);
		const commit = await fake.seed({ "a.ts": "a" });
		fake.branches.set("feature", commit);
		fake.pulls.push({
			number: 12,
			title: "Change",
			body: "",
			head: "feature",
			base: "main",
		});
		await createReview(fake.token, fake.repository, 12, {
			commitId: commit,
			body: "Summary",
			event: "COMMENT",
			comments: [],
		});
		await expect(
			pullRequestReviewExists(fake.token, fake.repository, 12, {
				commitId: commit,
				body: "Summary",
			}),
		).resolves.toBe(true);

		const before = fake.requests.length;
		fake.reviews.unshift(
			...Array.from({ length: 100 }, (_, index) => ({
				commitId: commit,
				body: `Other ${index}`,
				event: "COMMENT",
				comments: [],
			})),
		);
		await expect(
			pullRequestReviewExists(fake.token, fake.repository, 12, {
				commitId: commit,
				body: "Summary",
			}),
		).resolves.toBe(true);
		expect(fake.requests.slice(before)).toEqual([
			"GET /repos/acme/site/pulls/12/reviews",
			"GET /repos/acme/site/pulls/12/reviews",
		]);
		// second review page
		await expect(
			pullRequestReviewExists(fake.token, fake.repository, 12, {
				commitId: commit,
				body: "Another summary",
			}),
		).resolves.toBe(false);
	});

	it("finds the open pull request from one of the repository's own branches", async () => {
		const calls = github(
			Response.json([
				{
					number: 12,
					html_url: "https://github.com/acme/site/pull/12",
					title: "Set up the reviewers",
					state: "open",
					merged_at: null,
					head: { ref: "gateweave/c-1", sha: sha("e") },
					// GitHub's list counts no changes; only an answer about one pull request does.
				},
			]),
			Response.json([]),
		);

		expect(await openPullRequestFrom("ghs_x", repository, "gateweave/c-1")).toEqual({
			number: 12,
			url: "https://github.com/acme/site/pull/12",
			title: "Set up the reviewers",
			state: "open",
			head: sha("e"),
			headRef: "gateweave/c-1",
		});
		expect(await openPullRequestFrom("ghs_x", repository, "gateweave/c-2")).toBeNull();
		expect(calls.map((call) => call.route)).toEqual([
			"GET /repos/acme/site/pulls?head=acme%3Agateweave%2Fc-1&state=open&per_page=1",
			"GET /repos/acme/site/pulls?head=acme%3Agateweave%2Fc-2&state=open&per_page=1",
		]);
	});

	it("passes on GitHub's refusals with their status", async () => {
		github(Response.json({ message: "Resource not accessible by integration" }, { status: 403 }));
		await expect(createBranch("ghs_x", repository, "x", sha("d"))).rejects.toMatchObject({
			status: 403,
		});
	});
});

describe("GitHub's answers", () => {
	const answer = (status: number, body: string, headers: Record<string, string> = {}) =>
		vi.stubGlobal("fetch", async () => new Response(body, { status, headers }));
	const failure = async () =>
		request("/repos/acme/site", "token").then(
			() => {
				throw new Error("expected a failure");
			},
			(error: unknown) => error as GitHubError,
		);

	it("marks GitHub's rate limits, which also answer 403, apart from a refusal", async () => {
		answer(403, '{"message":"API rate limit exceeded"}', { "x-ratelimit-remaining": "0" });
		expect(await failure()).toMatchObject({ status: 403, rateLimited: true });
		answer(429, "{}", { "retry-after": "60" });
		expect(await failure()).toMatchObject({ status: 429, rateLimited: true });
		answer(403, '{"message":"You have exceeded a secondary rate limit."}');
		expect(await failure()).toMatchObject({ status: 403, rateLimited: true });
		answer(403, '{"message":"Resource not accessible by integration"}', {
			"x-ratelimit-remaining": "4999",
		});
		expect(await failure()).toMatchObject({ status: 403, rateLimited: false });
		answer(500, '{"message":"rate limit"}');
		expect(await failure()).toMatchObject({ status: 500, rateLimited: false });
	});
});

describe("who may link an installation", () => {
	const org = { id: "5", account: { id: "50", login: "acme org", type: "Organization" } };

	it("lists every page of a user's installations with their accounts", async () => {
		const calls: string[] = [];
		vi.stubGlobal("fetch", async (input: string) => {
			calls.push(input);
			const page = Number(new URL(input).searchParams.get("page"));
			const ids = page === 1 ? Array.from({ length: 100 }, (_, index) => index + 1) : [101];
			return Response.json({
				total_count: 101,
				installations: ids.map((id) => ({
					id,
					// An enterprise's account has no login; it is left out rather than failing the list.
					account:
						id === 7 ? { id: 1, slug: "big" } : { id: id * 10, login: `a${id}`, type: "User" },
				})),
			});
		});
		const found = await userInstallations("ghu_x");
		expect(found).toHaveLength(100);
		expect(found.at(-1)).toEqual({
			id: "101",
			account: { id: "1010", login: "a101", type: "User" },
		});
		expect(calls).toHaveLength(2);
	});

	it("lets an active organization admin link, and no other member", async () => {
		for (const [membership, expected] of [
			[{ state: "active", role: "admin" }, true],
			[{ state: "pending", role: "admin" }, false],
			[{ state: "active", role: "member" }, false],
			[{ state: "active", role: "billing_manager" }, false],
		] as const) {
			const calls: string[] = [];
			vi.stubGlobal("fetch", async (input: string) => {
				calls.push(input);
				return Response.json(membership);
			});
			expect(await controlsInstallation("ghu_x", org)).toBe(expected);
			expect(calls).toEqual(["https://api.github.com/user/memberships/orgs/acme%20org"]);
		}
	});

	it("refuses when GitHub does not show a membership, and fails when GitHub does", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		for (const status of [404, 403]) {
			vi.stubGlobal("fetch", async () => Response.json({ message: "No" }, { status }));
			expect(await controlsInstallation("ghu_x", org)).toBe(false);
		}
		expect(warn).toHaveBeenCalledOnce();
		warn.mockRestore();
		vi.stubGlobal("fetch", async () => Response.json({ message: "Down" }, { status: 502 }));
		await expect(controlsInstallation("ghu_x", org)).rejects.toMatchObject({ status: 502 });
	});

	it("lets only the owner of a personal account link it", async () => {
		vi.stubGlobal("fetch", async () => Response.json({ id: 50, login: "ada" }));
		const personal = { id: "6", account: { id: "50", login: "ada", type: "User" } };
		expect(await controlsInstallation("ghu_x", personal)).toBe(true);
		vi.stubGlobal("fetch", async () => Response.json({ id: 51, login: "greg" }));
		expect(await controlsInstallation("ghu_x", personal)).toBe(false);
		const enterprise = { id: "8", account: { id: "50", login: "ada", type: "Enterprise" } };
		expect(await controlsInstallation("ghu_x", enterprise)).toBe(false);
	});
});

describe("GitHubApp", () => {
	it("reuses an installation token until shortly before it expires", async () => {
		const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
		const calls: string[] = [];
		vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
			calls.push(`${init?.method ?? "GET"} ${input}`);
			const auth = new Headers(init?.headers).get("authorization") ?? "";
			if (input.endsWith("/access_tokens")) {
				expect(auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
				return Response.json({ token: "ghs_installation", expires_at: expiresAt });
			}
			expect(auth).toBe("Bearer ghs_installation");
			return Response.json({
				total_count: 1,
				repositories: [
					{
						id: 7,
						name: "site",
						owner: { login: "acme" },
						default_branch: "main",
						private: true,
					},
				],
			});
		});
		const app = new GitHubApp({ appId: "1", privateKey: pkcs1 });

		expect(await app.repositories("99")).toEqual([
			{
				provider: "github",
				externalId: "7",
				installationId: "99",
				owner: "acme",
				name: "site",
				defaultBranch: "main",
				private: true,
			},
		]);
		await app.repositories("99");
		expect(calls).toEqual([
			"POST https://api.github.com/app/installations/99/access_tokens",
			"GET https://api.github.com/installation/repositories?per_page=100&page=1",
			"GET https://api.github.com/installation/repositories?per_page=100&page=1",
		]);
	});

	it("scopes a repository token to one repository and the permissions asked for", async () => {
		const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
		const bodies: unknown[] = [];
		vi.stubGlobal("fetch", async (_input: string, init?: RequestInit) => {
			const body = init?.body === undefined ? null : JSON.parse(String(init.body));
			bodies.push(body);
			return Response.json({ token: `ghs_${bodies.length}`, expires_at: expiresAt });
		});
		const app = new GitHubApp({ appId: "1", privateKey: pkcs1 });

		expect(await app.repositoryToken("99", "7", { contents: "read" })).toBe("ghs_1");
		expect(await app.repositoryToken("99", "7", { contents: "read" })).toBe("ghs_1");
		// Another repository, other permissions or the whole installation each get a token of
		// their own.
		expect(await app.repositoryToken("99", "8", { contents: "read" })).toBe("ghs_2");
		expect(await app.repositoryToken("99", "7", { contents: "write" })).toBe("ghs_3");
		expect(await app.installationToken("99")).toBe("ghs_4");
		expect(bodies).toEqual([
			{ repository_ids: [7], permissions: { contents: "read" } },
			{ repository_ids: [8], permissions: { contents: "read" } },
			{ repository_ids: [7], permissions: { contents: "write" } },
			null,
		]);
	});

	it("reads the bot account of the app once, and builds its commit address from the slug and id", async () => {
		const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
		const calls: string[] = [];
		vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
			calls.push(`${init?.method ?? "GET"} ${input}`);
			const auth = new Headers(init?.headers).get("authorization") ?? "";
			if (input === "https://api.github.com/app") {
				expect(auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
				return Response.json({ slug: "gateweave-agents", name: "Gateweave Agents" });
			}
			if (input.endsWith("/access_tokens")) {
				return Response.json({ token: "ghs_bot", expires_at: expiresAt }, { status: 201 });
			}
			// The bot is a user, which the app's own JWT cannot read.
			expect(input).toBe("https://api.github.com/users/gateweave-agents%5Bbot%5D");
			expect(auth).toBe("Bearer ghs_bot");
			return Response.json({ id: 141_234, login: "gateweave-agents[bot]" });
		});
		const app = new GitHubApp({ appId: "1", privateKey: pkcs1 });

		const expected = {
			login: "gateweave-agents[bot]",
			email: "141234+gateweave-agents[bot]@users.noreply.github.com",
		};
		expect(await app.botIdentity("99")).toEqual(expected);
		expect(await app.botIdentity("99")).toEqual(expected);
		expect(await app.botIdentity("99")).toEqual(expected);
		expect(calls).toEqual([
			"GET https://api.github.com/app",
			"POST https://api.github.com/app/installations/99/access_tokens",
			"GET https://api.github.com/users/gateweave-agents%5Bbot%5D",
		]);
	});

	it("does not keep a failed lookup, so the next call asks GitHub again", async () => {
		const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
		let answerWithBot = false;
		vi.stubGlobal("fetch", async (input: string) => {
			if (input === "https://api.github.com/app") {
				return Response.json({ slug: "gateweave-agents" });
			}
			if (input.endsWith("/access_tokens")) {
				return Response.json({ token: "ghs_x", expires_at: expiresAt }, { status: 201 });
			}
			if (!answerWithBot) return Response.json({ message: "Not Found" }, { status: 404 });
			return Response.json({ id: 5, login: "gateweave-agents[bot]" });
		});
		const app = new GitHubApp({ appId: "1", privateKey: pkcs1 });

		await expect(app.botIdentity("99")).rejects.toMatchObject({ status: 404 });
		answerWithBot = true;
		expect(await app.botIdentity("99")).toEqual({
			login: "gateweave-agents[bot]",
			email: "5+gateweave-agents[bot]@users.noreply.github.com",
		});
	});

	it("answers the next request when the one that first imported the key never finished", async () => {
		vi.stubGlobal("fetch", async () =>
			Response.json({ id: 99, account: { login: "acme", type: "Organization" } }),
		);
		const importKey = vi.spyOn(crypto.subtle, "importKey");
		// A cancelled request's promise never settles.
		importKey.mockReturnValueOnce(new Promise<never>(() => {}));
		try {
			const app = new GitHubApp({ appId: "1", privateKey: pkcs1 });
			void app.installation("99");

			expect(await app.installation("99")).toMatchObject({ id: "99" });
			expect(await app.installation("99")).toMatchObject({ id: "99" });
			// The finished key is kept.
			expect(importKey).toHaveBeenCalledTimes(2);
		} finally {
			importKey.mockRestore();
		}
	});

	it("looks the bot up again when the first lookup never finished", async () => {
		const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
		let asked = 0;
		vi.stubGlobal("fetch", (input: string) => {
			if (input === "https://api.github.com/app") {
				asked++;
				if (asked === 1) return new Promise<never>(() => {});
				return Promise.resolve(Response.json({ slug: "gateweave-agents" }));
			}
			return Promise.resolve(
				input.endsWith("/access_tokens")
					? Response.json({ token: "ghs_x", expires_at: expiresAt }, { status: 201 })
					: Response.json({ id: 5, login: "gateweave-agents[bot]" }),
			);
		});
		const app = new GitHubApp({ appId: "1", privateKey: pkcs1 });
		void app.botIdentity("99");
		await vi.waitFor(() => expect(asked).toBe(1));

		const bot = await app.botIdentity("99");
		expect(bot.login).toBe("gateweave-agents[bot]");
		expect(await app.botIdentity("99")).toEqual(bot);
		expect(asked).toBe(2);
	});

	it("refuses a key that is no PEM when it is made", () => {
		expect(() => new GitHubApp({ appId: "1", privateKey: "not a key!" })).toThrow();
	});
});
