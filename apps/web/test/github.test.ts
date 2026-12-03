import type { Repository } from "@gateweave/agents-model";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import {
	type FakeFile,
	FakeGitHub,
	type FakePull,
	type FakeRepository,
	gitBlobId,
	headOf,
} from "./fake-github";

const origin = "https://agents.test";
const github = new FakeGitHub();

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin, { github });
});

afterAll(async () => {
	await agents?.dispose();
});

/** The cookies a response sets, as a request would send them back. */
function cookies(response: Response) {
	return response.headers
		.getSetCookie()
		.map((header) => header.split(";")[0])
		.join("; ");
}

function location(response: Response) {
	expect(response.status).toBe(302);
	return response.headers.get("location") ?? "";
}

/**
 * Walks the connect flow as a browser would: install on GitHub, come back to the setup URL with
 * `installationId`, approve the app as `login`, and land on the callback. Returns where the
 * callback sends them.
 */
async function connect(cookie: string, slug: string, installationId: string, login: string) {
	const install = new URL(
		location(
			await agents.fetch(`${origin}/api/github/install?workspace=${slug}`, { headers: { cookie } }),
		),
	);
	expect(install.origin + install.pathname).toBe(
		`https://github.com/apps/${github.slug}/installations/new`,
	);

	const setup = new URL(`${origin}/api/github/setup`);
	setup.searchParams.set("installation_id", installationId);
	setup.searchParams.set("setup_action", "install");
	setup.searchParams.set("state", install.searchParams.get("state") ?? "");
	const setupResponse = await agents.fetch(setup, { headers: { cookie } });
	const callback = github.authorize(location(setupResponse), login);

	return location(
		await agents.fetch(callback, {
			headers: { cookie: `${cookie}; ${cookies(setupResponse)}` },
		}),
	);
}

async function linkedInstallations(workspaceId: string) {
	const { results } = await agents.db
		.prepare("SELECT id, account_login FROM github_installation WHERE workspace_id = ?")
		.bind(workspaceId)
		.all();
	return results;
}

async function repositoryNames(workspaceId: string) {
	const repositories = await (await agents.registry(workspaceId)).listRepositories();
	return repositories.map((repository) => `${repository.owner}/${repository.name}`).sort();
}

async function deliver(event: string, payload: unknown, signature?: string) {
	const body = JSON.stringify(payload);
	return agents.fetch(`${origin}/api/github/webhooks`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-github-event": event,
			"x-hub-signature-256": signature ?? github.sign(body),
		},
		body,
	});
}

/** Waits until the workspace has `count` repositories, each scanned once and none waiting. */
async function scansDone(workspaceId: string, count: number) {
	const registry = await agents.registry(workspaceId);
	await vi.waitFor(
		async () => {
			const repositories = await registry.listRepositories();
			expect(repositories).toHaveLength(count);
			for (const repository of repositories) {
				expect(repository.scanPending).toBe(false);
				expect(repository.scannedAt ?? repository.scanError).not.toBeNull();
			}
		},
		{ timeout: 10_000, interval: 50 },
	);
}

/** Waits until the workspace's only repository has been scanned at `commit`. */
async function scannedAt(workspaceId: string, commit: string) {
	const registry = await agents.registry(workspaceId);
	let found: Repository | undefined;
	await vi.waitFor(
		async () => {
			[found] = await registry.listRepositories();
			expect(found?.scannedCommit).toBe(commit);
		},
		{ timeout: 10_000, interval: 50 },
	);
	if (!found) throw new Error("No repository");
	return (await registry.getRepository(found.id)) ?? undefined;
}

async function connected(installationId: string, repository: FakeRepository) {
	github.installations.set(installationId, {
		account: { login: repository.owner, type: "User" },
		repositories: [repository],
	});
	// The installation is on the person's own account.
	github.people.set(repository.owner, new Set([installationId]));
	const { headers } = await signUp(agents, origin, repository.owner);
	const workspaceId = await createWorkspace(agents, origin, headers, repository.owner);
	expect(
		await connect(headers.cookie, repository.owner, installationId, repository.owner),
	).toContain("github=connected");
	return { workspaceId, cookie: headers.cookie };
}

function push(installationId: string, repository: FakeRepository, branch = "main") {
	return deliver("push", {
		ref: `refs/heads/${branch}`,
		after: headOf(repository),
		repository: { id: repository.id, default_branch: repository.defaultBranch ?? "main" },
		installation: { id: Number(installationId) },
	});
}

