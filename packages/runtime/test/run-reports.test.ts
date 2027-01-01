import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { RegistryDO as BaseRegistryDO } from "@gateweave/agents-registry";
import { getAgentByName } from "agents";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationName } from "../src";
import { queueRunReport, RUN_REPORT_ATTEMPTS, sendRunReports } from "../src/run-report-outbox";
import { RunnerSandbox } from "../src/sandbox";
import type { Sql } from "../src/trace";
import { anthropicStream, ask, connect, fakeModel, KEY } from "./support";

afterEach(() => {
	vi.restoreAllMocks();
});

async function conversation(provider: "anthropic" | "workers-ai" = "anthropic") {
	const workspaceId = crypto.randomUUID();
	const registry = env.REGISTRY.getByName(workspaceId);
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const agent = await registry.createAgent({
		name: "Builder",
		description: null,
		provider,
		model: provider === "anthropic" ? "claude-sonnet-5-5" : "@cf/moonshotai/kimi-k2.6",
		instructions: null,
	});
	const started = await registry.startConversation(agent.id, "user-ada");
	const stub = await getAgentByName(
		env.CONVERSATIONS,
		conversationName(workspaceId, started?.id ?? ""),
	);
	return { registry, stub };
}

/** What the registry would tell the app, of the runs alone. */
function healthCalls() {
	const told: string[] = [];
	const proto = BaseRegistryDO.prototype as unknown as {
		alarmStepFailed(step: string, inARow: number): Promise<void>;
		alarmStepWorked(step: string, inARow: number): Promise<void>;
	};
	vi.spyOn(proto, "alarmStepFailed").mockImplementation(async (step, inARow) => {
		if (step === "runs") told.push(`failed ${inARow}`);
	});
	vi.spyOn(proto, "alarmStepWorked").mockImplementation(async (step, inARow) => {
		if (step === "runs") told.push(`worked ${inARow}`);
	});
	return told;
}

describe("a run's end the registry did not take", () => {
	it("waits in the conversation and is written on the retry", async () => {
		const lost = vi.spyOn(BaseRegistryDO.prototype, "finishRun").mockImplementationOnce(() => {
			throw new Error("the registry is restarting");
		});
		vi.spyOn(console, "error").mockImplementation(() => {});
		fakeModel(() => anthropicStream("Done."));
		const { registry, stub } = await conversation();
		const socket = await connect(stub);
		await ask(socket, "Go.");
		socket.close();
		await vi.waitFor(() => expect(lost).toHaveBeenCalled());
		expect((await registry.listRuns())[0]?.status).toBe("running");

		await runInDurableObject(stub, (_instance, { storage }) => {
			storage.sql.exec("UPDATE run_report_outbox SET next_at = 0");
			storage.sql.exec(
				"UPDATE cf_agents_jobs SET time = ? WHERE fn = ?",
				Date.now() - 1,
				"retryRunReports",
			);
		});
		await runDurableObjectAlarm(stub);

		expect((await registry.listRuns())[0]?.status).toBe("succeeded");
	});

	it("goes after the run's pull request, and is given up in the end", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const { stub } = await conversation();
		await runInDurableObject(stub, async (instance) => {
			await instance.retryRunReports();
			const sql = instance.sql.bind(instance) as Sql;
			queueRunReport(sql, "run", { kind: "finish", payload: {} as never }, 1000);
			queueRunReport(sql, "run", { kind: "pull-request", payload: {} as never }, 1000);
			const sent: string[] = [];
			let now = 1000;
			const refuse = async (_run: string, report: { kind: string }) => {
				sent.push(report.kind);
				if (report.kind === "pull-request") throw new Error("down");
			};
			for (let attempt = 1; attempt < RUN_REPORT_ATTEMPTS; attempt += 1) {
				now = (await sendRunReports(sql, refuse, undefined, now)) ?? 0;
			}
			expect(new Set(sent)).toEqual(new Set(["pull-request"]));
			const down = async () => {
				throw new Error("down");
			};
			// The last try of the pull request, then the first of the run's end, which has its own.
			const refuseAll = async (run: string, report: { kind: string }) => {
				await refuse(run, report);
				await down();
			};
			const next = await sendRunReports(sql, refuseAll, undefined, now);
			expect(sent.at(-1)).toBe("finish");
			expect(next).not.toBeNull();
			expect(await sendRunReports(sql, refuse, undefined, next ?? 0)).toBeNull();
		});
	});
});

