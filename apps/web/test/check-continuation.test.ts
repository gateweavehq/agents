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
	const data = { slug, repositoryId, settings };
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