describe("connecting GitHub", () => {
	it("links an organization's installation for an admin of it, and lists its repositories", async () => {
		github.installations.set("501", {
			account: { login: "acme-org", type: "Organization" },
			repositories: [
				{ id: 11, name: "site", owner: "acme-org" },
				{ id: 12, name: "api", owner: "acme-org", defaultBranch: "trunk" },
			],
		});
		github.people.set("ada-gh", new Set(["501"]));
		github.join("acme-org", "ada-gh", "admin");
		const { headers } = await signUp(agents, origin, "ada");
		const workspaceId = await createWorkspace(agents, origin, headers, "acme");

		expect(await connect(headers.cookie, "acme", "501", "ada-gh")).toBe(
			"/acme/settings/github?github=connected",
		);
		expect(await linkedInstallations(workspaceId)).toEqual([
			{ id: "501", account_login: "acme-org" },
		]);
		const repositories = await (await agents.registry(workspaceId)).listRepositories();
		expect(
			repositories.map(({ name, defaultBranch, installationId }) => ({
				name,
				defaultBranch,
				installationId,
			})),
		).toEqual(
			expect.arrayContaining([
				{ name: "site", defaultBranch: "main", installationId: "501" },
				{ name: "api", defaultBranch: "trunk", installationId: "501" },
			]),
		);

		const page = await agents.fetch(`${origin}/acme/settings/github`, {
			headers: { cookie: headers.cookie },
		});
		expect(await page.text()).toContain("acme-org");
	});

	it("refuses an installation id the person cannot reach on GitHub", async () => {
		// Anyone can call the setup URL with any installation's id.
		github.installations.set("502", {
			account: { login: "victim", type: "User" },
			repositories: [{ id: 21, name: "secrets", owner: "victim" }],
		});
		github.people.set("mallory-gh", new Set());
		const { headers } = await signUp(agents, origin, "mallory");
		const workspaceId = await createWorkspace(agents, origin, headers, "heist");

		expect(await connect(headers.cookie, "heist", "502", "mallory-gh")).toBe(
			"/heist/settings/github?github=denied",
		);
		expect(await linkedInstallations(workspaceId)).toEqual([]);
		expect(await repositoryNames(workspaceId)).toEqual([]);
	});

	it("keeps an installation in the workspace that linked it first", async () => {
		github.installations.set("503", {
			account: { login: "shared", type: "Organization" },
			repositories: [{ id: 31, name: "tools", owner: "shared" }],
		});
		github.people.set("grace-gh", new Set(["503"]));
		github.join("shared", "grace-gh", "admin");
		const { headers } = await signUp(agents, origin, "grace");
		const first = await createWorkspace(agents, origin, headers, "first");
		const second = await createWorkspace(agents, origin, headers, "second");

		expect(await connect(headers.cookie, "first", "503", "grace-gh")).toContain("github=connected");
		expect(await connect(headers.cookie, "second", "503", "grace-gh")).toBe(
			"/second/settings/github?github=taken",
		);
		expect(await repositoryNames(first)).toEqual(["shared/tools"]);
		expect(await repositoryNames(second)).toEqual([]);
	});

	it("refuses an organization's installation to a collaborator who can only read one repository", async () => {
		// GitHub lists an installation for anyone with access to one of its repositories.
		github.installations.set("505", {
			account: { login: "bigco", type: "Organization" },
			repositories: [
				{ id: 51, name: "public-docs", owner: "bigco", private: false },
				{ id: 52, name: "payroll", owner: "bigco" },
			],
		});
		github.people.set("rita-gh", new Set(["505"]));
		const { headers } = await signUp(agents, origin, "rita");
		const workspaceId = await createWorkspace(agents, origin, headers, "outside");

		expect(await connect(headers.cookie, "outside", "505", "rita-gh")).toBe(
			"/outside/settings/github?github=denied",
		);
		expect(await linkedInstallations(workspaceId)).toEqual([]);
		expect(await repositoryNames(workspaceId)).toEqual([]);

		// Refused, it stays free for the organization's own admins to link.
		github.people.set("boss-gh", new Set(["505"]));
		github.join("bigco", "boss-gh", "admin");
		const boss = await signUp(agents, origin, "boss");
		const theirs = await createWorkspace(agents, origin, boss.headers, "bigco");
		expect(await connect(boss.headers.cookie, "bigco", "505", "boss-gh")).toBe(
			"/bigco/settings/github?github=connected",
		);
		expect(await linkedInstallations(theirs)).toEqual([{ id: "505", account_login: "bigco" }]);
	});

	it("refuses an organization's installation to members who are not active admins", async () => {
		github.installations.set("506", {
			account: { login: "midco", type: "Organization" },
			repositories: [{ id: 61, name: "core", owner: "midco" }],
		});
		for (const [login, role, state] of [
			["mia-gh", "member", "active"],
			["bill-gh", "billing_manager", "active"],
			["pete-gh", "admin", "pending"],
		] as const) {
			github.people.set(login, new Set(["506"]));
			github.join("midco", login, role, state);
			const { headers } = await signUp(agents, origin, login.replace(/-gh$/, ""));
			const slug = `midco-${login.replace(/-gh$/, "")}`;
			const workspaceId = await createWorkspace(agents, origin, headers, slug);

			expect(await connect(headers.cookie, slug, "506", login)).toBe(
				`/${slug}/settings/github?github=denied`,
			);
			expect(await linkedInstallations(workspaceId)).toEqual([]);
			expect(await repositoryNames(workspaceId)).toEqual([]);
		}
	});

	it("links an installation on a personal account for its owner, and only for them", async () => {
		github.installations.set("507", {
			account: { login: "linus", type: "User" },
			repositories: [{ id: 71, name: "kernel", owner: "linus" }],
		});
		// A collaborator on one of linus's repositories sees the installation too.
		github.people.set("greg-gh", new Set(["507"]));
		const greg = await signUp(agents, origin, "greg");
		const gregs = await createWorkspace(agents, origin, greg.headers, "gregs");
		expect(await connect(greg.headers.cookie, "gregs", "507", "greg-gh")).toBe(
			"/gregs/settings/github?github=denied",
		);
		expect(await linkedInstallations(gregs)).toEqual([]);

		github.people.set("linus", new Set(["507"]));
		const linus = await signUp(agents, origin, "linus");
		const workspaceId = await createWorkspace(agents, origin, linus.headers, "linus");
		expect(await connect(linus.headers.cookie, "linus", "507", "linus")).toBe(
			"/linus/settings/github?github=connected",
		);
		expect(await linkedInstallations(workspaceId)).toEqual([{ id: "507", account_login: "linus" }]);
		expect(await repositoryNames(workspaceId)).toEqual(["linus/kernel"]);
	});

	it("lets only admins start it", async () => {
		const owner = await signUp(agents, origin, "olga");
		const workspaceId = await createWorkspace(agents, origin, owner.headers, "guarded");
		const member = await signUp(agents, origin, "mike");
		await agents.db
			.prepare(
				"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
			)
			.bind(crypto.randomUUID(), workspaceId, member.userId, Date.now())
			.run();

		const response = await agents.fetch(`${origin}/api/github/install?workspace=guarded`, {
			headers: { cookie: member.headers.cookie },
		});
		expect(location(response)).toBe("/guarded/settings/github?github=forbidden");

		const outsider = await signUp(agents, origin, "otto");
		const hidden = await agents.fetch(`${origin}/api/github/install?workspace=guarded`, {
			headers: { cookie: outsider.headers.cookie },
		});
		expect(hidden.status).toBe(404);
	});
});

