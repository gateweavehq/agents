import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RegistryDO } from "../src";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

const TOKEN = "glpat-abcdefghijklmnop1234";
const BASE = "https://gitlab.example.test";
const COMMIT = "c".repeat(40);

/** Git's id for a file with this text, as GitLab's tree gives it. */
const blobOf = (text: string) => {
	const bytes = new TextEncoder().encode(text);
	return createHash("sha1").update(`blob ${bytes.byteLength}\0`).update(bytes).digest("hex");
};

const CLAUDE_MD = "# Shop\n\nRun the tests before you push.\n";
const SKILL_MD = "---\nname: review\ndescription: Reviews a change\n---\n\nRead the diff.\n";

/**
 * A stand-in for GitLab's API: a token, the projects it reaches, and one repository whose tree
 * comes in two keyset pages.
 */
function fakeGitLab(options: { projects?: unknown[]; token?: string; readOnly?: boolean } = {}) {
	const files: Record<string, string> = {
		"CLAUDE.md": CLAUDE_MD,
		".claude/skills/review/SKILL.md": SKILL_MD,
		"src/index.ts": "export {};\n",
	};
	const blobs = new Map(Object.values(files).map((text) => [blobOf(text), text]));
	// Every commit's files, so a branch holds what was committed onto it.
	const trees = new Map<string, Record<string, string>>([[COMMIT, files]]);
	const entriesOf = (tree: Record<string, string>) =>
		Object.entries(tree).map(([path, text]) => ({
			id: blobOf(text),
			type: "blob",
			path,
			mode: "100644",
		}));
	const projects = options.projects ?? [
		project(7, "shop", "acme/web"),
		project(8, "empty", "acme", { default_branch: null }),
		project(9, "old", "acme", { archived: true }),
	];
	const requests: { url: string; token: string | null; redirect: string | undefined }[] = [];
	// What was written: commits by branch, and merge requests by iid.
	const commits: { branch: string; body: Record<string, unknown> }[] = [];
	const branches = new Map<string, string>([["main", COMMIT]]);
	const merges = new Map<number, Record<string, unknown>>();
	// Faults a test turns on: a merge request refused, or made and its answer lost.
	const faults = { refuseMerge: null as string | null, loseMerge: false };
	const commit = (name: string, tree: Record<string, string>) => {
		const id = createHash("sha1").update(`${trees.size}:${name}`).digest("hex");
		trees.set(id, tree);
		branches.set(name, id);
		for (const text of Object.values(tree)) blobs.set(blobOf(text), text);
		return id;
	};
	const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input instanceof Request ? input.url : input));
		const token = new Headers(init?.headers).get("PRIVATE-TOKEN");
		requests.push({ url: url.href, token, redirect: init?.redirect });
		if (url.origin !== BASE) return new Response("Not here", { status: 599 });
		if (token !== (options.token ?? TOKEN)) return new Response("", { status: 401 });
		const path = url.pathname.replace("/api/v4", "");
		if (path === "/user") return Response.json({ username: "project_7_bot", name: "Bot" });
		if (path === "/projects") return Response.json(projects, { headers: { "x-next-page": "" } });
		const branch = /^\/projects\/7\/repository\/branches\/(.+)$/.exec(path);
		if (branch?.[1]) {
			const at = branches.get(decodeURIComponent(branch[1]));
			return at ? Response.json({ commit: { id: at } }) : new Response("", { status: 404 });
		}
		const method = init?.method ?? "GET";
		if (method !== "GET" && options.readOnly) {
			return Response.json({ message: "403 Forbidden" }, { status: 403 });
		}
		if (path === "/projects/7/repository/commits" && method === "POST") {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			const name = String(body.branch);
			if (branches.has(name) && body.start_sha) {
				return Response.json({ message: "A branch called 'x' already exists" }, { status: 400 });
			}
			const parent = String(body.start_sha ?? branches.get(name));
			const tree = { ...trees.get(parent) };
			for (const file of body.actions as Record<string, string>[]) {
				const path = String(file.file_path);
				// As GitLab does: only a missing file is created, only a present one changed.
				if ((file.action === "create") === path in tree) {
					return Response.json({ message: `Cannot ${file.action} ${path}` }, { status: 400 });
				}
				if (file.action === "delete") delete tree[path];
				else tree[path] = String(file.content);
			}
			commits.push({ branch: name, body });
			return Response.json({ id: commit(name, tree) }, { status: 201 });
		}
		if (path === "/projects/7/merge_requests" && method === "GET") {
			return Response.json(
				[...merges.values()].filter(
					(request) =>
						request.state === "opened" &&
						request.source_branch === url.searchParams.get("source_branch") &&
						request.target_branch === url.searchParams.get("target_branch"),
				),
			);
		}
		if (path === "/projects/7/merge_requests" && method === "POST") {
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			if (faults.refuseMerge !== null) {
				return Response.json({ message: faults.refuseMerge }, { status: 500 });
			}
			const iid = merges.size + 1;
			const request = {
				...body,
				iid,
				web_url: `${BASE}/acme/web/shop/-/merge_requests/${iid}`,
				state: "opened",
				sha: branches.get(String(body.source_branch)) ?? null,
			};
			merges.set(iid, request);
			if (faults.loseMerge) return new Response("", { status: 502 });
			return Response.json(request, { status: 201 });
		}
		const merge = /^\/projects\/7\/merge_requests\/(\d+)$/.exec(path);
		if (merge?.[1]) {
			const found = merges.get(Number(merge[1]));
			if (!found) return new Response("", { status: 404 });
			if (method === "PUT") Object.assign(found, JSON.parse(String(init?.body)));
			found.sha = branches.get(String(found.source_branch)) ?? null;
			return Response.json(found);
		}
		if (path === "/projects/7/repository/tree") {
			const ref = url.searchParams.get("ref") ?? "";
			const tree = trees.get(ref);
			if (!tree) return new Response("", { status: 404 });
			const entries = entriesOf(tree);
			const second = url.searchParams.get("page_token") === "next";
			const link = `<${BASE}/api/v4/projects/7/repository/tree?ref=${ref}&recursive=true&per_page=100&pagination=keyset&page_token=next>; rel="next"`;
			return Response.json(
				second
					? [...entries.slice(1), { id: "d".repeat(40), type: "tree", path: "src", mode: "040000" }]
					: entries.slice(0, 1),
				{
					headers: second ? {} : { link },
				},
			);
		}
		const blob = /^\/projects\/7\/repository\/blobs\/([0-9a-f]+)\/raw$/.exec(path);
		if (blob?.[1] && blobs.has(blob[1])) return new Response(blobs.get(blob[1]));
		return new Response("", { status: 404 });
	};
	return { fetcher, requests, commits, merges, branches, trees, faults, commit };
}

