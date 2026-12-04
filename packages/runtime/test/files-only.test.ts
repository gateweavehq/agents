import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { FakeGit } from "@gateweave/agents-github/testing";
import { RegistryDO as BaseRegistryDO } from "@gateweave/agents-registry";
import { getAgentByName } from "agents";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationName } from "../src";
import {
	CheckEvidenceDelivery,
	completeCheckEvidence,
	isCheckEvidenceCurrent,
	queueCheckEvidence,
	sendDueCheckEvidence,
} from "../src/check-evidence-outbox";
import type { Sql } from "../src/trace";
import { anthropicStream, anthropicToolCall, ask, connect, fakeModel, KEY } from "./support";

afterEach(() => {
	vi.restoreAllMocks();
});

const SITE = {
	provider: "github" as const,
	externalId: "7",
	installationId: "files-installation",
	owner: "acme",
	name: "site",
	defaultBranch: "main",
	private: true,
};

/** A conversation in a Worker with no sandbox binding at all. */
async function conversation() {
	const workspaceId = crypto.randomUUID();
	const registry = env.REGISTRY.getByName(workspaceId);
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const [repositoryId = null] = await registry.syncRepositories([SITE]);
	const agent = await registry.createAgent({
		name: "Builder",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
		sandbox: false,
		files: true,
		repositoryId,
	});
	const conversationId = (await registry.startConversation(agent.id, "user-ada"))?.id ?? "";
	const stub = await getAgentByName(
		env.CONVERSATIONS,
		conversationName(workspaceId, conversationId),
	);
	return { registry, stub, conversationId, workspaceId };
}