describe("GitHub webhooks", () => {
	it("refuses deliveries without the app's signature", async () => {
		const response = await deliver("installation", { action: "deleted" }, "sha256=00");
		expect(response.status).toBe(401);
	});

	it("acknowledges deliveries for installations no workspace linked", async () => {
		const response = await deliver("installation", {
			action: "created",
			installation: { id: 999 },
		});
		expect(response.status).toBe(202);
	});

	it("follows the repositories an installation reaches, until it is uninstalled", async () => {
		github.installations.set("504", {
			account: { login: "hopper", type: "User" },
			repositories: [
				{ id: 41, name: "cobol", owner: "hopper" },
				{ id: 42, name: "flowmatic", owner: "hopper" },
			],
		});
		github.people.set("hopper", new Set(["504"]));
		const { headers } = await signUp(agents, origin, "hopper");
		const workspaceId = await createWorkspace(agents, origin, headers, "navy");
		expect(await connect(headers.cookie, "navy", "504", "hopper")).toContain("github=connected");
		// The scans the connection started finish first. One still running when the installation
		// stops reaching its repository would fail, and rightly log it.
		await scansDone(workspaceId, 2);

		const installation = github.installations.get("504");
		if (!installation) throw new Error("The installation is gone");
		installation.repositories = [
			{ id: 41, name: "cobol", owner: "hopper" },
			{ id: 43, name: "a0", owner: "hopper" },
		];
		const changed = await deliver("installation_repositories", {
			action: "added",
			installation: { id: 504 },
		});
		expect(changed.status).toBe(204);
		expect(await repositoryNames(workspaceId)).toEqual(["hopper/a0", "hopper/cobol"]);
		await scansDone(workspaceId, 2);

		const removed = await deliver("installation", { action: "deleted", installation: { id: 504 } });
		expect(removed.status).toBe(204);
		expect(await linkedInstallations(workspaceId)).toEqual([]);
		expect(await repositoryNames(workspaceId)).toEqual([]);
		expect(agents.logs.filter((log) => log.level === "error")).toEqual([]);
	});

	it("records a signed human changes-requested review once, and nothing else", async () => {
		const repository = { id: 77, name: "lattice", owner: "sophie-germain" };
		github.installations.set("527", {
			account: { login: "sophie-germain", type: "User" },
			repositories: [repository],
		});
		github.people.set("sophie-germain", new Set(["527"]));
		const { headers } = await signUp(agents, origin, "sophie-germain");
		const workspaceId = await createWorkspace(agents, origin, headers, "primes");
		expect(await connect(headers.cookie, "primes", "527", "sophie-germain")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);

		const commit = "3".repeat(40);
		const delivery = (
			over: Record<string, unknown> = {},
			review: Record<string, unknown> = {},
		) => ({
			action: "submitted",
			installation: { id: 527 },
			repository: { id: 77 },
			pull_request: { number: 5, state: "open" },
			review: {
				id: 88_001,
				commit_id: commit,
				state: "changes_requested",
				user: { id: 41_207, type: "User" },
				...review,
			},
			...over,
		});

		// A submitted human changes-requested review on the workspace's own repository is recorded.
		expect((await deliver("pull_request_review", delivery())).status).toBe(204);
		// Its duplicate delivery is idempotent: nothing is recorded twice.
		expect((await deliver("pull_request_review", delivery())).status).toBe(202);
		// A bot's review, another state, another action and a malformed commit leave nothing.
		expect(
			(await deliver("pull_request_review", delivery({}, { user: { id: 42, type: "Bot" } })))
				.status,
		).toBe(202);
		// A missing or non-User type is no human actor and leaves nothing either.
		expect((await deliver("pull_request_review", delivery({}, { user: { id: 42 } }))).status).toBe(
			202,
		);
		expect(
			(
				await deliver(
					"pull_request_review",
					delivery({}, { user: { id: 42, type: "Organization" } }),
				)
			).status,
		).toBe(202);
		expect(
			(await deliver("pull_request_review", delivery({}, { user: { id: 42, type: "Mannequin" } })))
				.status,
		).toBe(202);
		expect(
			(await deliver("pull_request_review", delivery({}, { state: "commented" }))).status,
		).toBe(202);
		expect((await deliver("pull_request_review", delivery({ action: "edited" }))).status).toBe(202);
		// Malformed provider ids drop at the boundary instead of failing downstream.
		expect((await deliver("pull_request_review", delivery({}, { id: "abc" }))).status).toBe(202);
		expect((await deliver("pull_request_review", delivery({}, { id: "0" }))).status).toBe(202);
		expect((await deliver("pull_request_review", delivery({}, { id: "007" }))).status).toBe(202);
		expect(
			(await deliver("pull_request_review", delivery({}, { user: { id: "x!", type: "User" } })))
				.status,
		).toBe(202);
		expect(
			(await deliver("pull_request_review", delivery({}, { commit_id: "not-hex" }))).status,
		).toBe(202);
		// Another review on the same pull request is its own receipt.
		expect((await deliver("pull_request_review", delivery({}, { id: 88_002 }))).status).toBe(204);
		// A bad signature records nothing.
		expect((await deliver("pull_request_review", delivery(), "sha256=deadbeef")).status).toBe(401);
	});

	it("restores drafts only for live pull request heads that still need evidence", async () => {
		const repository = { id: 54, name: "algebra", owner: "shannon" };
		github.installations.set("515", {
			account: { login: "shannon", type: "User" },
			repositories: [repository],
		});
		github.people.set("shannon", new Set(["515"]));
		const { headers } = await signUp(agents, origin, "shannon");
		const workspaceId = await createWorkspace(agents, origin, headers, "rings");
		expect(await connect(headers.cookie, "rings", "515", "shannon")).toContain("github=connected");
		await scansDone(workspaceId, 1);

		const head = "1".repeat(40);
		const updated = "2".repeat(40);
		const branch = "gateweave/rings";
		const branches = new Map([[branch, head]]);
		github.branches.set("shannon/algebra", branches);
		const pending = {
			number: 1,
			title: "Repair the test",
			body: "Work recorded for review.",
			head: branch,
			base: "main",
			state: "open" as const,
			merged: false,
			draft: false,
		};
		github.pulls.set("shannon/algebra", [pending, { ...pending, number: 2 }]);
		const registry = await agents.registry(workspaceId);
		await registry.recordPullRequestEvidence("54", 1, head, true);
		const payload = (number: number, sha: string) => ({
			action: "ready_for_review",
			installation: { id: 515 },
			repository: { id: 54 },
			pull_request: {
				number,
				state: "open",
				draft: false,
				head: { sha },
			},
		});

		const before = github.draftConversions.length;
		expect((await deliver("pull_request", payload(2, head))).status).toBe(202);
		branches.set(branch, updated);
		expect((await deliver("pull_request", payload(1, head))).status).toBe(202);
		expect(github.draftConversions).toHaveLength(before);

		branches.set(branch, head);
		expect((await deliver("pull_request", payload(1, head))).status).toBe(204);
		expect(github.draftConversions.slice(before)).toEqual(["PR_54_1"]);
		expect(pending.draft).toBe(true);
		expect((await deliver("pull_request", payload(1, head))).status).toBe(202);

		await registry.recordPullRequestEvidence("54", 1, head, false);
		pending.draft = false;
		expect((await deliver("pull_request", payload(1, head))).status).toBe(202);
		expect(pending.draft).toBe(false);
	});

	it("writes the trusted evidence status of ordinary and unrelated pull requests", async () => {
		const repository = { id: 78, name: "proofs", owner: "noether-status" };
		const { workspaceId } = await connected("528", repository);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);
		const branch = "gateweave/123e4567-e89b-42d3-a456-426614174000";
		const head = "6".repeat(40);
		const fullName = "noether-status/proofs";
		const payload = (action: string, ref = branch, headRepository = fullName, number = 1) => ({
			action,
			installation: { id: 528 },
			repository: { id: 78, full_name: fullName },
			pull_request: {
				number,
				state: "open",
				draft: true,
				head: { sha: head, ref, repo: { full_name: headRepository } },
			},
		});
		const written = github.statuses.length;

		expect((await deliver("pull_request", payload("synchronize"))).status).toBe(204);
		expect(github.statuses.at(-1)).toMatchObject({
			commit: head,
			state: "pending",
			context: "gateweave/check-evidence",
		});

		await registry.recordPullRequestEvidence("78", 1, head, true);
		expect((await deliver("pull_request", payload("opened"))).status).toBe(204);
		expect(github.statuses.at(-1)?.state).toBe("failure");

		await registry.recordPullRequestEvidence("78", 1, head, false);
		expect((await deliver("pull_request", payload("synchronize"))).status).toBe(204);
		expect(github.statuses.at(-1)?.state).toBe("success");

		expect((await deliver("pull_request", payload("opened", "feature/human"))).status).toBe(204);
		expect(github.statuses.at(-1)).toMatchObject({
			state: "success",
			description: "No Gateweave check-edit evidence is required",
		});

		expect((await deliver("pull_request", payload("opened", branch, "someone/fork"))).status).toBe(
			204,
		);
		expect(github.statuses.at(-1)?.description).toBe(
			"No Gateweave check-edit evidence is required",
		);
		expect(github.statuses.slice(written).map((status) => status.state)).toEqual([
			"pending",
			"failure",
			"success",
			"success",
			"success",
		]);
	});

	it("evaluates the exact merge-group commit of a gated pull request", async () => {
		const repository: FakeRepository = {
			id: 79,
			name: "queues",
			owner: "codd",
			files: { "a.txt": "base\n" },
		};
		const { workspaceId } = await connected("529", repository);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);
		const branch = "gateweave/123e4567-e89b-42d3-a456-426614174001";
		const head = "7".repeat(40);
		const base = headOf(repository);
		github.branches.set("codd/queues", new Map([[branch, head]]));
		github.pulls.set("codd/queues", [
			{
				number: 1,
				title: "Change",
				body: "",
				head: branch,
				base: "main",
				state: "open",
				merged: false,
			},
		]);
		const groupHead = github.makeCommit({ "a.txt": "change\n" }, [base, head]);
		github.branches.get("codd/queues")?.set(`gh-readonly-queue/main/pr-1-${base}`, groupHead);
		const event = (
			headRef = `refs/heads/gh-readonly-queue/main/pr-1-${base}`,
			sha = groupHead,
		) => ({
			action: "checks_requested",
			installation: { id: 529 },
			repository: { id: 79, full_name: "codd/queues" },
			merge_group: {
				base_sha: base,
				base_ref: "refs/heads/main",
				head_sha: sha,
				head_ref: headRef,
			},
		});

		expect((await deliver("merge_group", event())).status).toBe(204);
		expect(github.statuses.at(-1)).toMatchObject({
			commit: groupHead,
			state: "pending",
			context: "gateweave/check-evidence",
		});

		await registry.recordPullRequestEvidence("79", 1, head, true);
		expect((await deliver("merge_group", event())).status).toBe(204);
		expect(github.statuses.at(-1)?.state).toBe("failure");

		await registry.recordPullRequestEvidence("79", 1, head, false);
		expect((await deliver("merge_group", event())).status).toBe(204);
		expect(github.statuses.at(-1)?.state).toBe("success");

		const wrongShape = github.makeCommit({ "a.txt": "change\n" }, [base]);
		expect((await deliver("merge_group", event(undefined, wrongShape))).status).toBe(204);
		expect(github.statuses.at(-1)).toMatchObject({ commit: wrongShape, state: "error" });

		expect(
			(await deliver("merge_group", event("refs/heads/gh-readonly-queue/main/unexpected"))).status,
		).toBe(204);
		expect(github.statuses.at(-1)?.state).toBe("error");
	});

	it("qualifies an ordinary merge group before writing an advisory success", async () => {
		const repository: FakeRepository = {
			id: 80,
			name: "ordinary-queue",
			owner: "agt254queue",
			files: { "a.txt": "base\n" },
		};
		const { workspaceId } = await connected("530", repository);
		await scansDone(workspaceId, 1);
		const key = "agt254queue/ordinary-queue";
		const base = headOf(repository);
		const head = "8".repeat(40);
		const branch = "feature/human";
		const queue = `gh-readonly-queue/main/pr-1-${base}`;
		const groupHead = github.makeCommit({ "a.txt": "change\n" }, [base, head]);
		const branches = new Map([
			[branch, head],
			[queue, groupHead],
		]);
		github.branches.set(key, branches);
		const pull: FakePull = {
			number: 1,
			title: "Change",
			body: "",
			head: branch,
			base: "main",
			state: "open",
			merged: false,
			draft: false,
		};
		github.pulls.set(key, [pull]);
		const group = {
			base_sha: base,
			base_ref: "refs/heads/main",
			head_sha: groupHead,
			head_ref: `refs/heads/${queue}`,
		};
		const send = async (changes: Partial<typeof group> = {}) => {
			const response = await deliver("merge_group", {
				action: "checks_requested",
				installation: { id: 530 },
				repository: { id: 80, full_name: key },
				merge_group: { ...group, ...changes },
			});
			expect(response.status).toBe(204);
			return github.statuses.at(-1);
		};
		const expectError = async (changes: Partial<typeof group> = {}) => {
			expect(await send(changes)).toMatchObject({
				commit: changes.head_sha ?? groupHead,
				state: "error",
			});
		};

		expect(await send()).toMatchObject({
			commit: groupHead,
			state: "success",
			description: "No Gateweave check-edit evidence is required",
		});
		await expectError({ base_ref: "" });
		await expectError({ base_ref: undefined });
		await expectError({ base_ref: "refs/heads/other" });
		await expectError({ head_ref: `refs/heads/gh-readonly-queue/other/pr-1-${base}` });
		await expectError({ head_ref: `refs/heads/${queue}-extra` });
		pull.state = "closed";
		await expectError();
		pull.state = "open";
		pull.draft = true;
		await expectError();
		pull.draft = false;
		pull.base = "other";
		await expectError();
		pull.base = "main";
		github.pulls.set(key, []);
		await expectError();
		github.pulls.set(key, [pull]);
		repository.files = { "a.txt": "moved base\n" };
		await expectError();
		repository.files = { "a.txt": "base\n" };
		branches.set(queue, "9".repeat(40));
		await expectError();
		branches.set(queue, groupHead);
		branches.set(branch, "9".repeat(40));
		await expectError();
		branches.set(branch, head);
		const oneParent = github.makeCommit({ "a.txt": "one\n" }, [base]);
		branches.set(queue, oneParent);
		await expectError({ head_sha: oneParent });
		const manyParents = github.makeCommit({ "a.txt": "many\n" }, [base, head, head]);
		branches.set(queue, manyParents);
		await expectError({ head_sha: manyParents });
		const duplicateParents = github.makeCommit({ "a.txt": "duplicate\n" }, [base, base]);
		branches.set(queue, duplicateParents);
		await expectError({ head_sha: duplicateParents });
		branches.set(queue, "a".repeat(40));
		await expectError({ head_sha: "a".repeat(40) });
		branches.delete(queue);
		await expectError();
	});

	it("keeps evidence for each head until a pull request merges", async () => {
		const repository = { id: 55, name: "lattice", owner: "grassmann" };
		github.installations.set("516", {
			account: { login: "grassmann", type: "User" },
			repositories: [repository],
		});
		github.people.set("grassmann", new Set(["516"]));
		const { headers } = await signUp(agents, origin, "grassmann");
		const workspaceId = await createWorkspace(agents, origin, headers, "fields");
		expect(await connect(headers.cookie, "fields", "516", "grassmann")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);

		const registry = await agents.registry(workspaceId);
		const first = "3".repeat(40);
		const replaced = "4".repeat(40);
		const other = "5".repeat(40);
		await registry.recordPullRequestEvidence("55", 1, first, true);
		expect(await registry.pullRequestNeedingEvidence("55", 1, first)).not.toBeNull();

		// The Registry keeps evidence even if a different head arrives later.
		await registry.recordPullRequestEvidence("55", 1, replaced, true);
		expect(await registry.pullRequestNeedingEvidence("55", 1, first)).not.toBeNull();
		expect(await registry.pullRequestNeedingEvidence("55", 1, replaced)).not.toBeNull();

		// Another pull request's key is its own, even when the first one closes.
		await registry.recordPullRequestEvidence("55", 2, other, true);
		const closing = (number: number, sha: string, merged: boolean) => ({
			action: "closed",
			installation: { id: 516 },
			repository: { id: 55 },
			pull_request: { number, state: "closed", merged, draft: false, head: { sha } },
		});
		// A plain close keeps the evidence: the pull request can reopen, and its head is then
		// current again with nothing left to rebuild what the close would have dropped.
		expect((await deliver("pull_request", closing(1, replaced, false))).status).toBe(202);
		expect(await registry.pullRequestNeedingEvidence("55", 1, replaced)).not.toBeNull();
		expect(await registry.pullRequestNeedingEvidence("55", 2, other)).not.toBeNull();

		// Reopening leaves it in place, exactly where the comparison expects it.
		const reopening = (number: number, sha: string) => ({
			action: "reopened",
			installation: { id: 516 },
			repository: { id: 55 },
			pull_request: { number, state: "open", merged: false, draft: false, head: { sha } },
		});
		expect((await deliver("pull_request", reopening(1, replaced))).status).toBe(202);
		expect(await registry.pullRequestNeedingEvidence("55", 1, replaced)).not.toBeNull();

		// Only a merge retires the keys for good.
		expect((await deliver("pull_request", closing(2, other, true))).status).toBe(202);
		expect(await registry.pullRequestNeedingEvidence("55", 2, other)).toBeNull();
		await registry.recordPullRequestEvidence("55", 2, other, true);
		expect(await registry.pullRequestNeedingEvidence("55", 2, other)).toBeNull();
	});
});