function project(id: number, path: string, namespace: string, overrides = {}) {
	return {
		id,
		path,
		path_with_namespace: `${namespace}/${path}`,
		namespace: { full_path: namespace },
		default_branch: "main",
		visibility: "private",
		web_url: `${BASE}/${namespace}/${path}`,
		archived: false,
		...overrides,
	};
}

const push = (overrides: Record<string, unknown> = {}) => ({
	object_kind: "push",
	ref: "refs/heads/main",
	after: COMMIT,
	project: { id: 7, default_branch: "main" },
	...overrides,
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("GitLab connections", () => {
	it("refuse a token GitLab does not accept, and keep nothing", async () => {
		const stub = registry();
		vi.spyOn(globalThis, "fetch").mockImplementation(fakeGitLab({ token: "other" }).fetcher);
		expect(await stub.gitlabConnect({ baseUrl: BASE, token: TOKEN }, "user-ada")).toEqual({
			status: "refused",
			message: "GitLab did not accept the token",
		});
		expect(await stub.gitlabConnections()).toEqual([]);
		expect(await stub.listRepositories()).toEqual([]);
	});

	it("connect once when one token is sent twice, at once or again", async () => {
		const stub = registry();
		vi.spyOn(globalThis, "fetch").mockImplementation(fakeGitLab().fetcher);
		const connect = () => stub.gitlabConnect({ baseUrl: BASE, token: TOKEN }, "user-ada");
		const both = await Promise.all([connect(), connect()]);
		expect(both.filter((each) => "status" in each)).toHaveLength(1);
		expect(await connect()).toMatchObject({ status: "refused" });
		expect(await stub.gitlabConnections()).toHaveLength(1);
	});

	it("hold the cap when the connections are made at once", async () => {
		const stub = registry();
		const tokens = Array.from({ length: 12 }, (_, n) => `glpat-abcdefghijklmnop${2000 + n}`);
		const gitlab = fakeGitLab();
		// One fake GitLab that takes every one of these tokens.
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			// GitLab takes a moment, so every connection is under way before the first is kept.
			await new Promise((resolve) => setTimeout(resolve, 20));
			const headers = new Headers(init?.headers);
			headers.set("PRIVATE-TOKEN", TOKEN);
			return gitlab.fetcher(input, { ...init, headers });
		});
		const all = await Promise.all(
			tokens.map((token) => stub.gitlabConnect({ baseUrl: BASE, token }, "user-ada")),
		);
		expect(all.filter((each) => !("status" in each))).toHaveLength(10);
		expect(await stub.gitlabConnections()).toHaveLength(10);
	});

	it("bring in the projects the token reaches, keeping the token sealed", async () => {
		const stub = registry();
		const gitlab = fakeGitLab({
			projects: [
				project(7, "shop", "acme/web"),
				project(8, "empty", "acme", { default_branch: null }),
				project(9, "old", "acme", { archived: true }),
				// A page elsewhere is not followed: the link is made from the connection's address.
				project(11, "sneaky", "acme", { web_url: "javascript:alert(1)" }),
			],
		});
		vi.spyOn(globalThis, "fetch").mockImplementation(gitlab.fetcher);
		const connected = await stub.gitlabConnect({ baseUrl: `${BASE}/`, token: TOKEN }, "user-ada");
		if ("status" in connected) throw new Error(connected.message);
		expect(connected.webhookSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(connected.connection).toMatchObject({
			baseUrl: BASE,
			account: "project_7_bot",
			tokenHint: "1234",
			repositories: 2,
			createdBy: "user-ada",
		});
		// The token goes to GitLab only, and a redirect would not take it elsewhere.
		expect(gitlab.requests.every((request) => request.url.startsWith(`${BASE}/api/v4/`))).toBe(
			true,
		);
		expect(gitlab.requests.every((request) => request.redirect === "manual")).toBe(true);

		// Empty and archived projects have nothing to scan.
		const found = await stub.listRepositories();
		expect(
			found
				.map(({ name, webUrl }) => ({ name, webUrl }))
				.sort((a, b) => a.name.localeCompare(b.name)),
		).toEqual([
			{ name: "shop", webUrl: `${BASE}/acme/web/shop` },
			{ name: "sneaky", webUrl: `${BASE}/acme/sneaky` },
		]);
		expect(found.find((repository) => repository.name === "shop")).toMatchObject({
			provider: "gitlab",
			externalId: "gitlab.example.test:7",
			installationId: connected.connection.id,
			owner: "acme/web",
			name: "shop",
			defaultBranch: "main",
			private: true,
		});
		const stored = await runInDurableObject(stub, (instance: RegistryDO) => {
			const sql = (instance as unknown as { ctx: DurableObjectState }).ctx.storage.sql;
			return JSON.stringify(sql.exec("SELECT * FROM gitlab_connections").toArray());
		});
		expect(stored).not.toContain(TOKEN);
		expect(stored).not.toContain(connected.webhookSecret);
		expect(JSON.stringify(await stub.gitlabConnections())).not.toContain(TOKEN);
	});

	it("scan a project's default branch through GitLab, as a GitHub repository is", async () => {
		const stub = registry();
		vi.spyOn(globalThis, "fetch").mockImplementation(fakeGitLab().fetcher);
		const connected = await stub.gitlabConnect({ baseUrl: BASE, token: TOKEN }, "user-ada");
		if ("status" in connected) throw new Error(connected.message);
		const [repository] = await stub.listRepositories();
		await runDurableObjectAlarm(stub);
		await vi.waitFor(async () => {
			expect((await stub.getRepository(repository?.id ?? ""))?.repository.scannedCommit).toBe(
				COMMIT,
			);
		});
		const detail = await stub.getRepository(repository?.id ?? "");
		expect(detail?.repository.scanError).toBeNull();
		expect(detail?.agents.map((agent) => agent.runtime)).toEqual(["claude-code"]);
		expect(detail?.assets.map((asset) => asset.name).sort()).toEqual(["CLAUDE.md", "review"]);
	});

	it("rescan on a push to the default branch only once the secret token matches", async () => {
		const stub = registry();
		vi.spyOn(globalThis, "fetch").mockImplementation(fakeGitLab().fetcher);
		const connected = await stub.gitlabConnect({ baseUrl: BASE, token: TOKEN }, "user-ada");
		if ("status" in connected) throw new Error(connected.message);
		const { id } = connected.connection;
		const secret = connected.webhookSecret;

		expect(await stub.gitlabDelivery("missing", secret, push())).toBe("unknown");
		expect(await stub.gitlabDelivery(id, "wrong", push())).toBe("unauthorized");
		expect((await stub.gitlabConnections())[0]?.lastDeliveryAt).toBeNull();
		expect(await stub.gitlabDelivery(id, secret, push({ ref: "refs/heads/feature" }))).toBe(
			"ignored",
		);
		expect(await stub.gitlabDelivery(id, secret, push({ after: "0".repeat(40) }))).toBe("ignored");
		expect(await stub.gitlabDelivery(id, secret, { object_kind: "tag_push" })).toBe("ignored");
		expect(await stub.gitlabDelivery(id, secret, push())).toBe("queued");
		expect((await stub.gitlabConnections())[0]?.lastDeliveryAt).toEqual(expect.any(Number));

		// A new secret token replaces the old one.
		const renewed = await stub.gitlabNewWebhookSecret(id);
		if (typeof renewed !== "string") throw new Error(renewed.message);
		expect(await stub.gitlabDelivery(id, secret, push())).toBe("unauthorized");
		expect(await stub.gitlabDelivery(id, renewed, push())).toBe("queued");
	});

	it("follow the projects on a sync, and remove them on disconnecting", async () => {
		const stub = registry();
		vi.spyOn(globalThis, "fetch").mockImplementation(fakeGitLab().fetcher);
		const connected = await stub.gitlabConnect({ baseUrl: BASE, token: TOKEN }, "user-ada");
		if ("status" in connected) throw new Error(connected.message);
		const { id } = connected.connection;

		vi.spyOn(globalThis, "fetch").mockImplementation(
			fakeGitLab({ projects: [project(7, "shop", "acme/web"), project(10, "api", "acme")] })
				.fetcher,
		);
		expect(await stub.gitlabSync(id)).toMatchObject({ repositories: 2, syncError: null });
		expect((await stub.listRepositories()).map((repository) => repository.name).sort()).toEqual([
			"api",
			"shop",
		]);

		vi.spyOn(globalThis, "fetch").mockImplementation(fakeGitLab({ token: "revoked" }).fetcher);
		expect(await stub.gitlabSync(id)).toEqual({
			status: "refused",
			message: "GitLab did not accept the token",
		});
		expect((await stub.gitlabConnections())[0]).toMatchObject({
			repositories: 2,
			syncError: "GitLab did not accept the token",
		});

		expect(await stub.gitlabDisconnect(id)).toBe(true);
		expect(await stub.gitlabConnections()).toEqual([]);
		expect(await stub.listRepositories()).toEqual([]);
		expect(await stub.gitlabDelivery(id, connected.webhookSecret, push())).toBe("unknown");
	});

	it("refuse an address that is not https", async () => {
		const stub = registry();
		await runInDurableObject(stub, async (instance: RegistryDO) => {
			await expect(
				instance.gitlabConnect({ baseUrl: "http://gitlab.example.test", token: TOKEN }, "user-ada"),
			).rejects.toThrow(/https/);
			await expect(
				instance.gitlabConnect(
					{ baseUrl: "https://me:pw@gitlab.example.test", token: TOKEN },
					"user-ada",
				),
			).rejects.toThrow(/without a token/);
		});
	});
});

describe("Setups applied to GitLab repositories", () => {
	/** A connected, scanned GitLab repository, and a setup that writes its review skill for Cursor. */
	async function connectedWithSetup(gitlab: ReturnType<typeof fakeGitLab>) {
		const stub = registry();
		vi.spyOn(globalThis, "fetch").mockImplementation(gitlab.fetcher);
		const connected = await stub.gitlabConnect({ baseUrl: BASE, token: TOKEN }, "user-ada");
		if ("status" in connected) throw new Error(connected.message);
		const [repository] = await stub.listRepositories();
		const repositoryId = repository?.id ?? "";
		await runDurableObjectAlarm(stub);
		await vi.waitFor(async () => {
			expect((await stub.getRepository(repositoryId))?.repository.scannedCommit).toBe(COMMIT);
		});
		const scanned = (await stub.getRepository(repositoryId))?.assets.find(
			(asset) => asset.name === "review",
		);
		const review = await stub.addToLibrary(scanned?.id ?? "", { name: "review" });
		// Cursor reads skills from the shared folder, which the repository does not have yet.
		const setup = await stub.createSetup({
			name: "Reviewers",
			description: null,
			runtimes: ["cursor"],
		});
		await stub.setSetupAssets(setup.id, [{ assetId: review, version: 1 }]);
		const instructions = (await stub.getRepository(repositoryId))?.assets.find(
			(asset) => asset.kind === "instructions",
		);
		const rules = await stub.addToLibrary(instructions?.id ?? "", { name: "rules" });
		const pin = (...assetIds: string[]) =>
			stub.setSetupAssets(
				setup.id,
				assetIds.map((assetId) => ({ assetId, version: 1 })),
			);
		return { stub, repositoryId, setup, connected, review, rules, pin };
	}

	const branchOf = (gitlab: ReturnType<typeof fakeGitLab>) =>
		[...gitlab.branches.keys()].filter((name) => name !== "main");

	it("open a merge request with one commit on a branch of their own", async () => {
		const gitlab = fakeGitLab();
		const { stub, repositoryId, setup } = await connectedWithSetup(gitlab);

		const opened = await stub.applySetup(setup.id, repositoryId, "https://agents.test/setups/x");
		expect(opened).toMatchObject({
			status: "opened",
			application: {
				pullNumber: 1,
				pullUrl: `${BASE}/acme/web/shop/-/merge_requests/1`,
				state: "open",
			},
		});
		// One commit, made from the default branch's head onto a new branch, creating the file.
		expect(gitlab.commits).toHaveLength(1);
		const [commit] = gitlab.commits;
		expect(commit?.branch).toMatch(/^gateweave\/reviewers-[0-9a-f]{8}$/);
		expect(commit?.body).toMatchObject({
			start_sha: COMMIT,
			actions: [
				{
					action: "create",
					file_path: ".agents/skills/review/SKILL.md",
					content: SKILL_MD,
					encoding: "text",
				},
			],
		});
		// The merge request goes from that branch into the default one, and says it is one.
		expect(gitlab.merges.get(1)).toMatchObject({
			source_branch: commit?.branch,
			target_branch: "main",
			remove_source_branch: true,
			title: "chore(agents): apply the Reviewers setup",
		});
		expect(String(gitlab.merges.get(1)?.description)).toContain("this merge request is open");

		expect(commit?.body).not.toHaveProperty("force");

		// Applying again while it is open and nothing changed writes nothing.
		expect(await stub.applySetup(setup.id, repositoryId)).toMatchObject({ status: "current" });
		expect(gitlab.commits).toHaveLength(1);
	});

	it("follow the merge request's state from GitLab's webhook", async () => {
		const gitlab = fakeGitLab();
		const { stub, repositoryId, setup, connected } = await connectedWithSetup(gitlab);
		await stub.applySetup(setup.id, repositoryId);
		const { id } = connected.connection;
		const event = (iid: number, state: string) => ({
			object_kind: "merge_request",
			object_attributes: { iid, state, updated_at: "2026-12-19 10:00:00 UTC" },
			project: { id: 7 },
		});

		expect(await stub.gitlabDelivery(id, "wrong", event(1, "merged"))).toBe("unauthorized");
		expect(await stub.gitlabDelivery(id, connected.webhookSecret, event(9, "merged"))).toBe(
			"ignored",
		);
		expect(await stub.gitlabDelivery(id, connected.webhookSecret, event(1, "merged"))).toBe(
			"queued",
		);
		expect((await stub.getSetup(setup.id))?.applications[0]).toMatchObject({
			application: { state: "merged" },
		});
		// A merge queues a forced scan, so drift has something to compare: let it read the fake.
		await runDurableObjectAlarm(stub);
	});

	it("update the open merge request with a commit on top, never a rewrite", async () => {
		const gitlab = fakeGitLab();
		const { stub, repositoryId, setup, review, rules, pin } = await connectedWithSetup(gitlab);
		await pin(review, rules);
		await stub.applySetup(setup.id, repositoryId);
		const [branch = ""] = branchOf(gitlab);
		const first = gitlab.branches.get(branch);
		const written = Object.keys(gitlab.trees.get(first ?? "") ?? {});

		await pin(rules);
		expect(await stub.applySetup(setup.id, repositoryId)).toMatchObject({
			status: "updated",
			application: { pullNumber: 1, branch },
		});
		const body = gitlab.commits[1]?.body;
		expect(body).not.toHaveProperty("force");
		expect(body).not.toHaveProperty("start_sha");
		// The skill the setup no longer writes leaves the branch again.
		expect(body?.actions).toEqual([
			{ action: "delete", file_path: ".agents/skills/review/SKILL.md" },
		]);
		const now = Object.keys(gitlab.trees.get(gitlab.branches.get(branch) ?? "") ?? {});
		expect(now).toHaveLength(written.length - 1);
		expect(gitlab.merges.size).toBe(1);
	});

	it("leave the branch alone when someone else pushed to it", async () => {
		const gitlab = fakeGitLab();
		const { stub, repositoryId, setup, review, rules, pin } = await connectedWithSetup(gitlab);
		await stub.applySetup(setup.id, repositoryId);
		const [branch = ""] = branchOf(gitlab);
		const theirs = gitlab.commit(branch, { "theirs.md": "mine\n" });
		await pin(review, rules);
		expect(await stub.applySetup(setup.id, repositoryId)).toMatchObject({
			status: "refused",
			message: expect.stringContaining("Someone else pushed"),
		});
		expect(gitlab.branches.get(branch)).toBe(theirs);
	});

	it.each(["refused", "lost"])(
		"reuse the branch and merge request after an answer was %s",
		async (fault) => {
			const gitlab = fakeGitLab();
			const { stub, repositoryId, setup } = await connectedWithSetup(gitlab);
			if (fault === "lost") gitlab.faults.loseMerge = true;
			else gitlab.faults.refuseMerge = "Try later";
			expect(await stub.applySetup(setup.id, repositoryId)).toMatchObject({ status: "refused" });

			gitlab.faults.loseMerge = false;
			gitlab.faults.refuseMerge = null;
			expect(await stub.applySetup(setup.id, repositoryId)).toMatchObject({
				status: "opened",
				application: { pullNumber: 1 },
			});
			expect(branchOf(gitlab)).toHaveLength(1);
			expect(gitlab.commits).toHaveLength(1);
			expect(gitlab.merges.size).toBe(1);
		},
	);

	it("reuse the branch a closed merge request left behind", async () => {
		const gitlab = fakeGitLab();
		const { stub, repositoryId, setup, review, rules, pin } = await connectedWithSetup(gitlab);
		await stub.applySetup(setup.id, repositoryId);
		Object.assign(gitlab.merges.get(1) ?? {}, { state: "closed" });
		await pin(review, rules);
		expect(await stub.applySetup(setup.id, repositoryId)).toMatchObject({
			status: "opened",
			application: { pullNumber: 2 },
		});
		expect(branchOf(gitlab)).toHaveLength(1);
		expect(gitlab.commits[1]?.body).not.toHaveProperty("start_sha");
	});

	it("do not write a branch of that name that holds something else", async () => {
		const gitlab = fakeGitLab();
		const { stub, repositoryId, setup } = await connectedWithSetup(gitlab);
		gitlab.faults.refuseMerge = "Try later";
		await stub.applySetup(setup.id, repositoryId);
		const [branch = ""] = branchOf(gitlab);
		const theirs = gitlab.commit(branch, { "theirs.md": "mine\n" });
		gitlab.faults.refuseMerge = null;

		expect(await stub.applySetup(setup.id, repositoryId)).toMatchObject({
			status: "refused",
			message: expect.stringContaining(`already has a branch ${branch}`),
		});
		expect(gitlab.branches.get(branch)).toBe(theirs);
		expect(gitlab.merges.size).toBe(0);
	});

	it("never show or log the token, also when GitLab repeats it", async () => {
		const gitlab = fakeGitLab();
		const { stub, repositoryId, setup } = await connectedWithSetup(gitlab);
		const logged = vi.spyOn(console, "error");
		gitlab.faults.refuseMerge = `bad header ${TOKEN}`;
		const outcome = await stub.applySetup(setup.id, repositoryId);
		expect(outcome).toEqual({
			status: "refused",
			message: "GitLab refused the change: bad header [token]",
		});
		expect(JSON.stringify(logged.mock.calls)).not.toContain(TOKEN);
	});

	it("are refused, in words, with a token that can only read", async () => {
		const gitlab = fakeGitLab({ readOnly: true });
		const { stub, repositoryId, setup } = await connectedWithSetup(gitlab);
		expect(await stub.applySetup(setup.id, repositoryId)).toEqual({
			status: "refused",
			message:
				"The token cannot write here. Applying a setup needs the api scope and at least the Developer role",
		});
		expect((await stub.getSetup(setup.id))?.applications).toEqual([]);
	});
});
