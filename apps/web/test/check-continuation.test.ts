/**
 * The admin's opt-in to continue pull requests after failed checks (AGT-221), and a signed suite's
 * way from the webhook to a receipt. Nothing here starts a run.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { callServerFn, serverFnRequest } from "./server-fn";

const origin = "https://agents.test";
const slug = "check-continuation";
const action = "setCheckContinuation";

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin, {
		isolates: 2,
		isolateSettings: [{}, { AGENTS_DEMO: "1" }],
	});
});

afterAll(async () => {
	await agents?.dispose();
});

it("lets only an owner or admin allow it, and keeps who did in the audit log", async () => {
	const owner = await signUp(agents, origin, "owner-check-continuation");
	const workspaceId = await createWorkspace(agents, origin, owner.headers, slug);
	const registry = await agents.registry(workspaceId);
	const [repositoryId = ""] = await registry.reconcileInstallation(
		"100",
		[
			{
				provider: "github",
				externalId: "7",
				installationId: "100",
				owner: "acme",
				name: "site",
				defaultBranch: "main",
				private: true,
			},
		],
		"nonce-1",
	);
	const now = Date.now();
	await agents.db
		.prepare(
			"INSERT INTO github_installation (id, workspace_id, account_login, account_type, connection_nonce, created_at, updated_at) VALUES ('100', ?, 'acme', 'Organization', 'nonce-1', ?, ?)",
		)
		.bind(workspaceId, now, now)
		.run();
	const settings = { enabled: true, checks: [{ appId: 15368, name: "test" }] };
	const data = { slug, repositoryId, settings, revision: null };
	const post = (who: typeof owner, body: Record<string, unknown> = data) =>
		callServerFn(agents, origin, action, {
			data: body,
			cookie: who.headers.cookie,
			client: who.headers["cf-connecting-ip"],
			method: "POST",
		});
	const stored = async () =>
		(await registry.checkContinuationRepository(repositoryId))?.settings ?? null;

	const member = await signUp(agents, origin, "member-check-continuation");
	await agents.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
		)
		.bind(crypto.randomUUID(), workspaceId, member.userId, now)
		.run();
	expect((await post(member)).text).toContain("Only admins can do this");
	for (const bad of [
		{ ...settings, maxTurnsPerPr: 6 },
		{ ...settings, maxTurnsPerPr: 0 },
		{ enabled: true, checks: [] },
	]) {
		expect((await post(owner, { ...data, settings: bad })).failed).toBe(true);
	}
	const demo = await agents.fetchIn(
		1,
		serverFnRequest(origin, action, {
			data,
			headers: { ...owner.headers, origin: "https://agents-2.test" },
		}),
	);
	expect(await demo.text()).toContain("This is off in the demo.");
	expect(await stored()).toBeNull();

	const saved = await post(owner);
	expect(saved.failed, saved.text).toBe(false);
	expect(await stored()).toEqual({ ...settings, maxTurnsPerPr: 3 });
	const audit = await agents.db
		.prepare("SELECT target_label, detail FROM audit_event WHERE action = ?")
		.bind("repository.checkContinuationSet")
		.all<{ target_label: string; detail: string }>();
	expect(audit.results).toHaveLength(1);
	expect(audit.results[0]?.target_label).toBe("acme/site");
	expect(audit.results[0]?.detail).not.toContain("test");
	expect(agents.outbound).toEqual([]);
});

it("shows any member the state, takes 1 to 5 turns from an admin, and nothing of another workspace", async () => {
	const owner = await signUp(agents, origin, "owner-check-read");
	const workspaceId = await createWorkspace(agents, origin, owner.headers, "check-read");
	const registry = await agents.registry(workspaceId);
	const [repositoryId = ""] = await registry.reconcileInstallation(
		"200",
		[
			{
				provider: "github",
				externalId: "8",
				installationId: "200",
				owner: "acme",
				name: "docs",
				defaultBranch: "main",
				private: true,
			},
		],
		"nonce-2",
	);
	const now = Date.now();
	await agents.db
		.prepare(
			"INSERT INTO github_installation (id, workspace_id, account_login, account_type, connection_nonce, created_at, updated_at) VALUES ('200', ?, 'acme', 'Organization', 'nonce-2', ?, ?)",
		)
		.bind(workspaceId, now, now)
		.run();
	const join = async (name: string, role: "admin" | "member") => {
		const who = await signUp(agents, origin, name);
		await agents.db
			.prepare(
				"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
			)
			.bind(crypto.randomUUID(), workspaceId, who.userId, role, now)
			.run();
		return who;
	};
	const admin = await join("admin-check-read", "admin");
	const member = await join("member-check-read", "member");
	const outsider = await signUp(agents, origin, "outsider-check-read");
	await createWorkspace(agents, origin, outsider.headers, "check-other");

	const call = (who: typeof owner, fn: string, method: "GET" | "POST", data: unknown) =>
		callServerFn(agents, origin, fn, {
			data,
			cookie: who.headers.cookie,
			client: who.headers["cf-connecting-ip"],
			method,
		});
	const read = (who: typeof owner, slug = "check-read") =>
		call(who, "getCheckContinuation", "GET", { slug, repositoryId });
	const check = { appId: 15368, name: '<img src=x onerror="alert(1)">' };
	const current = async () =>
		(await registry.checkContinuationRepository(repositoryId))?.optInRevision ?? null;
	const save = async (
		who: typeof owner,
		maxTurnsPerPr: number,
		slug = "check-read",
		revision?: string | null,
	) =>
		call(who, action, "POST", {
			slug,
			repositoryId,
			settings: { enabled: true, checks: [check], maxTurnsPerPr },
			revision: revision === undefined ? await current() : revision,
		});

	for (const turns of [1, 5]) {
		const saved = await save(admin, turns);
		expect(saved.failed, saved.text).toBe(false);
		expect((await registry.checkContinuationRepository(repositoryId))?.settings).toEqual({
			enabled: true,
			checks: [check],
			maxTurnsPerPr: turns,
		});
	}
	for (const turns of [0, 6]) expect((await save(admin, turns)).failed).toBe(true);

	// A form loaded before the last save: its revision is older, or none at all.
	const loaded = await current();
	expect((await read(member)).text).toContain(loaded);
	expect((await save(owner, 4)).failed).toBe(false);
	for (const revision of [loaded, null]) {
		const refused = await save(admin, 1, "check-read", revision);
		expect(refused.text).toContain("Somebody else changed this setting.");
	}
	expect((await registry.checkContinuationRepository(repositoryId))?.settings?.maxTurnsPerPr).toBe(
		4,
	);
	expect((await save(admin, 5)).failed).toBe(false);
	for (const who of [owner, admin, member]) {
		const seen = await read(who);
		expect(seen.failed, seen.text).toBe(false);
		expect(seen.text).toContain("onerror");
	}
	expect((await save(member, 2)).text).toContain("Only admins can do this");

	// Another workspace's admin reaches neither by this workspace's name nor by their own.
	expect((await read(outsider)).text).not.toContain("onerror");
	expect((await read(outsider, "check-other")).text).not.toContain("onerror");
	expect((await save(outsider, 2)).failed).toBe(true);
	expect((await save(outsider, 2, "check-other")).text).toContain(
		"GitHub repository connection not found",
	);
	expect((await registry.checkContinuationRepository(repositoryId))?.settings?.maxTurnsPerPr).toBe(
		5,
	);
});