describe("scanning", () => {
	it("finds the agents of a connected repository, and reads again what a push changes", async () => {
		const skill = "---\nname: review\ndescription: Reviews a change.\n---\nReview it.\n";
		const repository: FakeRepository = {
			id: 61,
			owner: "lovelace",
			name: "engine",
			files: {
				"CLAUDE.md": "Be brief.\n",
				".claude/skills/review/SKILL.md": skill,
				"src/index.ts": "export {};\n",
			},
		};
		const { workspaceId } = await connected("601", repository);

		const first = await scannedAt(workspaceId, headOf(repository));
		expect(first?.agents.map((agent) => `${agent.runtime}:${agent.key}`)).toEqual([
			"claude-code:main",
		]);
		expect(first?.assets.map((asset) => asset.key).sort()).toEqual([
			".claude/skills/review",
			"CLAUDE.md",
		]);
		// Only the files an adapter reads are downloaded.
		expect(github.blobRequests).not.toContain(gitBlobId("export {};\n"));

		const asked = github.blobRequests.length;
		repository.files = { ...repository.files, "CLAUDE.md": "Be briefer.\n" };
		expect((await push("601", repository)).status).toBe(204);
		const second = await scannedAt(workspaceId, headOf(repository));
		const claudeMd = second?.assets.find((asset) => asset.key === "CLAUDE.md");
		expect(claudeMd?.version).toBe(2);
		// The skill is unchanged and the registry has its text, so only CLAUDE.md is downloaded.
		expect(github.blobRequests.slice(asked)).toEqual([gitBlobId("Be briefer.\n")]);

		// Pushes to other branches are not scanned.
		expect((await push("601", repository, "feature")).status).toBe(202);
	});

	it("reads a CLAUDE.md that is a symlink as the file it points to", async () => {
		const repository: FakeRepository = {
			id: 62,
			owner: "hamilton",
			name: "apollo",
			files: { "AGENTS.md": "Shared rules.\n", "CLAUDE.md": { symlink: "AGENTS.md" } },
		};
		const { workspaceId } = await connected("602", repository);

		const detail = await scannedAt(workspaceId, headOf(repository));
		const claudeMd = detail?.assets.find((asset) => asset.key === "CLAUDE.md");
		const version = await (await agents.registry(workspaceId)).getAssetVersion(claudeMd?.id ?? "");
		expect(version?.files).toEqual([
			{
				path: "CLAUDE.md",
				blob: gitBlobId("Shared rules.\n"),
				size: 14,
				content: "Shared rules.\n",
			},
		]);
		expect(detail?.repository.problems).toEqual([]);
	});

	it("records why a scan failed, and keeps what the last one found", async () => {
		const repository: FakeRepository = {
			id: 63,
			owner: "liskov",
			name: "clu",
			files: { "AGENTS.md": "Rules.\n" },
		};
		const { workspaceId } = await connected("603", repository);
		const commit = headOf(repository);
		await scannedAt(workspaceId, commit);

		github.failing.set("liskov/clu", 502);
		repository.files = { "AGENTS.md": "New rules.\n" };
		expect((await push("603", repository)).status).toBe(204);
		const registry = await agents.registry(workspaceId);
		await vi.waitFor(
			async () => {
				const [found] = await registry.listRepositories();
				expect(found?.scanError).toContain("GitHub answered 502");
				expect(found?.scannedCommit).toBe(commit);
			},
			{ timeout: 10_000, interval: 50 },
		);
		expect((await registry.overview()).assets).toBe(1);
	});

	it("reads an unchanged branch again only when asked to", async () => {
		const repository: FakeRepository = {
			id: 64,
			owner: "dijkstra",
			name: "semaphores",
			files: { "AGENTS.md": "Rules.\n" },
		};
		const { workspaceId } = await connected("604", repository);
		const first = await scannedAt(workspaceId, headOf(repository));
		const id = first?.repository.id ?? "";
		const registry = await agents.registry(workspaceId);

		// A push or a reconnect at the same commit has nothing new to read.
		expect(await registry.requestScans([id])).toBe(1);
		await vi.waitFor(
			async () => expect((await registry.getRepository(id))?.repository.scanPending).toBe(false),
			{ timeout: 10_000, interval: 50 },
		);
		expect((await registry.getRepository(id))?.repository.scannedAt).toBe(
			first?.repository.scannedAt,
		);

		// "Scan now" reads it anyway, for after the adapters learn something new.
		expect(await registry.requestScans([id], true)).toBe(1);
		await vi.waitFor(
			async () => {
				const again = (await registry.getRepository(id))?.repository;
				expect(again?.scanPending).toBe(false);
				expect(again?.scannedAt).toBeGreaterThan(first?.repository.scannedAt ?? 0);
			},
			{ timeout: 10_000, interval: 50 },
		);
	});
});

