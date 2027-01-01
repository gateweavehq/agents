import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { agentDefinitionInput } from "@gateweave/agents-model";
import { drizzle } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { describe, expect, it, vi } from "vitest";
import migrations from "../drizzle/migrations.js";
import { MOVING_MESSAGE, moveWorkspace, type RegistryDO } from "../src";
import * as schema from "../src/db/schema";
import {
	keyedProviderCost,
	keyedProviderReserved,
	providerReserved,
	RUN_TIMEOUT,
	sandboxSeconds,
} from "../src/runs";

const registry = () => env.REGISTRY.getByName(crypto.randomUUID());

const ADA = "user-ada";
const GRACE = "user-grace";
const KEY = "sk-ant-api03-abcdefgh";

/** A workspace with a keyed agent, and a turn of Ada's that opened a run. */
async function turn(stub = registry(), member = ADA) {
	const agent = await stub.createAgent({
		name: "Reviewer",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
	});
	await stub.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const conversation = (await stub.startConversation(agent.id, member))?.id ?? "";
	const begun = await stub.beginTurn(conversation, "Hello");
	if ("status" in begun) throw new Error(begun.message);
	return { stub, agent, conversation, runId: begun.runId };
}

const finished = {
	status: "succeeded" as const,
	error: null,
	steps: 1,
	inputTokens: 1_200,
	outputTokens: 300,
	cachedInputTokens: 1_000,
	cost: 5_200,
	endedAt: Date.now() + 1_000,
};

describe("evaluation drafts", () => {
	it("saves one reference per run, scoped to its workspace, until removed or the run is deleted", async () => {
		const { stub, runId, conversation } = await turn();
		await stub.finishRun(runId, { ...finished, status: "failed" });
		expect(await stub.getEvaluationDraft(runId)).toBeNull();
		const draft = await stub.saveEvaluationDraft(runId);
		expect(draft).toEqual({ runId, createdAt: expect.any(Number) });
		const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10_000);
		try {
			expect(await stub.saveEvaluationDraft(runId)).toEqual(draft);
		} finally {
			clock.mockRestore();
		}
		const elsewhere = registry();
		expect(await elsewhere.saveEvaluationDraft(runId)).toBeNull();
		await elsewhere.removeEvaluationDraft(runId);
		expect(await elsewhere.getEvaluationDraft(runId)).toBeNull();
		expect(await stub.getEvaluationDraft(runId)).toEqual(draft);

		await stub.removeEvaluationDraft(runId);
		await stub.removeEvaluationDraft(runId);
		expect(await stub.getEvaluationDraft(runId)).toBeNull();
		const savedAgain = await stub.saveEvaluationDraft(runId);
		expect(savedAgain).toEqual({ runId, createdAt: expect.any(Number) });
		await stub.removeConversation(conversation, ADA);
		expect(await stub.getEvaluationDraft(runId)).toEqual(savedAgain);

		// Conversation deletion only detaches runs. Delete the actual source row to exercise its FK.
		await runInDurableObject(stub, (_instance, { storage }) => {
			storage.sql.exec("DELETE FROM runs WHERE id = ?", runId);
		});
		expect(await stub.getEvaluationDraft(runId)).toBeNull();
		expect(await stub.saveEvaluationDraft(runId)).toBeNull();
		await stub.removeEvaluationDraft(runId);
	});

	it.each([
		["running", false],
		["succeeded", false],
		["stopped", false],
		["refused", false],
		["failed", true],
		["interrupted", true],
		["step-limit", true],
	] as const)("checks eligibility for a %s run", async (status, eligible) => {
		const { stub, runId } = await turn();
		if (status !== "running")
			expect(await stub.finishRun(runId, { ...finished, status })).toBe(true);
		expect(await stub.saveEvaluationDraft(runId)).toEqual(
			eligible ? { runId, createdAt: expect.any(Number) } : null,
		);
	});

	it("accepts a successful run with a recorded pull request", async () => {
		const { stub, runId } = await turn();
		await stub.recordRunPullRequest(runId, {
			repository: "acme/site",
			number: 12,
			url: "https://github.com/acme/site/pull/12",
			branch: "gateweave/conversation-1",
		});
		expect(await stub.saveEvaluationDraft(runId)).toBeNull();
		await stub.finishRun(runId, finished);
		expect(await stub.saveEvaluationDraft(runId)).toEqual({ runId, createdAt: expect.any(Number) });
	});

	it("freezes draft writes and carries saved drafts with a move", async () => {
		const { stub, runId, conversation } = await turn();
		await stub.finishRun(runId, { ...finished, status: "interrupted" });
		await stub.removeConversation(conversation, ADA);
		// As the app does once it has cleared the conversation's object.
		await stub.conversationsCleared([conversation]);
		const draft = await stub.saveEvaluationDraft(runId);
		expect(draft).toEqual({ runId, createdAt: expect.any(Number) });

		const token = crypto.randomUUID();
		expect(await stub.moveOut(token, "eu")).toMatchObject({ frozen: true });
		await runInDurableObject(stub, (instance) => {
			expect(() => instance.saveEvaluationDraft(runId)).toThrow(MOVING_MESSAGE);
			expect(() => instance.removeEvaluationDraft(runId)).toThrow(MOVING_MESSAGE);
		});
		expect(await stub.getEvaluationDraft(runId)).toEqual(draft);
		expect(await stub.moveThaw(token)).toBe("thawed");

		const destination = registry();
		expect(
			await moveWorkspace(
				{
					registry: { from: stub, to: destination },
					conversation: () => {
						throw new Error("Expected no conversations to move");
					},
					from: "",
					to: "eu",
					record: async () => {},
				},
				{ retryMs: 1 },
			),
		).toMatchObject({ moved: true });
		expect(await destination.getEvaluationDraft(runId)).toEqual(draft);
	});

	const migration = migrations.journal.entries.at(-1);
	it.runIf(migration?.tag === "0063_evaluation_drafts")(
		"migrates a workspace with preexisting runs without backfilling",
		async () => {
			const { stub, runId } = await turn();
			await stub.finishRun(runId, { ...finished, status: "failed" });
			const before = await stub.getRun(runId);
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec("DROP TABLE evaluation_drafts");
				storage.sql.exec(
					"DELETE FROM __drizzle_migrations WHERE created_at = ?",
					migration?.when ?? 0,
				);
			});
			await runInDurableObject(stub, (_instance, state) => state.abort("restart")).catch(() => {});
			const fresh = env.REGISTRY.get(stub.id);
			expect(await fresh.getRun(runId)).toEqual(before);
			expect(await fresh.getEvaluationDraft(runId)).toBeNull();
			expect(await fresh.saveEvaluationDraft(runId)).toEqual({
				runId,
				createdAt: expect.any(Number),
			});
		},
	);
});