describe("runs that fail for a fault of the server's", () => {
	it("reach the health page when Workers AI refuses the server's token, until one works", async () => {
		const told = healthCalls();
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		let refused = true;
		fakeModel(() =>
			refused
				? Response.json({ errors: [] }, { status: 401 })
				: new Response(
						`data: ${JSON.stringify({
							id: "c",
							object: "chat.completion.chunk",
							created: 1,
							model: "m",
							choices: [{ index: 0, delta: { content: "Hi." }, finish_reason: "stop" }],
						})}\n\ndata: [DONE]\n\n`,
						{ headers: { "content-type": "text/event-stream" } },
					),
		);
		const { registry, stub } = await conversation("workers-ai");
		const socket = await connect(stub);
		await ask(socket, "Go.");
		await vi.waitFor(() => expect(told).toEqual(["failed 1"]));
		await ask(socket, "Again.");
		await vi.waitFor(() => expect(told).toEqual(["failed 1", "failed 2"]));
		expect(logged).toHaveBeenCalledWith("A run failed", {
			runId: expect.any(String),
			fault: "model-token",
		});

		refused = false;
		await ask(socket, "Now?");
		socket.close();
		await vi.waitFor(() => expect(told).toEqual(["failed 1", "failed 2", "worked 2"]));
		expect((await registry.listRuns())[0]?.status).toBe("succeeded");
	});

	it("say nothing of a key of the workspace's own that the provider refuses", async () => {
		const told = healthCalls();
		vi.spyOn(console, "error").mockImplementation(() => {});
		fakeModel(() => Response.json({ error: {} }, { status: 401 }));
		const { registry, stub } = await conversation();
		const socket = await connect(stub);
		await ask(socket, "Go.");
		socket.close();
		await vi.waitFor(async () => expect((await registry.listRuns())[0]?.status).toBe("failed"));
		expect(told).toEqual([]);
	});

	it("include a sandbox that will not start, until one does", async () => {
		const told = healthCalls();
		vi.spyOn(console, "error").mockImplementation(() => {});
		const workspaceId = crypto.randomUUID();
		const host = env.REGISTRY.getByName(crypto.randomUUID());
		let broken = true;
		const start = (conversationId: string) =>
			runInDurableObject(host, async (_instance, state) => {
				const waits: Promise<unknown>[] = [];
				const container = {
					running: false,
					images: { sandbox: "image" },
					start() {
						if (broken) throw new Error("no capacity");
					},
					async interceptOutboundHttp() {},
					async interceptAllOutboundHttp() {},
					async interceptOutboundHttps() {},
					async setInactivityTimeout() {},
				};
				// The host's own state, which the constructor insists on, with a container of the test's.
				for (const [name, value] of Object.entries({
					id: { name: conversationName(workspaceId, conversationId) },
					container,
					exports: { SandboxOutbound: () => ({}) },
					waitUntil: (work: Promise<unknown>) => waits.push(work),
				})) {
					Object.defineProperty(state, name, { value, configurable: true });
				}
				const sandbox = new RunnerSandbox(state as never, env as never);
				await (sandbox as unknown as { readFile(path: string): Promise<unknown> })
					.readFile("/workspace/x")
					.catch(() => {});
				await Promise.all(waits);
			});

		await start("one");
		await start("two");
		expect(told).toEqual(["failed 1", "failed 2"]);
		broken = false;
		await start("three");
		expect(told).toEqual(["failed 1", "failed 2", "worked 2"]);
	});
});