describe("a conversation that works on files without a sandbox", () => {
	it("reads and edits the repository, runs no command, and opens a pull request", async () => {
		expect("SANDBOX" in (env as object)).toBe(false);
		const github = new FakeGit();
		await github.seed({ "docs/a.md": "hello\n", "test/a.test.ts": "test\n" });
		const requests = fakeModel(
			(call) => {
				if (call === 0) return anthropicToolCall("read_file", { path: "repo/docs/a.md" });
				if (call === 1) {
					return anthropicToolCall("write_file", {
						path: "repo/test/a.test.ts",
						content: "test again\n",
					});
				}
				if (call === 2) {
					return anthropicToolCall("open_pull_request", {
						title: "Fix the greeting",
						body: "The greeting was stale. Nothing was run.",
					});
				}
				return anthropicStream("The pull request is open.");
			},
			{ "api.github.com": github.fetch },
		);
		const { registry, stub, conversationId } = await conversation();
		const socket = await connect(stub);
		const turn = await ask(socket, "Update the greeting and propose it");
		socket.close();

		expect(turn).toMatchObject({ text: "The pull request is open.", error: null });
		const names = ((requests[0]?.body.tools ?? []) as { name: string }[])
			.map((tool) => tool.name)
			.sort();
		expect(names).toEqual([
			"delete_file",
			"edit_file",
			"find_files",
			"open_pull_request",
			"read_file",
			"search",
			"write_file",
		]);
		expect(JSON.stringify(requests[0]?.body.system)).toContain("cannot run commands");
		const openTool = (
			(requests[0]?.body.tools ?? []) as { name: string; description?: string }[]
		).find((tool) => tool.name === "open_pull_request");
		expect(openTool?.description).toContain("nothing was run");
		expect(openTool?.description).not.toContain("git add --all");
		expect(JSON.stringify(requests[1]?.body.messages)).toContain("hello");
		expect(github.filesAt(`gateweave/${conversationId}`)["test/a.test.ts"]).toBe("test again\n");
		expect(github.pulls).toHaveLength(1);
		expect(github.pulls[0]?.body).toContain(
			"No checks ran before this pull request: the agent worked without a machine.",
		);
		expect(github.pulls[0]?.body).toContain("test/a.test.ts");

		const [run] = await registry.listRuns();
		expect(run).toMatchObject({ status: "succeeded", sandboxSeconds: null });
		expect(run?.pullRequest).toMatchObject({ repository: "acme/site", number: 1, state: "open" });
		expect(run?.pullRequest).not.toHaveProperty("repositoryExternalId");
		expect(JSON.stringify(requests.at(-1)?.body.messages)).not.toContain("repositoryExternalId");
		const stored = await runInDurableObject(registry, (_instance, { storage }) =>
			storage.sql
				.exec(
					"SELECT json_extract(pull_request, '$.repositoryExternalId') AS repositoryId FROM runs WHERE id = ?",
					run?.id ?? "",
				)
				.one(),
		);
		expect(stored.repositoryId).toBe("7");
		const head = run?.pullRequest?.head ?? "";
		expect(await registry.pullRequestNeedingEvidence("7", 1, head)).toEqual({
			owner: "acme",
			name: "site",
		});
		const trace = await stub.runTrace(run?.id ?? "");
		expect(trace.filter((span) => span.kind === "tool")).toMatchObject([
			{ status: "ok", server: "sandbox", tool: "read_file", error: null },
			{ status: "ok", server: "sandbox", tool: "write_file", error: null },
			{ status: "ok", server: "sandbox", tool: "open_pull_request", error: null },
		]);
	});

	it("keeps a requeued verdict when an older send finishes", async () => {
		const { stub } = await conversation();
		await runInDurableObject(stub, async (instance) => {
			const sql = (instance as unknown as { sql: Sql }).sql.bind(instance) as Sql;
			const head = "1".repeat(40);
			const first = queueCheckEvidence(sql, {
				repository: SITE,
				number: 1,
				head,
				missingWhy: true,
			});
			const delivery = new CheckEvidenceDelivery();
			const events: string[] = [];
			const registryWrites: boolean[] = [];
			let releaseRegistry!: () => void;
			const registryGate = new Promise<void>((resolve) => {
				releaseRegistry = resolve;
			});
			const enforce = (work: typeof first) =>
				delivery.send(work, async () => {
					events.push(`start ${work.id}`);
					registryWrites.push(work.missingWhy);
					if (work.id === first.id) await registryGate;
					events.push(`end ${work.id}`);
					if (work.missingWhy && isCheckEvidenceCurrent(sql, work)) {
						events.push(`convert ${work.id}`);
					}
				});
			const firstPass = sendDueCheckEvidence(sql, enforce);
			await vi.waitFor(() => expect(events).toContain(`start ${first.id}`));

			const second = queueCheckEvidence(sql, {
				repository: SITE,
				number: 1,
				head,
				missingWhy: false,
			});
			expect(second.id).not.toBe(first.id);
			const secondSend = enforce(second);
			await Promise.resolve();
			expect(events).not.toContain(`start ${second.id}`);
			releaseRegistry();
			await firstPass;
			expect(sql<{ id: string; missing_why: number }>`
				SELECT id, missing_why FROM check_evidence_outbox
			`).toEqual([{ id: second.id, missing_why: 0 }]);
			await secondSend;
			completeCheckEvidence(sql, second);

			expect(events).toEqual([
				`start ${first.id}`,
				`end ${first.id}`,
				`start ${second.id}`,
				`end ${second.id}`,
			]);
			expect(registryWrites).toEqual([true, false]);
			expect(sql`SELECT key FROM check_evidence_outbox`).toEqual([]);

			// Completion does not make an identity reusable: the same exact head queued again is a
			// different unit, and the old unit neither looks current nor can complete it.
			const third = queueCheckEvidence(sql, {
				repository: SITE,
				number: 1,
				head,
				missingWhy: true,
			});
			expect(third.id).not.toBe(second.id);
			expect(isCheckEvidenceCurrent(sql, second)).toBe(false);
			completeCheckEvidence(sql, second);
			expect(sql<{ id: string }>`SELECT id FROM check_evidence_outbox`).toEqual([{ id: third.id }]);
		});
	});

	it("writes failed pull request evidence after the conversation restarts", async () => {
		const github = new FakeGit();
		await github.seed({ "test/a.test.ts": "test\n" });
		fakeModel(
			(call) => {
				if (call === 0) {
					return anthropicToolCall("write_file", {
						path: "repo/test/a.test.ts",
						content: "test again\n",
					});
				}
				if (call === 1) {
					return anthropicToolCall("open_pull_request", {
						title: "Fix the test",
						body: "The test was stale. Nothing was run.",
					});
				}
				return anthropicStream("The pull request is open.");
			},
			{ "api.github.com": github.fetch },
		);
		const { registry, stub, conversationId, workspaceId } = await conversation();
		const evidenceFailure = vi
			.spyOn(BaseRegistryDO.prototype, "recordPullRequestEvidence")
			.mockRejectedValue(new Error("The registry is unavailable"));
		const socket = await connect(stub);
		const turn = await ask(socket, "Fix the test and propose it");
		socket.close();
		expect(turn).toMatchObject({ error: null });

		const [run] = await registry.listRuns();
		const head = run?.pullRequest?.head ?? "";
		expect(head).toHaveLength(40);
		expect(await registry.pullRequestNeedingEvidence("7", 1, head)).toBeNull();
		expect(github.statuses).toEqual([]);
		await runInDurableObject(stub, (instance) => {
			const sql = (instance as unknown as { sql: Sql }).sql.bind(instance) as Sql;
			expect(sql`SELECT key FROM check_evidence_outbox`).toHaveLength(1);
			sql`UPDATE check_evidence_outbox SET next_at = 0`;
		});
		await runInDurableObject(stub, (_instance, state) => state.abort("restart")).catch(() => {});
		await runInDurableObject(registry, (_instance, state) => state.abort("restart")).catch(
			() => {},
		);
		evidenceFailure.mockRestore();
		const registryRestarted = env.REGISTRY.get(registry.id);
		const restarted = await getAgentByName(
			env.CONVERSATIONS,
			conversationName(workspaceId, conversationId),
		);
		await runInDurableObject(restarted, (instance) => instance.onStart());
		await vi.waitFor(async () => {
			expect(await registryRestarted.pullRequestNeedingEvidence("7", 1, head)).toEqual({
				owner: "acme",
				name: "site",
			});
		});
		await runInDurableObject(restarted, (instance) => {
			const sql = (instance as unknown as { sql: Sql }).sql.bind(instance) as Sql;
			expect(sql`SELECT key FROM check_evidence_outbox`).toEqual([]);
		});
		await runDurableObjectAlarm(registryRestarted);
		await vi.waitFor(() => expect(github.statuses.at(-1)?.state).toBe("failure"));
		expect(github.statuses.map((status) => status.state)).toEqual(["failure"]);
		expect(github.statuses.at(-1)).toMatchObject({
			commit: head,
			context: "gateweave/check-evidence",
		});
	});
});