describe("runs", () => {
	it("does not read starting revisions from a sealed registry on the older schema", async () => {
		const { stub, runId } = await turn();
		await stub.finishRun(runId, { ...finished, status: "failed" });
		await runInDurableObject(stub, (_instance, { storage }) => {
			storage.sql.exec("ALTER TABLE runs DROP COLUMN starting_revision");
		});
		const token = crypto.randomUUID();
		expect(await stub.moveOut(token, "eu")).toMatchObject({ frozen: true });
		await stub.moveSeal(token, "eu");
		expect(await stub.getRunStartingRevision(runId)).toBeNull();
	});

	const latest = migrations.journal.entries.at(-1);
	it.runIf(latest?.tag === "0064_sudden_madame_web")(
		"adds the starting revision column without backfilling existing runs or drafts",
		async () => {
			const { stub, runId } = await turn();
			await stub.finishRun(runId, { ...finished, status: "failed" });
			const before = await stub.getRun(runId);
			const draft = await stub.saveEvaluationDraft(runId);
			await runInDurableObject(stub, (_instance, { storage }) => {
				storage.sql.exec("ALTER TABLE runs DROP COLUMN starting_revision");
				storage.sql.exec(
					"DELETE FROM __drizzle_migrations WHERE created_at = ?",
					latest?.when ?? 0,
				);
			});
			await runInDurableObject(stub, (_instance, state) => state.abort("restart")).catch(() => {});
			const fresh = env.REGISTRY.get(stub.id);
			expect(await fresh.getRun(runId)).toEqual(before);
			expect(await fresh.getEvaluationDraft(runId)).toEqual(draft);
			expect(await fresh.getRunStartingRevision(runId)).toBeNull();
		},
	);

	it("keeps a reserved estimate when the final cost is unknown, before and after expiry", async () => {
		const stub = registry();
		await runInDurableObject(stub, (instance) => {
			const bindings = (instance as unknown as { env: object }).env;
			Object.defineProperty(instance, "env", {
				value: { ...bindings, SANDBOX_TURN_COST: "0.25" },
				configurable: true,
			});
		});
		const first = await turn(stub);
		expect(await stub.finishRun(first.runId, { ...finished, cost: null })).toBe(true);
		expect((await stub.getRun(first.runId))?.cost).toBe(250_000);
		expect(await stub.finishRun(first.runId, finished)).toBe(false);

		const expired = await turn(stub);
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			state.storage.sql.exec(
				"UPDATE runs SET started_at = ? WHERE id = ?",
				Date.now() - RUN_TIMEOUT,
				expired.runId,
			);
		});
		expect((await stub.getRun(expired.runId))?.cost).toBe(250_000);
		expect(await stub.finishRun(expired.runId, { ...finished, cost: null })).toBe(true);
		expect((await stub.getRun(expired.runId))?.cost).toBe(250_000);
		expect(await stub.finishRun(expired.runId, finished)).toBe(false);
		expect((await stub.runUsage(0)).cost).toBe(500_000);

		const known = await turn(stub);
		expect(await stub.finishRun(known.runId, { ...finished, cost: 0 })).toBe(true);
		expect((await stub.getRun(known.runId))?.cost).toBe(0);
		const late = await turn(stub);
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			state.storage.sql.exec(
				"UPDATE runs SET started_at = ? WHERE id = ?",
				Date.now() - RUN_TIMEOUT,
				late.runId,
			);
		});
		expect(await stub.finishRun(late.runId, finished)).toBe(true);
		expect((await stub.getRun(late.runId))?.cost).toBe(finished.cost);
	});

	it("does not count a run still going as one without prices", async () => {
		const stub = registry();
		await turn(stub);

		expect(await stub.runUsage(0)).toMatchObject({ runs: 1, unpriced: 0 });
	});

	it("counts only successful runs whose cost was reported in the workspace average", async () => {
		const stub = registry();
		const reported = await turn(stub);
		await stub.finishRun(reported.runId, { ...finished, cost: 100 });

		const fallback = await turn(stub);
		await stub.finishRun(fallback.runId, { ...finished, cost: null });

		const unpriced = await turn(stub);
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			state.storage.sql.exec("UPDATE runs SET reserved_cost = NULL WHERE id = ?", unpriced.runId);
		});
		await stub.finishRun(unpriced.runId, { ...finished, cost: null });

		expect(await stub.getRun(reported.runId)).toMatchObject({ cost: 100, costReported: true });
		// The test deployment reserves $0.01 for a turn; that fallback stays an estimate,
		// not a priced success.
		expect(await stub.getRun(fallback.runId)).toMatchObject({ cost: 10_000, costReported: false });
		expect(await stub.getRun(unpriced.runId)).toMatchObject({ cost: null, costReported: false });
		expect(await stub.runUsage(0)).toMatchObject({
			runs: 3,
			succeeded: 3,
			pricedSuccesses: 1,
			succeededCost: 100,
			cost: 10_100,
			unpriced: 1,
		});
	});

	it("count a running turn's reservation in the period it started in, where its cost lands", async () => {
		const { stub, runId } = await turn();
		const row = await runInDurableObject(stub, (_instance: RegistryDO, state) =>
			state.storage.sql
				.exec<{ startedAt: number; reserved: number }>(
					"SELECT started_at AS startedAt, reserved_cost AS reserved FROM runs WHERE id = ?",
					runId,
				)
				.one(),
		);
		expect(row.reserved).toBeGreaterThan(0);
		const counts = await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const db = drizzle(state.storage, { schema });
			return {
				keyedIn: keyedProviderReserved(db, row.startedAt - 1, row.startedAt + 60_000),
				keyedAfter: keyedProviderReserved(db, row.startedAt + 1, row.startedAt + 60_000),
				providerIn: providerReserved(db, ["anthropic"], row.startedAt - 1, row.startedAt + 60_000),
				providerAfter: providerReserved(
					db,
					["anthropic"],
					row.startedAt + 1,
					row.startedAt + 60_000,
				),
			};
		});
		expect(counts.keyedIn).toBe(row.reserved);
		expect(counts.providerIn).toBe(row.reserved);
		// A period that starts after the run does not carry its reservation: once it ends,
		// its cost lands in the period it started in too.
		expect(counts.keyedAfter).toBe(0);
		expect(counts.providerAfter).toBe(0);

		await stub.finishRun(runId, finished);
		const costs = await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const db = drizzle(state.storage, { schema });
			return {
				inPeriod: keyedProviderCost(db, row.startedAt - 1, row.startedAt + 60_000),
				afterStart: keyedProviderCost(db, row.startedAt + 1, row.startedAt + 60_000),
			};
		});
		expect(costs.inPeriod).toBe(finished.cost);
		expect(costs.afterStart).toBe(0);
	});

	it("project a running sandbox to its ceiling as one merged interval per period", async () => {
		const { stub, runId } = await turn();
		// A turn that starts five minutes before the boundary with a ten-minute ceiling: the
		// fallback admission estimate stretches it to its ceiling first and adds the idle tail
		// after, so no future second counts both as measured tail and as unspent reservation.
		const boundary = 1_800_000_000_000;
		const startedAt = boundary - 300_000;
		const now = boundary - 60_000;
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			state.storage.sql.exec(
				"UPDATE runs SET sandbox = 1, reserved_seconds = 600, started_at = ? WHERE id = ?",
				startedAt,
				runId,
			);
		});
		const estimate = await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const db = drizzle(state.storage, { schema });
			return {
				before: sandboxSeconds(
					db,
					boundary - 600_000,
					boundary,
					now,
					5,
					undefined,
					undefined,
					true,
				),
				after: sandboxSeconds(db, boundary, boundary + 600_000, now, 5, undefined, undefined, true),
			};
		});
		// Before the boundary the turn can physically occupy only its first five minutes there:
		// the ceiling reaches five minutes into the new period, and the five idle minutes after
		// it cannot start while the turn is still going.
		expect(estimate.before).toBe(300);
		// After it: the five minutes of ceiling left, then the five idle minutes.
		expect(estimate.after).toBe(600);
	});

	it("has a wiki wait for running turns that hold the whole cap, which is not used up yet", async () => {
		const stub = registry();
		await runInDurableObject(stub, (instance) => {
			const bindings = (instance as unknown as { env: object }).env;
			Object.defineProperty(instance, "env", {
				value: { ...bindings, SANDBOX_TURN_COST: "0.25", WIKI: { create: async () => {} } },
				configurable: true,
			});
		});
		const { runId } = await turn(stub);
		await stub.setModelKeyCaps({ daily: "", monthly: "0.25" });
		const start = () =>
			stub.startWiki(
				crypto.randomUUID(),
				{ provider: "anthropic", model: "claude-sonnet-5-5" },
				ADA,
			);
		expect(await start()).toMatchObject({
			message: expect.stringMatching(/^Running turns hold the rest of .*cannot be written yet/),
		});

		// Once the turn ended below what it held, the cap is no longer in the way.
		await stub.finishRun(runId, finished);
		expect(await start()).not.toMatchObject({ message: expect.stringMatching(/cap/) });
	});

	it("keeps unknown cost null when a legacy run reserved no cost", async () => {
		const { stub, runId } = await turn();
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			state.storage.sql.exec("UPDATE runs SET reserved_cost = NULL WHERE id = ?", runId);
		});
		expect(await stub.finishRun(runId, { ...finished, cost: null })).toBe(true);
		expect((await stub.getRun(runId))?.cost).toBeNull();
	});

	it("open when a turn calls the model, and close once with what it used", async () => {
		const { stub, agent, conversation, runId } = await turn();
		expect(await stub.getRun(runId)).toMatchObject({
			id: runId,
			agentId: agent.id,
			agentName: "Reviewer",
			conversationId: conversation,
			startedBy: ADA,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			status: "running",
			steps: 0,
			cost: null,
			endedAt: null,
		});

		expect(await stub.finishRun(runId, finished)).toBe(true);
		expect(await stub.getRun(runId)).toMatchObject(finished);
		// The first report wins: a late one from the same turn changes nothing.
		expect(await stub.finishRun(runId, { ...finished, status: "failed", error: "Late" })).toBe(
			false,
		);
		expect((await stub.getRun(runId))?.status).toBe("succeeded");
	});

	it("carry the pull request their turn opened, while they go", async () => {
		const { stub, runId } = await turn();
		expect((await stub.getRun(runId))?.pullRequest).toBeNull();
		const pullRequest = {
			repository: "acme/site",
			number: 12,
			url: "https://github.com/acme/site/pull/12",
			branch: "gateweave/conversation-1",
		};
		expect(await stub.recordRunPullRequest(runId, pullRequest)).toBe(true);
		expect((await stub.getRun(runId))?.pullRequest).toEqual(pullRequest);

		await stub.finishRun(runId, finished);
		expect(
			await stub.recordRunPullRequest(runId, {
				...pullRequest,
				number: 13,
				url: "https://github.com/acme/site/pull/13",
			}),
		).toBe(false);
		expect((await stub.getRun(runId))?.pullRequest).toEqual(pullRequest);
	});

	it("take a late pull request on a run closed without hearing from it", async () => {
		const { stub, runId } = await turn();
		await runInDurableObject(stub, (_instance, { storage }) => {
			storage.sql.exec(
				"UPDATE runs SET started_at = ? WHERE id = ?",
				Date.now() - 7_200_000,
				runId,
			);
		});
		expect(await stub.getRun(runId)).toMatchObject({ status: "interrupted", endedAt: null });
		const pullRequest = {
			repository: "acme/site",
			number: 12,
			url: "https://github.com/acme/site/pull/12",
		};
		expect(await stub.recordRunPullRequest(runId, pullRequest)).toBe(true);
		expect(await stub.finishRun(runId, finished)).toBe(true);
		expect(await stub.getRun(runId)).toMatchObject({ status: "succeeded", pullRequest });
	});

	it("are not opened for a turn that cannot call the model", async () => {
		const stub = registry();
		const agent = await stub.createAgent({
			name: "Reviewer",
			description: null,
			provider: "anthropic",
			model: "claude-sonnet-5-5",
			instructions: null,
		});
		const conversation = (await stub.startConversation(agent.id, ADA))?.id ?? "";
		expect(await stub.beginTurn(conversation, "Hello")).toHaveProperty("status", "refused");
		expect(await stub.listRuns()).toEqual([]);
	});

	it("list the latest first, everyone's or one member's, a page at a time", async () => {
		const { stub, runId: first } = await turn();
		const { runId: second } = await turn(stub, GRACE);
		const all = await stub.listRuns();
		expect(all.map((run) => run.id)).toEqual([second, first]);
		expect((await stub.listRuns({ startedBy: ADA })).map((run) => run.id)).toEqual([first]);
		const [latest, last] = all;
		if (!latest || !last) throw new Error("Expected two runs");
		expect((await stub.listRuns({ before: latest })).map((run) => run.id)).toEqual([first]);
		expect(await stub.listRuns({ before: last })).toEqual([]);
	});

	it("outlive their conversation, which keeps the workspace's usage counted", async () => {
		const { stub, conversation, runId } = await turn();
		await stub.finishRun(runId, finished);
		const { runId: priceless } = await turn(stub);
		await stub.finishRun(priceless, {
			...finished,
			status: "failed" as const,
			cost: 10_000,
			inputTokens: 10,
			outputTokens: 5,
		});
		const { runId: unknown } = await turn(stub);
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			state.storage.sql.exec("UPDATE runs SET reserved_cost = NULL WHERE id = ?", unknown);
		});
		await stub.finishRun(unknown, {
			...finished,
			cost: null,
			inputTokens: 100,
			outputTokens: 50,
		});

		expect(await stub.removeConversation(conversation, ADA)).toEqual([conversation]);
		expect((await stub.getRun(runId))?.conversationId).toBeNull();
		expect(await stub.runUsage(0)).toEqual({
			runs: 3,
			succeeded: 2,
			pricedSuccesses: 1,
			succeededCost: 5_200,
			inputTokens: 1_310,
			outputTokens: 355,
			cost: 15_200,
			unpriced: 1,
		});
		expect(await stub.runUsage(Date.now() + 60_000)).toEqual({
			runs: 0,
			succeeded: 0,
			pricedSuccesses: 0,
			succeededCost: 0,
			inputTokens: 0,
			outputTokens: 0,
			cost: 0,
			unpriced: 0,
		});
	});

	it("that never report back are closed as interrupted after an hour", async () => {
		const { stub, runId } = await turn();
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			state.storage.sql.exec(
				"UPDATE runs SET started_at = ? WHERE id = ?",
				Date.now() - 61 * 60 * 1000,
				runId,
			);
		});
		expect(await stub.getRun(runId)).toMatchObject({ status: "interrupted", endedAt: null });

		// Its conversation, waking later, still knows what the run used, and says so once.
		const late = { ...finished, status: "interrupted" as const };
		expect(await stub.finishRun(runId, late)).toBe(true);
		expect(await stub.getRun(runId)).toMatchObject({
			status: "interrupted",
			endedAt: late.endedAt,
			inputTokens: late.inputTokens,
			cost: late.cost,
		});
		expect(await stub.finishRun(runId, finished)).toBe(false);
	});

	it("close exactly at their expiry boundary while a newer run still counts", async () => {
		const first = await turn();
		const second = await turn(first.stub);
		const now = Date.now();
		const clock = vi.spyOn(Date, "now").mockReturnValue(now);
		try {
			await runInDurableObject(first.stub, (_instance: RegistryDO, state) => {
				state.storage.sql.exec(
					"UPDATE runs SET started_at = ? WHERE id = ?",
					now - RUN_TIMEOUT,
					first.runId,
				);
				state.storage.sql.exec(
					"UPDATE runs SET started_at = ? WHERE id = ?",
					now - RUN_TIMEOUT + 1,
					second.runId,
				);
			});
			expect(await first.stub.getRun(first.runId)).toMatchObject({
				status: "interrupted",
				endedAt: null,
			});
			expect(await first.stub.getRun(second.runId)).toMatchObject({ status: "running" });
			// A second sweep sees no running boundary run again.
			expect(await first.stub.getRun(first.runId)).toMatchObject({ status: "interrupted" });
		} finally {
			clock.mockRestore();
		}
	});

	it("refuse a report that is not one", async () => {
		const { stub, runId } = await turn();
		await runInDurableObject(stub, (instance: RegistryDO) => {
			expect(() =>
				instance.finishRun(runId, { ...finished, status: "running" } as never),
			).toThrow();
			expect(() => instance.finishRun(runId, { ...finished, inputTokens: -1 })).toThrow();
		});
	});

	it("migration marks only old costs that cannot be reservation fallbacks as reported", async () => {
		const stub = registry();
		const rows = {
			reportedDifferent: (await turn(stub)).runId,
			ambiguousFallback: (await turn(stub)).runId,
			legacyReported: (await turn(stub)).runId,
			unknown: (await turn(stub)).runId,
		};
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const set = (id: string, cost: number | null, reserved: number | null) => {
				state.storage.sql.exec(
					"UPDATE runs SET status = 'succeeded', cost = ?, reserved_cost = ?, ended_at = 1 WHERE id = ?",
					cost,
					reserved,
					id,
				);
			};
			set(rows.reportedDifferent, 123, 10_000);
			set(rows.ambiguousFallback, 10_000, 10_000);
			set(rows.legacyReported, 456, null);
			set(rows.unknown, null, 10_000);

			state.storage.sql.exec("ALTER TABLE runs DROP COLUMN cost_reported");
			const entry = migrations.journal.entries.find(({ tag }) => tag === "0055_real_red_wolf");
			const sql = migrations.migrations[`m${String(entry?.idx).padStart(4, "0")}`] ?? "";
			expect(sql).toContain("cost_reported");
			for (const statement of sql.split("--> statement-breakpoint")) {
				state.storage.sql.exec(statement);
			}
		});

		const marked = await runInDurableObject(stub, (_instance: RegistryDO, state) =>
			state.storage.sql
				.exec<{ id: string; reported: number }>(
					"SELECT id, cost_reported AS reported FROM runs ORDER BY id",
				)
				.toArray(),
		);
		const byId = new Map(marked.map((row) => [row.id, row.reported]));
		expect(byId.get(rows.reportedDifferent)).toBe(1);
		expect(byId.get(rows.ambiguousFallback)).toBe(0);
		expect(byId.get(rows.legacyReported)).toBe(1);
		expect(byId.get(rows.unknown)).toBe(0);
	});
});

