import { afterAll, beforeAll, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { callServerFn, serverFnRequest } from "./server-fn";

const origin = "https://agents.test";
const slug = "review-consent";
const receipt = {
	provider: "github",
	repositoryExternalId: "7",
	installationId: "100",
	pullNumber: 12,
	reviewCommit: "c".repeat(40),
	reviewId: "9001",
	reviewerId: "4182",
} as const;
const action = "setReviewContinuationConsent";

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

it("lets only an authenticated owner grant and revoke configured review consent", async () => {
	const owner = await signUp(agents, origin, "owner-review-consent");
	const workspaceId = await createWorkspace(agents, origin, owner.headers, slug);
	const outsider = await signUp(agents, origin, "outsider-review-consent");
	const otherWorkspace = await createWorkspace(agents, origin, outsider.headers, "other-review");
	const registry = await agents.registry(workspaceId);
	const [repositoryId = ""] = await registry.reconcileInstallation(
		receipt.installationId,
		[
			{
				provider: "github",
				externalId: receipt.repositoryExternalId,
				installationId: receipt.installationId,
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
			"INSERT INTO github_installation (id, workspace_id, account_login, account_type, connection_nonce, created_at, updated_at) VALUES (?, ?, 'acme', 'Organization', 'nonce-1', ?, ?)",
		)
		.bind(receipt.installationId, workspaceId, now, now)
		.run();
	expect(
		await registry.recordPullRequestReview(
			receipt.provider,
			receipt.repositoryExternalId,
			receipt.installationId,
			receipt.pullNumber,
			receipt.reviewCommit,
			receipt.reviewId,
			receipt.reviewerId,
			"nonce-1",
			null,
		),
	).toBe(true);
	const grant = { slug, repositoryId, reviewers: [receipt.reviewerId] };
	const read = () => registry.reviewContinuationEvidence(receipt);
	const post = (
		who: typeof owner,
		data: Record<string, unknown> = grant,
		method: "POST" | "GET" = "POST",
	) =>
		callServerFn(agents, origin, action, {
			data,
			cookie: who.headers.cookie,
			client: who.headers["cf-connecting-ip"],
			method,
		});
	const disabled = { eligible: false, reason: "opt_in_missing" };
	const authorizedWithoutRun = { eligible: false, reason: "ownership_missing" };
	expect(await read()).toEqual(disabled);

	const anonymous = await post({ ...owner, headers: { ...owner.headers, cookie: "" } });
	expect(anonymous.text).toContain("Workspace not found");
	const foreignWorkspace = await post(outsider);
	expect(foreignWorkspace.text).toContain("Workspace not found");
	const foreignRepository = await post(outsider, { ...grant, slug: "other-review" });
	expect(foreignRepository.text).toContain("GitHub repository connection not found");
	for (const role of ["member", "admin"] as const) {
		const person = await signUp(agents, origin, `${role}-review-consent`);
		await agents.db
			.prepare(
				"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
			)
			.bind(crypto.randomUUID(), workspaceId, person.userId, role, now)
			.run();
		expect((await post(person)).text).toContain("Only owners can do this");
	}
	const forged = await post(owner, { ...grant, by: outsider.userId, actorId: outsider.userId });
	expect(forged.text).toContain("Unrecognized key");
	expect((await post(owner, { ...grant, reviewers: ["04182"] })).failed).toBe(true);
	expect(
		(await post(owner, { ...grant, reviewers: Array(21).fill(receipt.reviewerId) })).failed,
	).toBe(true);
	const get = await post(owner, grant, "GET");
	expect(get.response.status).toBe(405);
	const demo = await agents.fetchIn(
		1,
		serverFnRequest(origin, action, {
			data: grant,
			headers: { ...owner.headers, origin: "https://agents-2.test" },
		}),
	);
	expect(await demo.text()).toContain("This is off in the demo.");
	expect(await read()).toEqual(disabled);

	await agents.db
		.prepare("UPDATE github_installation SET workspace_id = ? WHERE id = ?")
		.bind(otherWorkspace, receipt.installationId)
		.run();
	expect((await post(owner)).text).toContain("GitHub repository connection changed");
	await agents.db
		.prepare(
			"UPDATE github_installation SET workspace_id = ?, connection_nonce = 'nonce-2' WHERE id = ?",
		)
		.bind(workspaceId, receipt.installationId)
		.run();
	expect((await post(owner)).text).toContain("GitHub repository connection changed");
	expect(await read()).toEqual(disabled);
	await agents.db
		.prepare("UPDATE github_installation SET connection_nonce = 'nonce-1' WHERE id = ?")
		.bind(receipt.installationId)
		.run();

	const enabled = await post(owner);
	expect(enabled.failed, enabled.text).toBe(false);
	expect(await read()).toEqual(authorizedWithoutRun);
	const revoked = await post(owner, { ...grant, reviewers: [] });
	expect(revoked.failed, revoked.text).toBe(false);
	expect(await read()).toEqual(disabled);
	expect(agents.outbound).toEqual([]);
});