describe("applying setups", () => {
	/** A setup for Claude Code and Codex: written `AGENTS.md` text and the repository's server. */
	async function reviewersSetup(workspaceId: string, repository: FakeRepository) {
		const registry = await agents.registry(workspaceId);
		const detail = await scannedAt(workspaceId, headOf(repository));
		const server = detail?.assets.find((asset) => asset.kind === "mcp-server");
		const rules = await registry.createLibraryAsset({
			kind: "instructions",
			name: "AGENTS.md",
			text: "Be brief.\n",
		});
		const search = await registry.addToLibrary(server?.id ?? "", { name: "search" });
		const setup = await registry.createSetup({
			name: "Reviewers",
			description: null,
			runtimes: ["claude-code", "codex"],
		});
		await registry.setSetupAssets(setup.id, [
			{ assetId: rules, version: 1 },
			{ assetId: search, version: 1 },
		]);
		const pin = async (text: string) => {
			const version = await registry.editLibraryAsset({
				libraryAssetId: rules,
				files: [{ path: "AGENTS.md", content: text }],
			});
			await registry.setSetupAssets(setup.id, [
				{ assetId: rules, version },
				{ assetId: search, version: 1 },
			]);
		};
		return { registry, setup, repositoryId: detail?.repository.id ?? "", pin };
	}

	it("R10: opens and updates a person's setup pull request without AI disclosure", async () => {
		const mcp = `${JSON.stringify({ mcpServers: { search: { command: "search-mcp", args: ["--fast"] } } }, null, 2)}\n`;
		const codex = '# Codex settings\nmodel = "o3"\n';
		const repository: FakeRepository = {
			id: 81,
			owner: "babbage",
			name: "mill",
			files: {
				"AGENTS.md": "Old rules.\n",
				"CLAUDE.md": { symlink: "AGENTS.md" },
				".mcp.json": mcp,
				".codex/config.toml": codex,
				"src/main.ts": "export {};\n",
			},
		};
		const { workspaceId, cookie } = await connected("801", repository);
		const { registry, setup, repositoryId, pin } = await reviewersSetup(workspaceId, repository);
		const setupUrl = `${origin}/babbage/setups/${setup.id}`;
		const before = { ...repository.files };

		const opened = await registry.applySetup(setup.id, repositoryId, setupUrl);
		if (opened.status !== "opened") throw new Error(`Not opened: ${JSON.stringify(opened)}`);
		expect(opened.problems).toEqual([
			{ path: "CLAUDE.md", message: "Is a symbolic link in the repository" },
		]);
		const branch = opened.application.branch;
		expect(branch).toMatch(/^gateweave\/reviewers-[0-9a-f]{8}$/);
		// The default branch is untouched; the branch has the setup's files and every other file.
		expect(repository.files).toEqual(before);
		const files = github.filesAt(repository, branch) ?? {};
		expect(files["AGENTS.md"]).toBe("Be brief.\n");
		expect(files["CLAUDE.md"]).toEqual({ symlink: "AGENTS.md" });
		expect(files[".mcp.json"]).toBe(mcp);
		expect(files[".codex/config.toml"]).toMatch(
			/^# Codex settings\nmodel = "o3"\n\n\[mcp_servers\.search\]\n/,
		);
		expect(files["src/main.ts"]).toBe("export {};\n");
		expect(opened.application.files.map((file) => file.path)).toEqual([
			".codex/config.toml",
			".mcp.json",
			"AGENTS.md",
		]);
		const [pull] = github.pullsOf(repository);
		expect(pull).toMatchObject({ number: 1, head: branch, base: "main", state: "open" });
		expect(pull?.title).toBe("chore(agents): apply the Reviewers setup");
		expect(pull?.body).toContain(`[the setup](${setupUrl})`);
		expect(pull?.body).not.toMatch(/AI-Disclosure|an AI agent in Gateweave Agents/);
		expect(github.commitMessage(opened.application.commit)).toBe(
			"chore(agents): apply the Reviewers setup\n\nWritten by Gateweave Agents from the setup's pinned library versions.",
		);
		expect(pull?.body).toContain("- `CLAUDE.md`: Is a symbolic link in the repository");

		// Nothing new to write, so no new commit.
		const current = await registry.applySetup(setup.id, repositoryId, setupUrl);
		expect(current).toMatchObject({
			status: "current",
			application: { commit: opened.application.commit },
		});

		// A moved pin gives the open pull request a new commit.
		await pin("Be briefer.\n");
		const updated = await registry.applySetup(setup.id, repositoryId, setupUrl);
		if (updated.status !== "updated") throw new Error(JSON.stringify(updated));
		expect(github.commitMessage(updated.application.commit)).toBe(
			github.commitMessage(opened.application.commit),
		);
		expect(github.pullsOf(repository)[0]?.body).not.toMatch(
			/AI-Disclosure|an AI agent in Gateweave Agents/,
		);
		expect(github.filesAt(repository, branch)?.["AGENTS.md"]).toBe("Be briefer.\n");
		expect(github.pullsOf(repository)).toHaveLength(1);
		expect(github.pullsOf(repository)[0]?.body).toContain("| AGENTS.md | Instructions | v2 |");

		// Work someone else pushed to the branch is never replaced.
		github.pushTo(repository, branch);
		await pin("Be briefest.\n");
		expect(await registry.applySetup(setup.id, repositoryId, setupUrl)).toEqual({
			status: "refused",
			message: `Someone else pushed to ${branch}, so pull request #1 was left as it is. Merge or close it, then apply again.`,
		});

		// GitHub reports the merge.
		github.merge(repository, 1);
		const merged = await deliver("pull_request", {
			action: "closed",
			pull_request: { number: 1, state: "closed", merged: true },
			repository: { id: repository.id },
			installation: { id: 801 },
		});
		expect(merged.status).toBe(204);
		const unknown = await deliver("pull_request", {
			action: "closed",
			pull_request: { number: 99, state: "closed", merged: false },
			repository: { id: repository.id },
			installation: { id: 801 },
		});
		expect(unknown.status).toBe(202);
		const states = async () =>
			(await registry.getSetup(setup.id))?.applications.map(
				({ application }) => `#${application.pullNumber} ${application.state}`,
			);
		expect(await states()).toEqual(["#1 merged"]);

		// The merged pull request wrote "Be briefer."; the pin has moved on since.
		expect(await registry.applySetup(setup.id, repositoryId, setupUrl)).toMatchObject({
			status: "opened",
			application: { pullNumber: 2 },
		});

		// Closed on GitHub without a webhook: the next application finds out and starts over.
		github.close(repository, 2);
		await pin("Be done.\n");
		const again = await registry.applySetup(setup.id, repositoryId, setupUrl);
		expect(again.status).toBe("opened");
		expect(await states()).toEqual(["#3 open", "#2 closed", "#1 merged"]);
		// Merged without a webhook too: the repository already has every file.
		github.merge(repository, 3);
		expect((await registry.applySetup(setup.id, repositoryId, setupUrl)).status).toBe("unchanged");
		expect(await states()).toEqual(["#3 merged", "#2 closed", "#1 merged"]);

		const setupPage = await (
			await agents.fetch(`${origin}/babbage/setups/${setup.id}`, { headers: { cookie } })
		).text();
		expect(setupPage).toContain("https://github.com/babbage/mill/pull/3");
		expect(setupPage).toContain("Merged");
		const repositoryPage = await (
			await agents.fetch(`${origin}/babbage/repositories/${repositoryId}`, { headers: { cookie } })
		).text();
		expect(repositoryPage).toContain(`/babbage/setups/${setup.id}`);

		// The pull requests stay on GitHub; the registry forgets them with the setup.
		await registry.deleteSetup(setup.id);
		expect((await registry.getRepository(repositoryId))?.applications).toEqual([]);
	});

	it("shows where a repository moved away from a setup merged into it", async () => {
		const servers = (more: Record<string, unknown> = {}) =>
			`${JSON.stringify({ mcpServers: { search: { command: "search-mcp", args: ["--fast"] }, ...more } }, null, 2)}\n`;
		const repository: FakeRepository = {
			id: 83,
			owner: "noether",
			name: "algebra",
			files: { "AGENTS.md": "Old rules.\n", ".mcp.json": servers() },
		};
		const { workspaceId, cookie } = await connected("803", repository);
		const { registry, setup, repositoryId, pin } = await reviewersSetup(workspaceId, repository);
		const drift = async () =>
			(await registry.getRepository(repositoryId))?.applied.map(({ drift }) => drift);
		const listed = async () => (await registry.listRepositories())[0]?.drift;
		const merge = async (number: number) => {
			github.merge(repository, number);
			const delivered = await deliver("pull_request", {
				action: "closed",
				pull_request: { number, state: "closed", merged: true },
				repository: { id: repository.id },
				installation: { id: 803 },
			});
			expect(delivered.status).toBe(204);
		};
		/** Pushes these files to the default branch, and waits for the scan that reads them. */
		const pushed = async (files: Record<string, FakeFile>) => {
			repository.files = files;
			expect((await push("803", repository)).status).toBe(204);
			await scannedAt(workspaceId, headOf(repository));
		};

		expect((await registry.applySetup(setup.id, repositoryId)).status).toBe("opened");
		// Nothing to compare until a pull request is merged.
		expect(await drift()).toEqual([]);
		expect(await listed()).toBeNull();

		// Until a scan reads the merge, drift waits for it instead of calling every file missing.
		github.failing.set("noether/algebra", 502);
		await merge(1);
		await vi.waitFor(
			async () => expect((await registry.listRepositories())[0]?.scanError).toContain("502"),
			{ timeout: 10_000, interval: 50 },
		);
		expect(await drift()).toMatchObject([
			{ state: "unscanned", merged: { pullNumber: 1 }, open: null, files: [] },
		]);
		github.failing.delete("noether/algebra");
		const merged = { ...repository.files };
		await pushed(merged);
		expect(await drift()).toEqual([
			{
				state: "in_sync",
				merged: {
					pullNumber: 1,
					pullUrl: "https://github.com/noether/algebra/pull/1",
					mergedAt: expect.any(Number),
				},
				open: null,
				files: [],
			},
		]);
		expect(await listed()).toBe("in_sync");
		expect((await registry.getSetup(setup.id))?.applied).toMatchObject([
			{
				repository: { id: repositoryId, owner: "noether", name: "algebra" },
				drift: { state: "in_sync" },
			},
		]);

		// Another server in the shared configuration is none of the setup's business.
		const shared = servers({ docs: { command: "docs-mcp" } });
		await pushed({ ...merged, ".mcp.json": shared });
		expect((await drift())?.[0]?.state).toBe("in_sync");

		// Files edited, then deleted, in the repository.
		await pushed({ ...merged, ".mcp.json": shared, "AGENTS.md": "Our rules.\n" });
		expect((await drift())?.[0]).toMatchObject({
			state: "changed",
			files: [{ path: "AGENTS.md", state: "changed" }],
		});
		const { ".codex/config.toml": _, ...withoutCodex } = merged;
		await pushed({ ...withoutCodex, "AGENTS.md": "Our rules.\n" });
		expect((await drift())?.[0]).toMatchObject({
			state: "missing",
			files: [
				{ path: ".codex/config.toml", state: "missing" },
				{ path: "AGENTS.md", state: "changed" },
			],
		});
		expect(await listed()).toBe("missing");

		// The repository is back as the merge left it, and the setup moves on.
		await pushed(merged);
		await pin("Be briefer.\n");
		expect((await drift())?.[0]).toMatchObject({
			state: "behind",
			files: [{ path: "AGENTS.md", state: "behind" }],
		});
		const page = async (path: string) =>
			(await agents.fetch(`${origin}/noether${path}`, { headers: { cookie } })).text();
		for (const path of ["", `/repositories/${repositoryId}`, `/setups/${setup.id}`]) {
			expect(await page(path), path).toContain("Behind");
		}
		expect(await page(`/repositories/${repositoryId}`)).toContain(
			"The setup writes something else now",
		);

		// Applying again opens a pull request, and its merge queues the scan that settles drift.
		expect(await registry.applySetup(setup.id, repositoryId)).toMatchObject({
			status: "opened",
			application: { pullNumber: 2 },
		});
		expect((await drift())?.[0]).toMatchObject({
			state: "behind",
			merged: { pullNumber: 1 },
			open: { pullNumber: 2 },
		});
		await merge(2);
		await vi.waitFor(
			async () =>
				expect((await drift())?.[0]).toMatchObject({
					state: "in_sync",
					merged: { pullNumber: 2 },
					open: null,
				}),
			{ timeout: 10_000, interval: 50 },
		);
	});

	it("says what to do when the GitHub App may not write", async () => {
		const repository: FakeRepository = {
			id: 82,
			owner: "lamarr",
			name: "radio",
			files: { ".mcp.json": '{"mcpServers":{"search":{"command":"search-mcp"}}}\n' },
		};
		const { workspaceId } = await connected("802", repository);
		const { registry, setup, repositoryId } = await reviewersSetup(workspaceId, repository);
		github.readOnly.add("802");

		expect(await registry.applySetup(setup.id, repositoryId)).toMatchObject({
			status: "refused",
			message: expect.stringContaining("The GitHub App may not write to lamarr/radio."),
		});
		expect(github.branches.get("lamarr/radio")?.size ?? 0).toBe(0);
		expect((await registry.getSetup(setup.id))?.applications).toEqual([]);
	});
});

