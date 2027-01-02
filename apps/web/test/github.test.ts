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

	it("follows an organization renamed on GitHub", async () => {
		github.installations.set("509", {
			account: { login: "oldname", type: "Organization" },
			repositories: [{ id: 95, name: "app", owner: "oldname" }],
		});
		github.people.set("emmy-gh", new Set(["509"]));
		github.join("oldname", "emmy-gh", "admin");
		const { headers } = await signUp(agents, origin, "emmy");
		const workspaceId = await createWorkspace(agents, origin, headers, "renamed");
		expect(await connect(headers.cookie, "renamed", "509", "emmy-gh")).toContain(
			"github=connected",
		);
		// A scan still running when the name changes would not find the repository.
		await scansDone(workspaceId, 1);

		github.installations.set("509", {
			account: { login: "newname", type: "Organization" },
			repositories: [{ id: 95, name: "app", owner: "newname" }],
		});
		const renamed = await deliver("installation_target", {
			action: "renamed",
			installation: { id: 509 },
		});

		expect(renamed.status).toBe(204);
		expect(await linkedInstallations(workspaceId)).toEqual([
			{ id: "509", account_login: "newname" },
		]);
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
	it("does not read a delivery larger than GitHub ever sends (SEC-141)", async () => {
		const body = "x".repeat(25 * 1024 * 1024 + 1);
		const answer = await agents.fetchLarge(`${origin}/api/github/webhooks`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-github-event": "push",
				"x-hub-signature-256": github.sign(body),
			},
			body,
		});
		expect(answer.status).toBe(413);
	});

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

	it("notes in the audit log that an installation was suspended and resumed", async () => {
		const { workspaceId } = await connected("661", {
			id: 261,
			name: "paused",
			owner: "suspendable",
		});
		const installation = { id: 661 };
		expect((await deliver("installation", { action: "suspend", installation })).status).toBe(202);
		expect((await deliver("installation", { action: "unsuspend", installation })).status).toBe(204);
		const { results } = await agents.db
			.prepare(
				"SELECT action, target_id FROM audit_event WHERE organization_id = ? AND action IN ('github.suspended', 'github.unsuspended') ORDER BY action",
			)
			.bind(workspaceId)
			.all<{ action: string; target_id: string }>();
		expect(results).toEqual([
			{ action: "github.suspended", target_id: "661" },
			{ action: "github.unsuspended", target_id: "661" },
		]);
		await scansDone(workspaceId, 1);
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

	it("keeps a newer inventory when an earlier read of the same connection arrives late", async () => {
		const installationId = 643;
		const owner = "orderedinventory";
		const { workspaceId } = await connected(String(installationId), {
			id: 197,
			name: "removed",
			owner,
		});
		await scansDone(workspaceId, 1);
		const installation = github.installations.get(String(installationId));
		if (!installation) throw new Error("The installation is gone");

		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		github.onInstallationRepositories = async () => {
			github.onInstallationRepositories = undefined;
			entered();
			await held;
		};
		const older = deliver("installation_repositories", {
			action: "added",
			installation: { id: installationId },
		});
		await waiting;
		try {
			installation.repositories = [];
			const newer = await deliver("installation_repositories", {
				action: "removed",
				installation: { id: installationId },
			});
			expect(newer.status).toBe(204);
			expect(await repositoryNames(workspaceId)).toEqual([]);
		} finally {
			release();
		}
		expect((await older).status).toBe(204);
		expect(await repositoryNames(workspaceId)).toEqual([]);
	});

	it("retires every disconnected link before a delayed inventory reaches the registry", async () => {
		const installationId = "639";
		const owner = "retiredlinks";
		github.installations.set(installationId, {
			account: { login: owner, type: "User" },
			repositories: [{ id: 189, name: "first", owner }],
		});
		github.people.set(owner, new Set([installationId]));
		const { headers } = await signUp(agents, origin, owner);
		const workspaceId = await createWorkspace(agents, origin, headers, owner);
		const registry = await agents.registry(workspaceId);
		const nonce = async () => {
			const row = await agents.db
				.prepare("SELECT connection_nonce FROM github_installation WHERE id = ?")
				.bind(installationId)
				.first<{ connection_nonce: string | null }>();
			return row?.connection_nonce ?? "";
		};
		const unlink = () => deliver("installation", { action: "deleted", installation: { id: 639 } });
		expect(await connect(headers.cookie, owner, installationId, owner)).toContain(
			"github=connected",
		);
		const first = await nonce();
		expect(first).not.toBe("");
		expect((await unlink()).status).toBe(204);
		const installation = github.installations.get(installationId);
		if (!installation) throw new Error("The installation is gone");
		installation.repositories = [{ id: 190, name: "second", owner }];
		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		github.onInstallationRepositories = async () => {
			github.onInstallationRepositories = undefined;
			entered();
			await held;
		};
		const secondConnect = connect(headers.cookie, owner, installationId, owner);
		await waiting;
		const second = await nonce();
		expect(second).not.toBe(first);
		expect((await unlink()).status).toBe(204);
		release();
		expect(await secondConnect).toContain("github=connected");
		expect(await repositoryNames(workspaceId)).toEqual([]);
		expect(
			await registry.reconcileInstallation(
				installationId,
				[
					{
						provider: "github",
						externalId: "199",
						installationId,
						owner,
						name: "stale",
						defaultBranch: "main",
						private: true,
					},
				],
				first,
			),
		).toEqual([]);
		expect(
			await registry.reconcileInstallation(
				installationId,
				[
					{
						provider: "github",
						externalId: "198",
						installationId,
						owner,
						name: "second",
						defaultBranch: "main",
						private: true,
					},
				],
				second,
			),
		).toEqual([]);
		installation.repositories = [{ id: 191, name: "current", owner }];
		expect(await connect(headers.cookie, owner, installationId, owner)).toContain(
			"github=connected",
		);
		expect(await repositoryNames(workspaceId)).toEqual([`${owner}/current`]);
		const head = "7".repeat(40);
		expect(await registry.publishEvidenceStatus("191", head)).toBe("accepted");
		await vi.waitFor(() =>
			expect(github.statuses.at(-1)).toMatchObject({
				repository: `${owner}/current`,
				commit: head,
				state: "failure",
			}),
		);
		const heldHead = "6".repeat(40);
		let statusEntered!: () => void;
		let statusRelease!: () => void;
		const statusWaiting = new Promise<void>((resolve) => {
			statusEntered = resolve;
		});
		const statusHeld = new Promise<void>((resolve) => {
			statusRelease = resolve;
		});
		github.onStatusPost = async (name, commit) => {
			if (name !== `${owner}/current` || commit !== heldHead) return;
			github.onStatusPost = undefined;
			statusEntered();
			await statusHeld;
		};
		try {
			expect(await registry.publishEvidenceStatus("191", heldHead)).toBe("accepted");
			await statusWaiting;
			let retired = false;
			const staleUnlink = registry.removeInstallation(installationId, first).then(() => {
				retired = true;
			});
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(retired).toBe(true);
			statusRelease();
			await staleUnlink;
			await vi.waitFor(() =>
				expect(github.statuses.at(-1)).toMatchObject({
					repository: `${owner}/current`,
					commit: heldHead,
					state: "failure",
				}),
			);
		} finally {
			statusRelease();
			github.onStatusPost = undefined;
		}
	});

	it("reconciles and unlinks a legacy installation with no connection nonce", async () => {
		const installationId = "640";
		const owner = "legacynonce";
		github.installations.set(installationId, {
			account: { login: owner, type: "User" },
			repositories: [{ id: 192, name: "legacy", owner }],
		});
		const { headers, userId } = await signUp(agents, origin, owner);
		const workspaceId = await createWorkspace(agents, origin, headers, owner);
		const now = Date.now();
		await agents.db
			.prepare(
				"INSERT INTO github_installation (id, workspace_id, account_login, account_type, linked_by, connection_nonce, created_at, updated_at) VALUES (?, ?, ?, 'User', ?, NULL, ?, ?)",
			)
			.bind(installationId, workspaceId, owner, userId, now, now)
			.run();
		expect(
			(await deliver("installation_repositories", { action: "added", installation: { id: 640 } }))
				.status,
		).toBe(204);
		expect(await repositoryNames(workspaceId)).toEqual([`${owner}/legacy`]);
		expect(
			(await deliver("installation", { action: "deleted", installation: { id: 640 } })).status,
		).toBe(204);
		expect(await linkedInstallations(workspaceId)).toEqual([]);
		expect(await repositoryNames(workspaceId)).toEqual([]);
	});

	it("queues a signed failed check suite on an agent's head once, and nothing else", async () => {
		const repository = { id: 78, name: "curves", owner: "maria-agnesi" };
		github.installations.set("9417", {
			account: { login: "maria-agnesi", type: "User" },
			repositories: [repository],
		});
		github.people.set("maria-agnesi", new Set(["9417"]));
		const { headers } = await signUp(agents, origin, "maria-agnesi");
		const workspaceId = await createWorkspace(agents, origin, headers, "curves");
		expect(await connect(headers.cookie, "curves", "9417", "maria-agnesi")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);

		const head = "4".repeat(40);
		const delivery = (suite: Record<string, unknown> = {}, over: object = {}) => ({
			action: "completed",
			installation: { id: 9417 },
			repository: { id: 78 },
			check_suite: {
				id: 70_001,
				head_sha: head,
				conclusion: "failure",
				pull_requests: [{ number: 5 }],
				...suite,
			},
			...over,
		});

		// No run of an agent left this head, whatever the payload's own list says.
		expect((await deliver("check_suite", delivery())).status).toBe(202);
		for (const conclusion of ["success", "neutral", "cancelled", "skipped", "stale", null]) {
			expect((await deliver("check_suite", delivery({ conclusion }))).status).toBe(202);
		}
		expect((await deliver("check_suite", delivery({}, { action: "requested" }))).status).toBe(202);
		expect((await deliver("check_suite", delivery(), "sha256=" + "0".repeat(64))).status).toBe(401);
		expect((await deliver("check_suite", delivery({}, { installation: { id: 999 } }))).status).toBe(
			202,
		);
		const registry = await agents.registry(workspaceId);
		expect(await registry.listCheckReceipts()).toEqual([]);

		// Once a run has left the head and an admin allows the repository, the delivery is queued.
		await registry.saveProviderKey({ provider: "anthropic", key: "sk-ant-api03-abcdefgh" }, "Ada");
		const agent = await registry.createAgent({
			name: "Builder",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
			sandbox: false,
		});
		const conversation = (await registry.startConversation(agent.id, "user-ada"))?.id ?? "";
		const begun = await registry.beginTurn(conversation, "Build it");
		if ("status" in begun) throw new Error(begun.message);
		await registry.recordRunPullRequest(begun.runId, {
			repository: "maria-agnesi/curves",
			number: 5,
			url: "https://github.com/maria-agnesi/curves/pull/5",
			repositoryExternalId: "78",
			head,
			branch: "gateweave/curves",
			oracle: "clean",
		});
		const [found] = await registry.listRepositories();
		const observed = await registry.checkContinuationRepository(found?.id ?? "");
		if (!observed) throw new Error("no connection");
		const { settings: _, ...binding } = observed;
		await registry.setCheckContinuation(
			binding,
			{ enabled: true, checks: [{ appId: 15368, name: "test" }], maxTurnsPerPr: 3 },
			"user-ada",
		);
		expect((await deliver("check_suite", delivery())).status).toBe(204);
		expect((await deliver("check_suite", delivery())).status).toBe(202);
		expect(await registry.listCheckReceipts()).toMatchObject([
			{ checkSuiteId: "70001", pullNumber: 5, headSha: head },
		]);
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
				submitted_at: "2026-01-02T03:04:05Z",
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
		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		github.onStatusPost = async (name) => {
			if (name !== "shannon/algebra") return;
			github.onStatusPost = undefined;
			entered();
			await held;
		};
		try {
			await registry.recordPullRequestEvidence("54", 1, head, true);
			await waiting;
			const payload = (number: number, sha: string) => ({
				action: "ready_for_review",
				installation: { id: 515 },
				repository: { id: 54 },
				pull_request: {
					number,
					state: "open",
					draft: false,
					head: { sha, ref: branch },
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
		} finally {
			release();
			github.onStatusPost = undefined;
		}
	});

	it("writes the trusted evidence status of ordinary and unrelated pull requests", async () => {
		const repository = { id: 78, name: "proofs", owner: "noether-status" };
		const { workspaceId } = await connected("528", repository);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);
		const branch = "gateweave/123e4567-e89b-42d3-a456-426614174000";
		const head = "6".repeat(40);
		const fullName = "noether-status/proofs";
		github.pulls.set(fullName, [
			{
				number: 1,
				title: "Gate",
				body: "",
				head: branch,
				headSha: head,
				base: "main",
				state: "open",
				merged: false,
				draft: true,
			},
			{
				number: 2,
				title: "Ordinary",
				body: "",
				head: "feature/human",
				headSha: head,
				base: "main",
				state: "open",
				merged: false,
			},
			{
				number: 3,
				title: "Fork",
				body: "",
				head: branch,
				headSha: head,
				headRepoId: 999,
				base: "main",
				state: "open",
				merged: false,
			},
		]);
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
		// An ordinary webhook arriving first still sees the gated draft on the same SHA.
		expect(
			(await deliver("pull_request", payload("opened", "feature/human", fullName, 2))).status,
		).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)?.state).toBe("pending");
		});
		expect((await deliver("pull_request", payload("synchronize"))).status).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)).toMatchObject({
				commit: head,
				state: "pending",
				context: "gateweave/check-evidence",
			});
		});

		await registry.recordPullRequestEvidence("78", 1, head, true);
		expect((await deliver("pull_request", payload("opened"))).status).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)?.state).toBe("failure");
		});
		expect(
			(await deliver("pull_request", payload("opened", "feature/human", fullName, 2))).status,
		).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)?.state).toBe("failure");
		});

		await registry.recordPullRequestEvidence("78", 1, head, false);
		expect((await deliver("pull_request", payload("synchronize"))).status).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)?.state).toBe("success");
		});
		const otherHead = "8".repeat(40);
		github.pulls.get(fullName)?.push({
			number: 4,
			title: "Other head",
			body: "",
			head: branch,
			headSha: otherHead,
			base: "main",
			state: "open",
			merged: false,
		});
		expect(
			(
				await deliver("pull_request", {
					...payload("opened"),
					pull_request: {
						...payload("opened").pull_request,
						number: 4,
						head: { sha: otherHead, ref: branch },
					},
				})
			).status,
		).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)).toMatchObject({ commit: otherHead, state: "pending" });
		});
		await registry.recordPullRequestEvidence("78", 4, otherHead, true);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)).toMatchObject({ commit: otherHead, state: "failure" });
		});
		expect(
			(await deliver("pull_request", payload("opened", "feature/human", fullName, 2))).status,
		).toBe(204);
		expect(github.statuses.filter((status) => status.commit === head).at(-1)?.state).toBe(
			"success",
		);

		expect((await deliver("pull_request", payload("opened", "feature/human"))).status).toBe(204);
		expect(github.statuses.filter((status) => status.commit === head).at(-1)).toMatchObject({
			state: "success",
			description: "Gateweave recorded the check-edit evidence",
		});

		expect((await deliver("pull_request", payload("opened", branch, "someone/fork"))).status).toBe(
			204,
		);
		expect(github.statuses.filter((status) => status.commit === head).at(-1)?.state).toBe(
			"success",
		);
		github.close(repository, 1);
		await deliver("pull_request", {
			...payload("closed"),
			pull_request: { ...payload("closed").pull_request, state: "closed" },
		});
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)).toMatchObject({
				commit: head,
				state: "success",
				description: "No Gateweave check-edit evidence is required",
			});
		});
	});

	it("keeps a signed open PR pending when the census omits that exact-head candidate", async () => {
		const repository = { id: 178, name: "missing", owner: "census" };
		const { workspaceId } = await connected("628", repository);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);
		const fullName = "census/missing";
		const head = "b".repeat(40);
		const branch = "gateweave/123e4567-e89b-42d3-a456-426614174000";
		github.pulls.set(
			fullName,
			[1, 2].map((number) => ({
				number,
				title: `PR ${number}`,
				body: "",
				head: branch,
				headSha: head,
				base: "main",
				state: "open" as const,
				merged: false,
			})),
		);
		await registry.recordPullRequestEvidence("178", 1, head, false);
		github.omittedOpenPulls.add(`${fullName}:2`);
		// Without an observed hint, the visible cleared PR would permit success.
		expect(await registry.publishEvidenceStatus("178", head)).toBe("accepted");
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)?.state).toBe("success");
		});
		const response = await deliver("pull_request", {
			action: "opened",
			installation: { id: 628 },
			repository: { id: 178, full_name: fullName },
			pull_request: { number: 2, state: "open", draft: true, head: { sha: head, ref: branch } },
		});
		expect(response.status).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)).toMatchObject({ commit: head, state: "pending" });
		});
		await registry.recordPullRequestEvidence("178", 1, head, true);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)).toMatchObject({ commit: head, state: "failure" });
		});
		await registry.recordPullRequestEvidence("178", 1, head, false);
		expect(
			(
				await deliver("pull_request", {
					action: "synchronize",
					installation: { id: 628 },
					repository: { id: 178, full_name: fullName },
					pull_request: { number: 2, state: "open", draft: true, head: { sha: head, ref: branch } },
				})
			).status,
		).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)).toMatchObject({ commit: head, state: "pending" });
		});
		const pendingCount = github.statuses.length;
		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		github.onOpenPullList = async (name) => {
			if (name !== fullName) return;
			github.onOpenPullList = undefined;
			entered();
			await held;
		};
		const moveToken = crypto.randomUUID();
		try {
			expect(await registry.publishEvidenceStatus("178", head, 2)).toBe("accepted");
			await waiting;
			expect(await registry.moveOut(moveToken, "eu")).toMatchObject({ busy: 1 });
			release();
			await vi.waitFor(async () =>
				expect(await registry.moveOut(moveToken, "eu")).toMatchObject({ frozen: true }),
			);
			expect(github.statuses).toHaveLength(pendingCount);
			await registry.moveThaw(moveToken);
		} finally {
			release();
			github.onOpenPullList = undefined;
		}
		github.omittedOpenPulls.delete(`${fullName}:2`);
		await registry.recordPullRequestEvidence("178", 2, head, true);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)).toMatchObject({ commit: head, state: "failure" });
		});
		expect(
			github.statuses.filter((status) => status.commit === head && status.state === "failure"),
		).toHaveLength(2);
	});

	it("invalidates a distinct old synchronize head once and ignores unusable refs", async () => {
		const repository = { id: 183, name: "old-head", owner: "censusold" };
		const { workspaceId } = await connected("633", repository);
		await scansDone(workspaceId, 1);
		const oldHead = "a".repeat(40);
		const head = "b".repeat(40);
		github.pulls.set("censusold/old-head", [
			{
				number: 1,
				title: "Reverted",
				body: "",
				head: "feature",
				headSha: oldHead,
				base: "main",
				state: "open",
				merged: false,
			},
		]);
		github.omittedOpenPulls.add("censusold/old-head:1");
		const payload = (before: string, ref: string) => ({
			action: "synchronize",
			before,
			installation: { id: 633 },
			repository: { id: 183, full_name: "censusold/old-head" },
			pull_request: { number: 1, state: "open", draft: true, head: { sha: head, ref } },
		});
		const oldCount = github.statuses.filter((status) => status.commit === oldHead).length;
		const headCount = github.statuses.filter((status) => status.commit === head).length;
		expect((await deliver("pull_request", payload(oldHead, "feature"))).status).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.filter((status) => status.commit === oldHead)).toHaveLength(
				oldCount + 1,
			);
			expect(github.statuses.filter((status) => status.commit === head)).toHaveLength(
				headCount + 1,
			);
		});
		expect(github.statuses.filter((status) => status.commit === oldHead).at(-1)?.state).toBe(
			"pending",
		);
		github.omittedOpenPulls.delete("censusold/old-head:1");
		const count = github.statuses.length;
		expect((await deliver("pull_request", payload("not-a-sha", ""))).status).toBe(202);
		expect(github.statuses).toHaveLength(count);
	});

	it("does not post the result of a census superseded while GitHub is answering", async () => {
		const repository = { id: 179, name: "race", owner: "censusrace" };
		const { workspaceId } = await connected("629", repository);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);
		const fullName = "censusrace/race";
		const head = "c".repeat(40);
		const branch = "gateweave/123e4567-e89b-42d3-a456-426614174000";
		github.pulls.set(
			fullName,
			[1, 2].map((number) => ({
				number,
				title: `PR ${number}`,
				body: "",
				head: branch,
				headSha: head,
				base: "main",
				state: "open" as const,
				merged: false,
			})),
		);
		await registry.recordPullRequestEvidence("179", 1, head, false);
		github.omittedOpenPulls.add(`${fullName}:2`);
		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		github.onOpenPullList = async (name) => {
			if (name !== fullName) return;
			github.onOpenPullList = undefined;
			entered();
			await held;
		};
		const before = github.statuses.length;
		try {
			const first = registry.publishEvidenceStatus("179", head);
			await waiting;
			expect(await registry.enqueueEvidenceStatus("179", head, 2)).toBe("accepted");
			release();
			expect(await first).toBe("accepted");
			// The first census saw only cleared PR 1. Its superseded generation cannot post success.
			expect(github.statuses.slice(before).every((status) => status.state !== "success")).toBe(
				true,
			);
			expect(await registry.publishEvidenceStatus("179", head, 2)).toBe("accepted");
			await vi.waitFor(() => {
				expect(github.statuses.at(-1)?.state).toBe("pending");
			});
		} finally {
			release();
			github.onOpenPullList = undefined;
			github.omittedOpenPulls.delete(`${fullName}:2`);
		}
	});

	it("fails a signed delivery when a frozen source cannot durably queue reconciliation", async () => {
		const repository = { id: 180, name: "moving", owner: "censusmove" };
		const { workspaceId } = await connected("630", repository);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);
		const head = "d".repeat(40);
		expect(await registry.enqueueEvidenceStatus("180", "bad", 1)).toBe("skipped");
		expect(await registry.enqueueEvidenceStatus("999", head, 1)).toBe("skipped");
		expect(await registry.moveOut(crypto.randomUUID(), "eu")).toMatchObject({ frozen: true });
		expect(await registry.enqueueEvidenceStatus("180", head, 1)).toBe("moving");
		const before = github.statuses.length;
		const response = await deliver("pull_request", {
			action: "opened",
			installation: { id: 630 },
			repository: { id: 180, full_name: "censusmove/moving" },
			pull_request: { number: 1, state: "open", draft: true, head: { sha: head, ref: "feature" } },
		});
		expect(response.status).toBe(502);
		expect(github.statuses).toHaveLength(before);
		// GitHub will not send it again by itself, so the workspace's log says it is there to send.
		const { results } = await agents.db
			.prepare(
				"SELECT target_id, detail FROM audit_event WHERE organization_id = ? AND action = 'github.deliveryFailed'",
			)
			.bind(workspaceId)
			.all<{ target_id: string; detail: string }>();
		expect(results.map((row) => [row.target_id, JSON.parse(row.detail)])).toEqual([
			["630", { delivery: null, event: "pull_request" }],
		]);
	});

	it("keeps a required status non-green when the installation cannot write statuses", async () => {
		const repository = { id: 182, name: "permission", owner: "censuspermission" };
		const { workspaceId } = await connected("632", repository);
		await scansDone(workspaceId, 1);
		const head = "f".repeat(40);
		const fullName = "censuspermission/permission";
		github.pulls.set(fullName, [
			{
				number: 1,
				title: "PR",
				body: "",
				head: "gateweave/123e4567-e89b-42d3-a456-426614174000",
				headSha: head,
				base: "main",
				state: "open",
				merged: false,
			},
		]);
		github.readOnly.add("632");
		const before = github.statuses.length;
		try {
			const response = await deliver("pull_request", {
				action: "opened",
				installation: { id: 632 },
				repository: { id: 182, full_name: fullName },
				pull_request: {
					number: 1,
					state: "open",
					draft: true,
					head: { sha: head, ref: "gateweave/123e4567-e89b-42d3-a456-426614174000" },
				},
			});
			expect(response.status).toBe(204);
			expect(github.statuses).toHaveLength(before);
		} finally {
			github.readOnly.delete("632");
		}
	});

	it("does not freeze a source while its status POST is still in flight", async () => {
		const repository = { id: 181, name: "freeze", owner: "censusfreeze" };
		const { workspaceId } = await connected("631", repository);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);
		const fullName = "censusfreeze/freeze";
		const head = "e".repeat(40);
		github.pulls.set(fullName, [
			{
				number: 1,
				title: "PR",
				body: "",
				head: "feature",
				headSha: head,
				base: "main",
				state: "open",
				merged: false,
			},
		]);
		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		github.onStatusPost = async (name) => {
			if (name !== fullName) return;
			github.onStatusPost = undefined;
			entered();
			await held;
		};
		const before = github.statuses.length;
		try {
			const sending = registry.publishEvidenceStatus("181", head, 1);
			await waiting;
			const token = crypto.randomUUID();
			expect(await registry.moveOut(token, "eu")).toMatchObject({ busy: 1 });
			release();
			expect(await sending).toBe("accepted");
			await vi.waitFor(() => expect(github.statuses.length).toBeGreaterThan(before));
			expect(await registry.moveOut(token, "eu")).toMatchObject({ frozen: true });
			const frozen = await registry.moveDigest();
			expect(await registry.moveDigest()).toEqual(frozen);
		} finally {
			release();
			github.onStatusPost = undefined;
		}
	});

	it("drops a census whose installed repository was renamed before the POST", async () => {
		const repository = { id: 184, name: "before", owner: "censusrename" };
		const { workspaceId } = await connected("634", repository);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);
		const head = "4".repeat(40);
		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		github.onOpenPullList = async (name) => {
			if (name !== "censusrename/before") return;
			github.onOpenPullList = undefined;
			entered();
			await held;
		};
		const oldRoute = () =>
			github.statuses.filter(
				(status) => status.commit === head && status.repository === "censusrename/before",
			);
		const count = oldRoute().length;
		const token = crypto.randomUUID();
		try {
			expect(await registry.publishEvidenceStatus("184", head)).toBe("accepted");
			await waiting;
			repository.name = "after";
			expect(
				(await deliver("installation_repositories", { action: "added", installation: { id: 634 } }))
					.status,
			).toBe(204);
			release();
			await vi.waitFor(async () =>
				expect(await registry.moveOut(token, "eu")).toMatchObject({ frozen: true }),
			);
			expect(oldRoute()).toHaveLength(count);
			await registry.moveThaw(token);
			await vi.waitFor(() =>
				expect(github.statuses.at(-1)).toMatchObject({
					repository: "censusrename/after",
					commit: head,
					state: "failure",
				}),
			);
		} finally {
			release();
			github.onOpenPullList = undefined;
		}
	});

	it("retires status work and acknowledgement across a repository access gap", async () => {
		const repository = { id: 188, name: "gap", owner: "censusgap" };
		const { workspaceId } = await connected("638", repository);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);
		const head = "8".repeat(40);
		const statuses = () => github.statuses.filter((status) => status.commit === head);
		expect(await registry.publishEvidenceStatus("188", head)).toBe("accepted");
		await vi.waitFor(() => expect(statuses().at(-1)?.state).toBe("failure"));
		const before = statuses().length;
		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		github.onOpenPullList = async (name) => {
			if (name !== "censusgap/gap") return;
			github.onOpenPullList = undefined;
			entered();
			await held;
		};
		const installation = github.installations.get("638");
		if (!installation) throw new Error("The installation is gone");
		try {
			expect(await registry.publishEvidenceStatus("188", head)).toBe("accepted");
			await waiting;
			installation.repositories = [];
			expect(
				(
					await deliver("installation_repositories", {
						action: "removed",
						installation: { id: 638 },
					})
				).status,
			).toBe(204);
			installation.repositories = [repository];
			expect(
				(await deliver("installation_repositories", { action: "added", installation: { id: 638 } }))
					.status,
			).toBe(204);
			release();
			const token = crypto.randomUUID();
			await vi.waitFor(async () =>
				expect(await registry.moveOut(token, "eu")).toMatchObject({ frozen: true }),
			);
			expect(statuses()).toHaveLength(before);
			await registry.moveThaw(token);
			expect(await registry.publishEvidenceStatus("188", head)).toBe("accepted");
			await vi.waitFor(() => expect(statuses()).toHaveLength(before + 1));
			expect(statuses().at(-1)?.state).toBe("failure");
		} finally {
			release();
			github.onOpenPullList = undefined;
		}
	});

	it("corrects a superseded green POST even when its accepted response is lost", async () => {
		const repository = { id: 185, name: "ack", owner: "censusack" };
		const { workspaceId } = await connected("635", repository);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);
		const fullName = "censusack/ack";
		const head = "9".repeat(40);
		const initialCount = github.statuses.filter((status) => status.commit === head).length;
		expect(await registry.publishEvidenceStatus("185", head)).toBe("accepted");
		await vi.waitFor(() => {
			const writes = github.statuses.filter((status) => status.commit === head);
			expect(writes).toHaveLength(initialCount + 1);
			expect(writes.at(-1)?.state).toBe("failure");
		});
		github.pulls.set(fullName, [
			{
				number: 1,
				title: "Ordinary",
				body: "",
				head: "feature",
				headSha: head,
				base: "main",
				state: "open",
				merged: false,
			},
		]);
		let firstWriteEntered = false;
		let releaseFirstWrite = false;
		let correctionAccepted = false;
		let intercepted = false;
		github.onStatusAccepted = async (name, commit) => {
			if (name !== fullName || commit !== head) return;
			const state = github.statuses.at(-1)?.state;
			if (!intercepted) {
				intercepted = true;
				firstWriteEntered = true;
				while (!releaseFirstWrite) {
					await new Promise((resolve) => setTimeout(resolve, 10));
				}
				throw new Error("Response lost after acceptance");
			}
			if (state === "failure") correctionAccepted = true;
		};
		try {
			expect(await registry.publishEvidenceStatus("185", head, 1)).toBe("accepted");
			while (!firstWriteEntered) {
				await new Promise((resolve) => setTimeout(resolve, 1));
			}
			github.close(repository, 1);
			expect(await registry.publishEvidenceStatus("185", head, 1)).toBe("accepted");
			releaseFirstWrite = true;
			// The fake records a write before the accepted hook runs. Waiting for that
			// hook-visible primitive avoids a shorter polling budget deciding the test
			// before the serialized correction chain has had a chance to finish.
			while (!correctionAccepted) {
				await new Promise((resolve) => setTimeout(resolve, 1));
			}
			const writes = github.statuses.filter((status) => status.commit === head);
			expect(writes.slice(initialCount).map((status) => status.state)).toEqual([
				"failure",
				"success",
				"failure",
			]);
		} finally {
			releaseFirstWrite = true;
			github.onStatusAccepted = undefined;
		}
	});

	it("does not reuse an old workspace acknowledgement after an installation handoff", async () => {
		const repository = { id: 186, name: "handoff", owner: "censushandoff" };
		const { workspaceId, cookie } = await connected("636", repository);
		await scansDone(workspaceId, 1);
		const head = "6".repeat(40);
		const fullName = "censushandoff/handoff";
		github.pulls.set(fullName, [
			{
				number: 1,
				title: "Gated",
				body: "",
				head: "gateweave/123e4567-e89b-42d3-a456-426614174000",
				headSha: head,
				base: "main",
				state: "open",
				merged: false,
			},
		]);
		const old = await agents.registry(workspaceId);
		expect(await old.publishEvidenceStatus("186", head, 1)).toBe("accepted");
		await vi.waitFor(() => expect(github.statuses.at(-1)?.state).toBe("pending"));
		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		github.onInstallationRepositories = async () => {
			github.onInstallationRepositories = undefined;
			entered();
			await held;
		};
		const stale = deliver("installation_repositories", {
			action: "added",
			installation: { id: 636 },
		});
		await waiting;
		expect(
			(await deliver("installation", { action: "deleted", installation: { id: 636 } })).status,
		).toBe(204);
		const nextId = await createWorkspace(
			agents,
			origin,
			{
				cookie,
				origin,
				"content-type": "application/json",
			},
			"handoff-next",
		);
		await new Promise((resolve) => setTimeout(resolve, 2));
		expect(await connect(cookie, "handoff-next", "636", "censushandoff")).toContain(
			"github=connected",
		);
		release();
		expect((await stale).status).toBe(204);
		expect(await repositoryNames(workspaceId)).toEqual([]);
		await scansDone(nextId, 1);
		const next = await agents.registry(nextId);
		await next.recordPullRequestEvidence("186", 1, head, false);
		await vi.waitFor(() => expect(github.statuses.at(-1)?.state).toBe("success"));
		expect(
			(await deliver("installation", { action: "deleted", installation: { id: 636 } })).status,
		).toBe(204);
		await new Promise((resolve) => setTimeout(resolve, 2));
		expect(await connect(cookie, "censushandoff", "636", "censushandoff")).toContain(
			"github=connected",
		);
		expect(await old.publishEvidenceStatus("186", head, 1)).toBe("accepted");
		await vi.waitFor(() =>
			expect(github.statuses.at(-1)).toMatchObject({ commit: head, state: "pending" }),
		);
	});

	it("coalesces duplicate unlinks while a status POST is held, then permits a new connection", async () => {
		const repository = { id: 187, name: "unlink", owner: "censusunlink" };
		const { workspaceId, cookie } = await connected("637", repository);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);
		const head = "a".repeat(40);
		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		github.onStatusPost = async (name) => {
			if (name !== "censusunlink/unlink") return;
			github.onStatusPost = undefined;
			entered();
			await held;
		};
		try {
			expect(await registry.publishEvidenceStatus("187", head)).toBe("accepted");
			await waiting;
			let completed = 0;
			const unlink = () =>
				deliver("installation", { action: "deleted", installation: { id: 637 } }).then(
					(response) => {
						completed++;
						return response;
					},
				);
			const first = unlink();
			const second = unlink();
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(completed).toBe(0);
			release();
			expect((await first).status).toBe(204);
			expect((await second).status).toBe(204);
			expect(await repositoryNames(workspaceId)).toEqual([]);
			expect(await connect(cookie, "censusunlink", "637", "censusunlink")).toContain(
				"github=connected",
			);
			await scansDone(workspaceId, 1);
			const freshHead = "b".repeat(40);
			expect(await registry.publishEvidenceStatus("187", freshHead)).toBe("accepted");
			await vi.waitFor(() =>
				expect(github.statuses.at(-1)).toMatchObject({
					repository: "censusunlink/unlink",
					commit: freshHead,
					state: "failure",
				}),
			);
		} finally {
			release();
			github.onStatusPost = undefined;
		}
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
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)).toMatchObject({
				commit: groupHead,
				state: "pending",
				context: "gateweave/check-evidence",
			});
		});

		await registry.recordPullRequestEvidence("79", 1, head, true);
		expect((await deliver("merge_group", event())).status).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)?.state).toBe("failure");
		});

		await registry.recordPullRequestEvidence("79", 1, head, false);
		expect((await deliver("merge_group", event())).status).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)?.state).toBe("success");
		});

		// Evidence that changes while GitHub fails the write is what the next try writes.
		const before = github.statuses.length;
		github.onStatusPost = async (name) => {
			if (name !== "codd/queues") return;
			github.onStatusPost = undefined;
			await registry.recordPullRequestEvidence("79", 1, head, true);
			return Response.json({ message: "Server Error" }, { status: 503 });
		};
		try {
			expect((await deliver("merge_group", event())).status).toBe(204);
		} finally {
			github.onStatusPost = undefined;
		}
		const written = github.statuses
			.slice(before)
			.filter((status) => status.repository === "codd/queues" && status.commit === groupHead);
		expect(written.map((status) => status.state)).toEqual(["failure"]);

		const wrongShape = github.makeCommit({ "a.txt": "change\n" }, [base]);
		expect((await deliver("merge_group", event(undefined, wrongShape))).status).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)).toMatchObject({ commit: wrongShape, state: "error" });
		});

		expect(
			(await deliver("merge_group", event("refs/heads/gh-readonly-queue/main/unexpected"))).status,
		).toBe(204);
		await vi.waitFor(() => {
			expect(github.statuses.at(-1)?.state).toBe("error");
		});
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
			const written = () => github.statuses.filter((status) => status.repository === key);
			const before = written().length;
			const response = await deliver("merge_group", {
				action: "checks_requested",
				installation: { id: 530 },
				repository: { id: 80, full_name: key },
				merge_group: { ...group, ...changes },
			});
			expect(response.status).toBe(204);
			// Each delivery writes its own status: the one before often says the same.
			expect(written()).toHaveLength(before + 1);
			return written().at(-1);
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
		// One 5xx from GitHub does not fail the queue entry.
		github.fault = { path: "/pulls/1", left: 1 };
		expect(await send()).toMatchObject({ commit: groupHead, state: "success" });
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

		const pullOne: FakePull = {
			number: 1,
			title: "One",
			body: "",
			head: "one",
			base: "main",
			state: "open",
			merged: false,
			updatedAt: "2025-01-01T00:00:00.000Z",
		};
		const pullTwo: FakePull = { ...pullOne, number: 2, title: "Two", head: "two" };
		github.pulls.set("grassmann/lattice", [pullOne, pullTwo]);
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
		pullOne.state = "closed";
		pullOne.updatedAt = "2025-01-01T00:01:00.000Z";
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
		pullOne.state = "open";
		pullOne.updatedAt = "2025-01-01T00:02:00.000Z";
		expect((await deliver("pull_request", reopening(1, replaced))).status).toBe(202);
		expect(await registry.pullRequestNeedingEvidence("55", 1, replaced)).not.toBeNull();

		// Only a merge retires the keys for good.
		pullTwo.state = "closed";
		pullTwo.merged = true;
		pullTwo.updatedAt = "2025-01-01T00:03:00.000Z";
		expect((await deliver("pull_request", closing(2, other, true))).status).toBe(202);
		expect(await registry.pullRequestNeedingEvidence("55", 2, other)).toBeNull();
		await registry.recordPullRequestEvidence("55", 2, other, true);
		expect(await registry.pullRequestNeedingEvidence("55", 2, other)).toBeNull();
	});

	it("reconciles webhook close and reopen redeliveries with the provider's current pull request", async () => {
		const repository = { id: 56, name: "ordering", owner: "noether" };
		github.installations.set("517", {
			account: { login: "noether", type: "User" },
			repositories: [repository],
		});
		github.people.set("noether", new Set(["517"]));
		const { headers } = await signUp(agents, origin, "noether-order");
		const workspaceId = await createWorkspace(agents, origin, headers, "ordering");
		expect(await connect(headers.cookie, "ordering", "517", "noether")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);

		const reopenHead = "7".repeat(40);
		const pull: FakePull = {
			number: 1,
			title: "Ordering",
			body: "",
			head: "ordering",
			base: "main",
			state: "open",
			merged: false,
			updatedAt: "2025-01-01T00:02:00.000Z",
		};
		github.pulls.set("noether/ordering", [pull]);
		const registry = await agents.registry(workspaceId);
		const keyCount = async () => {
			const token = crypto.randomUUID();
			const frozen = (await registry.moveOut(token, "eu")) as {
				frozen: true;
				manifest: { keys: number };
			};
			await registry.moveThaw(token);
			return frozen.manifest.keys;
		};
		const payload = (action: "closed" | "reopened" | "synchronize", state: "open" | "closed") => ({
			action,
			installation: { id: 517 },
			repository: { id: 56, full_name: "noether/ordering" },
			pull_request: { number: 1, state, merged: false },
		});

		// A delayed close delivery cannot arm expiry while the provider's newer object says open.
		expect((await deliver("pull_request", payload("reopened", "open"))).status).toBe(202);
		expect(github.pullReads).toContain("noether/ordering:1");
		const openOnly = await keyCount();
		expect((await deliver("pull_request", payload("closed", "closed"))).status).toBe(202);
		expect(await keyCount()).toBe(openOnly);

		// The provider's newer close arms retention, and its newer reopen clears that fence again.
		pull.state = "closed";
		pull.updatedAt = "2025-01-01T00:03:00.000Z";
		expect((await deliver("pull_request", payload("closed", "closed"))).status).toBe(202);
		expect(await keyCount()).not.toBe(openOnly);
		pull.state = "open";
		pull.updatedAt = "2025-01-01T00:04:00.000Z";
		expect((await deliver("pull_request", payload("reopened", "open"))).status).toBe(202);
		expect(await keyCount()).toBe(openOnly);

		// Close and reopen can share one provider timestamp second. Serialized provider-read
		// admission lets the fresher open read converge instead of closed winning the tie forever.
		pull.state = "closed";
		pull.updatedAt = "2025-01-01T00:05:00.000Z";
		expect((await deliver("pull_request", payload("closed", "closed"))).status).toBe(202);
		expect(await keyCount()).not.toBe(openOnly);
		pull.state = "open";
		expect((await deliver("pull_request", payload("reopened", "open"))).status).toBe(202);
		expect(await keyCount()).toBe(openOnly);

		// A synchronize after a disconnected or missed reopen also reconciles the provider's
		// current open state instead of trusting the stale close fence.
		pull.state = "closed";
		pull.updatedAt = "2025-01-01T00:06:00.000Z";
		expect((await deliver("pull_request", payload("closed", "closed"))).status).toBe(202);
		expect(await keyCount()).not.toBe(openOnly);
		pull.state = "open";
		pull.updatedAt = "2025-01-01T00:07:00.000Z";
		expect((await deliver("pull_request", payload("synchronize", "open"))).status).toBe(202);
		expect(await keyCount()).toBe(openOnly);

		// With the fence gone, evidence is admitted again.
		await registry.recordPullRequestEvidence("56", 1, reopenHead, true);
		expect(await registry.pullRequestNeedingEvidence("56", 1, reopenHead)).not.toBeNull();
	});

	it("persists an alarmed first-install reconciliation before an interrupted read ends", async () => {
		const repository = { id: 63, name: "interrupted", owner: "noether" };
		github.installations.set("524", {
			account: { login: "noether", type: "User" },
			repositories: [repository],
		});
		github.people.set("noether", new Set(["524"]));
		const { headers } = await signUp(agents, origin, "noether-interrupted");
		const workspaceId = await createWorkspace(agents, origin, headers, "interrupted");
		expect(await connect(headers.cookie, "interrupted", "524", "noether")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);

		github.pulls.set("noether/interrupted", [
			{
				number: 1,
				title: "Interrupted",
				body: "",
				head: "interrupted",
				base: "main",
				state: "open",
				merged: false,
				updatedAt: "2025-01-01T00:50:00.000Z",
			},
		]);
		let firstRead = true;
		github.onPullRead = async (key) => {
			if (key !== "noether/interrupted:1" || !firstRead) return;
			firstRead = false;
			await new Promise(() => {});
		};
		const payload = {
			action: "synchronize",
			installation: { id: 524 },
			repository: { id: 63, full_name: "noether/interrupted" },
			pull_request: { number: 1, state: "open", merged: false },
		};
		const body = JSON.stringify(payload);
		const answer = await agents.fetchAndStopWaiting(`${origin}/api/github/webhooks`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"x-github-event": "pull_request",
				"x-hub-signature-256": github.sign(body),
			},
			body,
		});
		expect(answer.status).toBe(504);
		github.onPullRead = undefined;

		const registry = await agents.registry(workspaceId);
		const token = crypto.randomUUID();
		const frozen = (await registry.moveOut(token, "eu")) as {
			frozen: true;
			manifest: { alarm: number | null };
		};
		expect(frozen.frozen).toBe(true);
		const { entries } = await registry.moveReadKeys(token, null);
		await registry.moveThaw(token);
		const work = entries.find(
			([key]) => key === "pull-request-lifecycle-reconcile:524:63:1",
		)?.[1] as { nextAt: number; lifetime?: string; observationVersion?: number } | undefined;
		expect(work?.lifetime).toBe("");
		expect(work?.observationVersion).toBe(1);
		expect(entries).toContainEqual([
			`pull-request-lifecycle-reconcile-due:${String(work?.nextAt).padStart(16, "0")}:524:63:1`,
			"pull-request-lifecycle-reconcile:524:63:1",
		]);
		expect(frozen.manifest.alarm).toBe(work?.nextAt);
	});

	it("reconciles a first-install reopen through the alarm after a malformed read", async () => {
		const repository = { id: 61, name: "firstlife", owner: "noether" };
		github.installations.set("522", {
			account: { login: "noether", type: "User" },
			repositories: [repository],
		});
		github.people.set("noether", new Set(["522"]));
		const { headers } = await signUp(agents, origin, "noether-firstlife");
		const workspaceId = await createWorkspace(agents, origin, headers, "firstlife");
		expect(await connect(headers.cookie, "firstlife", "522", "noether")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);

		const pull: FakePull = {
			number: 1,
			title: "First lifetime",
			body: "",
			head: "firstlife",
			base: "main",
			state: "closed",
			merged: false,
			updatedAt: "2025-01-01T00:30:00.000Z",
		};
		github.pulls.set("noether/firstlife", [pull]);
		const registry = await agents.registry(workspaceId);
		const payload = (action: "closed" | "reopened", state: "open" | "closed") => ({
			action,
			installation: { id: 522 },
			repository: { id: 61, full_name: "noether/firstlife" },
			pull_request: { number: 1, state, merged: false },
		});
		expect((await deliver("pull_request", payload("closed", "closed"))).status).toBe(202);
		expect(await registry.testExpirePullRequestEvidenceRetention("61", 1)).toBe(true);

		pull.state = "open";
		pull.updatedAt = "2025-01-01T00:31:00.000Z";
		github.missingPullUpdateOnce.add("noether/firstlife:1");
		const reads = () => github.pullReads.filter((key) => key === "noether/firstlife:1").length;
		// The admission read can finish before the webhook acknowledgement returns, so
		// the baseline has to be taken before the reopen is delivered. The malformed
		// admission answer is one read; the alarm's reconciliation is the second.
		const admitted = reads();
		expect((await deliver("pull_request", payload("reopened", "open"))).status).toBe(202);
		await vi.waitFor(
			() => {
				expect(reads()).toBeGreaterThanOrEqual(admitted + 2);
			},
			{ timeout: 7_000, interval: 50 },
		);

		// The first installation's valid empty lifetime is preserved through the alarm reservation:
		// the open applies, the expired fence drains, and fresh evidence reaches its normal result.
		const fresh = "c".repeat(40);
		await registry.recordPullRequestEvidence("61", 1, fresh, true);
		expect(await registry.pullRequestNeedingEvidence("61", 1, fresh)).not.toBeNull();
	});

	it("does not recreate scoped reconciliation when a stale read fails after fresh success", async () => {
		const repository = { id: 62, name: "stalefail", owner: "noether" };
		github.installations.set("523", {
			account: { login: "noether", type: "User" },
			repositories: [repository],
		});
		github.people.set("noether", new Set(["523"]));
		const { headers } = await signUp(agents, origin, "noether-stalefail");
		const workspaceId = await createWorkspace(agents, origin, headers, "stalefail");
		expect(await connect(headers.cookie, "stalefail", "523", "noether")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);

		const pull: FakePull = {
			number: 1,
			title: "Stale failure",
			body: "",
			head: "stalefail",
			base: "main",
			state: "open",
			merged: false,
			updatedAt: "2025-01-01T00:40:00.000Z",
		};
		github.pulls.set("noether/stalefail", [pull]);
		const registry = await agents.registry(workspaceId);
		const keyCount = async () => {
			const token = crypto.randomUUID();
			const frozen = (await registry.moveOut(token, "eu")) as {
				frozen: true;
				manifest: { keys: number };
			};
			await registry.moveThaw(token);
			return frozen.manifest.keys;
		};
		const payload = {
			action: "synchronize",
			installation: { id: 523 },
			repository: { id: 62, full_name: "noether/stalefail" },
			pull_request: { number: 1, state: "open", merged: false },
		};

		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let firstRead = true;
		let failFirstRead = false;
		github.onPullRead = async (key) => {
			if (key !== "noether/stalefail:1" || !firstRead) return;
			firstRead = false;
			entered();
			await held;
			if (failFirstRead) throw new Error("The stale provider read failed");
		};

		const stale = deliver("pull_request", payload);
		await waiting;
		expect((await deliver("pull_request", payload)).status).toBe(202);
		const resolved = await keyCount();
		failFirstRead = true;
		release();
		expect((await stale).status).toBe(202);
		expect(await keyCount()).toBe(resolved);
		github.onPullRead = undefined;

		const fresh = "d".repeat(40);
		await registry.recordPullRequestEvidence("62", 1, fresh, true);
		expect(await registry.pullRequestNeedingEvidence("62", 1, fresh)).not.toBeNull();
	});

	it("keeps fresh evidence retryable while the first reopen provider read is outstanding", async () => {
		const repository = { id: 59, name: "outstanding", owner: "noether" };
		github.installations.set("520", {
			account: { login: "noether", type: "User" },
			repositories: [repository],
		});
		github.people.set("noether", new Set(["520"]));
		const { headers } = await signUp(agents, origin, "noether-outstanding");
		const workspaceId = await createWorkspace(agents, origin, headers, "outstanding");
		expect(await connect(headers.cookie, "outstanding", "520", "noether")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);

		const pull: FakePull = {
			number: 1,
			title: "Outstanding",
			body: "",
			head: "outstanding",
			base: "main",
			state: "closed",
			merged: false,
			updatedAt: "2025-01-01T00:10:00.000Z",
		};
		github.pulls.set("noether/outstanding", [pull]);
		const registry = await agents.registry(workspaceId);
		const payload = (action: "closed" | "reopened", state: "open" | "closed") => ({
			action,
			installation: { id: 520 },
			repository: { id: 59, full_name: "noether/outstanding" },
			pull_request: { number: 1, state, merged: false },
		});
		expect((await deliver("pull_request", payload("closed", "closed"))).status).toBe(202);
		expect(await registry.testExpirePullRequestEvidenceRetention("59", 1)).toBe(true);

		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		github.onPullRead = async (key) => {
			if (key !== "noether/outstanding:1") return;
			github.onPullRead = undefined;
			entered();
			await held;
		};
		pull.state = "open";
		pull.updatedAt = "2025-01-01T00:11:00.000Z";
		const reopening = deliver("pull_request", payload("reopened", "open"));
		await waiting;

		// At this point the signed reopen has been admitted, but its provider read is still
		// awaiting fake GitHub. The unresolved row already exists, so this first fresh comparison
		// is rejected for the Runtime outbox rather than acknowledged and lost behind the fence.
		const fresh = "9".repeat(40);
		await expect(registry.recordPullRequestEvidence("59", 1, fresh, true)).rejects.toThrow();
		expect(await registry.pullRequestNeedingEvidence("59", 1, fresh)).toBeNull();

		release();
		expect((await reopening).status).toBe(202);
		await registry.recordPullRequestEvidence("59", 1, fresh, true);
		expect(await registry.pullRequestNeedingEvidence("59", 1, fresh)).not.toBeNull();
	});

	it("rejects a held provider read after removal and relink, then converges freshly", async () => {
		const repository = { id: 60, name: "relinking", owner: "noether" };
		github.installations.set("521", {
			account: { login: "noether", type: "User" },
			repositories: [repository],
		});
		github.people.set("noether", new Set(["521"]));
		const { headers } = await signUp(agents, origin, "noether-relinking");
		const workspaceId = await createWorkspace(agents, origin, headers, "relinking");
		expect(await connect(headers.cookie, "relinking", "521", "noether")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);

		const pull: FakePull = {
			number: 1,
			title: "Relinking",
			body: "",
			head: "relinking",
			base: "main",
			state: "open",
			merged: false,
			updatedAt: "2025-01-01T00:20:00.000Z",
		};
		github.pulls.set("noether/relinking", [pull]);
		const registry = await agents.registry(workspaceId);
		const retiredHead = "a".repeat(40);
		await registry.recordPullRequestEvidence("60", 1, retiredHead, true);
		expect(await registry.pullRequestNeedingEvidence("60", 1, retiredHead)).not.toBeNull();
		const payload = (action: "closed" | "reopened" | "synchronize", state: "open" | "closed") => ({
			action,
			installation: { id: 521 },
			repository: { id: 60, full_name: "noether/relinking" },
			pull_request: { number: 1, state, merged: false },
		});

		// Close normally, then make its retention expired in the test harness. The evidence row
		// itself remains until an authoritative open drains that expired tail.
		pull.state = "closed";
		pull.updatedAt = "2025-01-01T00:21:00.000Z";
		expect((await deliver("pull_request", payload("closed", "closed"))).status).toBe(202);
		expect(await registry.testExpirePullRequestEvidenceRetention("60", 1)).toBe(true);

		// Capture a provider answer for the old connection, hold the read, remove and relink the
		// installation, then release it. Its captured open must not drain evidence under the new
		// connection lifetime.
		let entered!: () => void;
		let release!: () => void;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let firstRead = true;
		let blockEarlyReconciliation = true;
		github.onPullRead = async (key) => {
			if (key !== "noether/relinking:1") return;
			if (firstRead) {
				firstRead = false;
				entered();
				await held;
				return;
			}
			// The relink may queue its own reconciliation before the held read finishes. Keep that
			// fresher read from converging early so the stale release is tested before it.
			if (blockEarlyReconciliation)
				throw new Error("Reconciliation is held for the stale-read test");
		};
		pull.state = "open";
		pull.updatedAt = "2025-01-01T00:22:00.000Z";
		const staleReopen = deliver("pull_request", payload("reopened", "open"));
		await waiting;
		expect(
			(await deliver("installation", { action: "deleted", installation: { id: 521 } })).status,
		).toBe(204);
		expect(await connect(headers.cookie, "relinking", "521", "noether")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);
		const probeHead = "b".repeat(40);
		release();
		expect((await staleReopen).status).toBe(202);
		await expect(registry.recordPullRequestEvidence("60", 1, probeHead, true)).rejects.toThrow();
		expect(await registry.pullRequestNeedingEvidence("60", 1, probeHead)).toBeNull();

		blockEarlyReconciliation = false;
		// A fresh read under the new connection is authoritative: it lifts the expired fence only
		// after its bounded drain. The probe written while the retired read was in flight was not
		// retained, but its replay is admitted once the fresh open has converged.
		expect((await deliver("pull_request", payload("synchronize", "open"))).status).toBe(202);
		expect(await registry.pullRequestNeedingEvidence("60", 1, probeHead)).toBeNull();
		await registry.recordPullRequestEvidence("60", 1, probeHead, true);
		expect(await registry.pullRequestNeedingEvidence("60", 1, probeHead)).not.toBeNull();
		github.onPullRead = undefined;
	});

	it("durably reconciles a close when the provider answer has no ordering proof", async () => {
		const repository = { id: 57, name: "retrying", owner: "noether" };
		github.installations.set("518", {
			account: { login: "noether", type: "User" },
			repositories: [repository],
		});
		github.people.set("noether", new Set(["518"]));
		const { headers } = await signUp(agents, origin, "noether-retry");
		const workspaceId = await createWorkspace(agents, origin, headers, "retrying");
		expect(await connect(headers.cookie, "retrying", "518", "noether")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);

		const pull: FakePull = {
			number: 1,
			title: "Retrying",
			body: "",
			head: "retrying",
			base: "main",
			state: "closed",
			merged: false,
			updatedAt: "2025-01-01T00:05:00.000Z",
		};
		github.pulls.set("noether/retrying", [pull]);
		github.missingPullUpdateOnce.add("noether/retrying:1");
		const registry = await agents.registry(workspaceId);
		const reads = () => github.pullReads.filter((key) => key === "noether/retrying:1").length;
		const before = reads();

		// The first provider answer has no `updated_at`, so the signed close cannot be ordered.
		// It is not lost: the scoped registry retry reads the provider again and arms retention.
		expect(
			(
				await deliver("pull_request", {
					action: "closed",
					installation: { id: 518 },
					repository: { id: 57, full_name: "noether/retrying" },
					pull_request: { number: 1, state: "closed", merged: false },
				})
			).status,
		).toBe(202);
		// This finds no retention until the close is ordered. Freezing the registry to look at its keys
		// would stop the retry it waits for.
		await vi.waitFor(
			async () => {
				expect(await registry.testExpirePullRequestEvidenceRetention("57", 1)).toBe(true);
			},
			{ timeout: 5_000 },
		);
		// The answer without an order, and the retry's. The write that arms retention ends the job.
		expect(reads()).toBe(before + 2);
		const token = crypto.randomUUID();
		await registry.moveOut(token, "eu");
		const { entries } = await registry.moveReadKeys(token, null);
		await registry.moveThaw(token);
		const jobs = entries.filter(([key]) => key.startsWith("pull-request-lifecycle-reconcile"));
		expect(jobs).toEqual([]);
	});

	it("processes a terminal signed merge even when the provider cannot answer", async () => {
		const repository = { id: 58, name: "terminal", owner: "noether" };
		github.installations.set("519", {
			account: { login: "noether", type: "User" },
			repositories: [repository],
		});
		github.people.set("noether", new Set(["519"]));
		const { headers } = await signUp(agents, origin, "noether-terminal");
		const workspaceId = await createWorkspace(agents, origin, headers, "terminal");
		expect(await connect(headers.cookie, "terminal", "519", "noether")).toContain(
			"github=connected",
		);
		await scansDone(workspaceId, 1);
		const registry = await agents.registry(workspaceId);

		// There is intentionally no provider pull object behind this signed merge. Being terminal,
		// it does not need a reconciling read and still suppresses late evidence for the merged PR.
		expect(
			(
				await deliver("pull_request", {
					action: "closed",
					installation: { id: 519 },
					repository: { id: 58, full_name: "noether/terminal" },
					pull_request: { number: 9, state: "closed", merged: true },
				})
			).status,
		).toBe(202);
		expect(github.pullReads).not.toContain("noether/terminal:9");
		await registry.recordPullRequestEvidence("58", 9, "8".repeat(40), true);
		expect(await registry.pullRequestNeedingEvidence("58", 9, "8".repeat(40))).toBeNull();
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

		// The merged pull request wrote "Be briefer."; the pin has moved on since. The branch holds
		// what someone else pushed, so it stays as it is and another name is taken.
		const pushed = github.filesAt(repository, branch);
		expect(await registry.applySetup(setup.id, repositoryId, setupUrl)).toMatchObject({
			status: "opened",
			application: { pullNumber: 2 },
		});
		expect(github.pullsOf(repository)[1]?.head).not.toBe(branch);
		expect(github.filesAt(repository, branch)).toEqual(pushed);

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

	it("takes up an apply whose pull request was opened but never answered", async () => {
		const repository: FakeRepository = {
			id: 88,
			owner: "byron",
			name: "engine",
			files: {
				"AGENTS.md": "Old rules.\n",
				".mcp.json": `${JSON.stringify({ mcpServers: { search: { command: "search-mcp" } } })}\n`,
			},
		};
		const { workspaceId } = await connected("808", repository);
		const { registry, setup, repositoryId } = await reviewersSetup(workspaceId, repository);

		github.loseAnswer = "POST pulls";
		expect(await registry.applySetup(setup.id, repositoryId)).toMatchObject({ status: "refused" });
		const [left] = github.pullsOf(repository);

		expect(await registry.applySetup(setup.id, repositoryId)).toMatchObject({
			status: "opened",
			application: { pullNumber: 1, branch: left?.head },
		});
		expect(github.pullsOf(repository)).toHaveLength(1);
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

// Last, as it makes the Worker log an error, and tests above expect none.
describe("a passing GitHub fault while connecting", () => {
	it("reads the repositories again after a passing fault, and says so when they stay unread", async () => {
		const link = async (installationId: string, owner: string, faults: number) => {
			github.installations.set(installationId, {
				account: { login: owner, type: "User" },
				repositories: [{ id: Number(installationId) * 10, name: "site", owner }],
			});
			github.people.set(owner, new Set([installationId]));
			const { headers } = await signUp(agents, origin, owner);
			const workspaceId = await createWorkspace(agents, origin, headers, owner);
			github.fault = { path: "/installation/repositories", left: faults };
			const landed = await connect(headers.cookie, owner, installationId, owner);
			github.fault = undefined;
			const registry = await agents.registry(workspaceId);
			return { landed, repositories: (await registry.listRepositories()).length };
		};

		expect(await link("591", "once-down", 1)).toEqual({
			landed: "/once-down/settings/github?github=connected",
			repositories: 1,
		});
		expect(await link("592", "still-down", 9)).toEqual({
			landed: "/still-down/settings/github?github=unlisted",
			repositories: 0,
		});
	});
});