describe("replays", () => {
	const ended = { ...finished, steps: 3 };

	it("keeps the order and nested totals of more than 100 replays", async () => {
		const { stub, runId, agent } = await turn();
		await stub.finishRun(runId, ended);
		const ids = Array.from({ length: 101 }, (_, i) => `replay-${i}`);
		await runInDurableObject(stub, (_instance: RegistryDO, state) => {
			const db = drizzle(state.storage, { schema });
			const base = {
				agentId: agent.id,
				startedBy: ADA,
				provider: "anthropic",
				model: "claude-sonnet-5-5",
				status: "succeeded",
				inputTokens: 10,
			} as const;
			for (const [startedAt, id] of ids.entries()) {
				db.insert(schema.runs)
					.values({ ...base, id, replayOf: runId, startedAt })
					.run();
			}
			const last = ids.at(-1);
			db.insert(schema.runs)
				.values({
					...base,
					id: "child",
					startedAt: 101,
					rootRunId: last,
					parentRunId: last,
				})
				.run();
		});
		const replays = await stub.listReplays(runId);
		expect(replays.map((run) => run.id)).toEqual(ids);
		expect(replays[0]?.total).toMatchObject({ runs: 1, inputTokens: 10 });
		expect(replays.at(-1)?.total).toMatchObject({ runs: 2, inputTokens: 20 });
	});

	it("start a conversation whose first run links back to the run it replays", async () => {
		const { stub, agent, conversation, runId } = await turn();
		await stub.finishRun(runId, ended);

		const replay = await stub.replayRun(runId, 1, ADA, false);
		if ("status" in replay) throw new Error(replay.message);
		expect(replay.conversationId).not.toBe(conversation);
		const first = await stub.beginTurn(replay.conversationId, "Hello");
		if ("status" in first) throw new Error(first.message);
		expect(await stub.getRun(first.runId)).toMatchObject({
			agentId: agent.id,
			startedBy: ADA,
			replayOf: runId,
		});
		// Only the first run of the replay is one: the conversation goes on as any other.
		await stub.finishRun(first.runId, finished);
		const next = await stub.beginTurn(replay.conversationId, "And then?");
		if ("status" in next) throw new Error(next.message);
		expect((await stub.getRun(next.runId))?.replayOf).toBeNull();

		expect((await stub.listReplays(runId)).map((run) => run.id)).toEqual([first.runId]);
		expect((await stub.getRun(runId))?.replayOf).toBeNull();
	});

	it("are only for whoever started the run, a step it had, once it ended", async () => {
		const { stub, runId } = await turn();
		const refusal = (outcome: object) => ("message" in outcome ? outcome.message : null);
		expect(refusal(await stub.replayRun(runId, 0, ADA, false))).toBe(
			"Wait for the run to end before replaying it",
		);
		await stub.finishRun(runId, ended);
		expect(refusal(await stub.replayRun(runId, 0, GRACE, false))).toContain(
			"Only whoever started a run can replay it",
		);
		// An admin reads a person's run, not their conversation's words: no replay either.
		expect(refusal(await stub.replayRun(runId, 0, GRACE, true))).toContain(
			"Only whoever started a run can replay it",
		);
		expect(refusal(await stub.replayRun(runId, 3, ADA, false))).toBe("The run has no such step");
		expect(refusal(await stub.replayRun("missing", 0, ADA, false))).toContain("Only whoever");
		expect(await stub.replayRun(runId, 2, ADA, false)).toHaveProperty("conversationId");
	});

	it("are refused for an agent whose engine runs in the sandbox", async () => {
		const { stub, agent, runId } = await turn();
		await stub.finishRun(runId, ended);
		await runInDurableObject(stub, (instance: RegistryDO) => {
			const { env: settings } = instance as unknown as { env: Record<string, unknown> };
			settings.SANDBOX = {};
			try {
				instance.updateAgent(
					agent.id,
					v.parse(agentDefinitionInput, {
						name: "Reviewer",
						description: null,
						provider: "anthropic",
						model: "claude-sonnet-5-5",
						instructions: null,
						sandbox: true,
						engine: "claude-code",
					}),
					agent.updatedAt,
				);
			} finally {
				delete settings.SANDBOX;
			}
		});
		expect(await stub.replayRun(runId, 0, ADA, false)).toMatchObject({
			status: "refused",
			message: "Reviewer runs in the sandbox's claude-code, whose runs cannot be replayed yet",
		});
	});
});