describe("registry pages", () => {
	async function page(path: string, cookie: string) {
		const response = await agents.fetch(`${origin}${path}`, { headers: { cookie } });
		expect(response.status).toBe(200);
		return response.text();
	}

	it("show members each repository, its agents and the text of what they read", async () => {
		const repository: FakeRepository = {
			id: 71,
			owner: "backus",
			name: "compiler",
			files: {
				"CLAUDE.md": "Prefer small diffs.\n",
				".claude/skills/review/SKILL.md":
					"---\nname: review\ndescription: Reviews a change.\n---\nReview it.\n",
			},
		};
		github.installations.set("701", {
			account: { login: "backus", type: "User" },
			repositories: [repository],
		});
		github.people.set("backus", new Set(["701"]));
		const { headers } = await signUp(agents, origin, "backus");
		const workspaceId = await createWorkspace(agents, origin, headers, "backus");
		await connect(headers.cookie, "backus", "701", "backus");
		const registry = await agents.registry(workspaceId);
		const detail = await vi.waitFor(
			async () => {
				const [found] = await registry.listRepositories();
				const scanned = found ? await registry.getRepository(found.id) : null;
				expect(scanned?.repository.scannedCommit).toBe(headOf(repository));
				return scanned;
			},
			{ timeout: 10_000, interval: 50 },
		);
		if (!detail) throw new Error("Not scanned");
		const { repository: scanned, assets } = detail;
		const claudeMd = assets.find((asset) => asset.key === "CLAUDE.md");
		if (!claudeMd) throw new Error("No CLAUDE.md");
		const cookie = headers.cookie;

		expect(await page("/backus", cookie)).toContain('aria-label="Uses Claude Code"');
		expect(await page("/backus/repositories", cookie)).toContain("compiler");
		const repositoryPage = await page(`/backus/repositories/${scanned.id}`, cookie);
		expect(repositoryPage).toContain("Reviews a change.");
		expect(repositoryPage).toContain(`/backus/assets/${claudeMd.id}`);
		expect(await page("/backus/agents", cookie)).toContain(`/backus/repositories/${scanned.id}`);
		expect(await page(`/backus/assets/${claudeMd.id}`, cookie)).toContain("Prefer small diffs.");

		// Earlier versions stay readable after a push changes the file.
		repository.files = { ...repository.files, "CLAUDE.md": "Prefer smaller diffs.\n" };
		await deliver("push", {
			ref: "refs/heads/main",
			after: headOf(repository),
			repository: { id: repository.id, default_branch: "main" },
			installation: { id: 701 },
		});
		await vi.waitFor(
			async () =>
				expect((await registry.getRepository(scanned.id))?.repository.scannedCommit).toBe(
					headOf(repository),
				),
			{ timeout: 10_000, interval: 50 },
		);
		expect(await page(`/backus/assets/${claudeMd.id}`, cookie)).toContain("Prefer smaller diffs.");
		const first = await page(`/backus/assets/${claudeMd.id}?version=1`, cookie);
		expect(first).toContain("Prefer small diffs.");
		expect(first).not.toContain("Prefer smaller diffs.");

		// Someone outside the workspace gets the answer a missing workspace gets.
		const { headers: eve } = await signUp(agents, origin, "eve-pages");
		for (const path of [
			`/backus/repositories/${scanned.id}`,
			`/backus/assets/${claudeMd.id}`,
			"/backus/agents",
		]) {
			const response = await agents.fetch(`${origin}${path}`, { headers: { cookie: eve.cookie } });
			expect(response.status).toBe(404);
			const html = await response.text();
			expect(html).toContain("Workspace not found");
			expect(html).not.toContain("compiler");
			expect(html).not.toContain("Prefer small");
		}
	});
});
