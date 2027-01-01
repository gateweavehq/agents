import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RegistryDO } from "../src";
import * as schema from "../src/db/schema";
import type { AlarmStep } from "../src/registry-do";
import { queueTrackReport } from "../src/track-report-outbox";

// What the alarm tells the app when a step goes through its items and none of them works.

const ADA = "user-ada";
const HEAD = "a".repeat(40);
const DAY = 86_400_000;

afterEach(() => {
	vi.restoreAllMocks();
});

type Internals = {
	holdAlarms(): Promise<void>;
	alarmNow(): Promise<void>;
	alarmStepFailed(step: AlarmStep, inARow: number): Promise<void>;
	alarmStepWorked(step: AlarmStep, inARow: number): Promise<void>;
	beforeAlarmStep(step: AlarmStep): Promise<void>;
	startTriggerTurn(): Promise<unknown>;
	startReviewTurn(): Promise<unknown>;
	env: Record<string, unknown>;
};

const registry = async (name: string = crypto.randomUUID()) => {
	const stub = env.REGISTRY.getByName(name);
	await (stub as unknown as Internals).holdAlarms();
	return stub;
};
type Stub = Awaited<ReturnType<typeof registry>>;

/** Runs the alarm once, and says what it told the app. */
async function alarm(
	stub: Stub,
	prepare: (instance: Internals, state: DurableObjectState) => void = () => {},
) {
	return runInDurableObject(stub, async (instance: RegistryDO, state) => {
		const inside = instance as unknown as Internals;
		const failed: [AlarmStep, number][] = [];
		const worked: [AlarmStep, number][] = [];
		inside.alarmStepFailed = async (step, inARow) => {
			failed.push([step, inARow]);
		};
		inside.alarmStepWorked = async (step, inARow) => {
			worked.push([step, inARow]);
		};
		prepare(inside, state);
		await inside.alarmNow();
		return { failed, worked };
	});
}

const agentOf = (stub: Stub, name: string, sandbox = false) =>
	stub.createAgent({
		name,
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
		sandbox,
	});

async function withSchedule() {
	const stub = await registry();
	const agent = await agentOf(stub, "Nightly agent");
	const made = await stub.createScheduledTrigger(
		{
			name: "Nightly",
			target: { kind: "agent", agentId: agent.id },
			prompt: "Look at the queue",
			schedule: { cron: "0 9 * * *", timeZone: "UTC" },
		},
		ADA,
	);
	if ("status" in made) throw new Error(made.message);
	return stub;
}

const dueNow = (state: DurableObjectState) => {
	state.storage.sql.exec("UPDATE triggers SET next_run_at = 1");
};
const broken = async () => {
	throw new Error("the runtime is broken");
};

describe("scheduled runs", () => {
	it("fail the step when every start threw, and count the runs in a row", async () => {
		const stub = await withSchedule();
		const start = (instance: Internals, state: DurableObjectState) => {
			instance.startTriggerTurn = broken;
			dueNow(state);
		};
		expect((await alarm(stub, start)).failed).toEqual([["schedules", 1]]);
		// An alarm with nothing due says nothing either way.
		expect(await alarm(stub)).toEqual({ failed: [], worked: [] });
		expect((await alarm(stub, start)).failed).toEqual([["schedules", 2]]);
		const again = await alarm(stub, (instance, state) => {
			instance.startTriggerTurn = async () => ({ runId: "run" });
			dueNow(state);
		});
		expect(again).toEqual({ failed: [], worked: [["schedules", 2]] });
	});

	it("keep their failures in mind when the step itself threw in between", async () => {
		const stub = await withSchedule();
		await alarm(stub, (instance, state) => {
			instance.startTriggerTurn = broken;
			dueNow(state);
		});
		const threw = await alarm(stub, (instance) => {
			const before = instance.beforeAlarmStep;
			instance.beforeAlarmStep = async (step) => {
				instance.beforeAlarmStep = step === "schedules" ? before : instance.beforeAlarmStep;
				if (step === "schedules") throw new Error("the database is away");
			};
		});
		expect(threw.failed).toEqual([["schedules", 2]]);
		// Its next turn finds nothing due, which does not show that runs start again.
		const idle = await alarm(stub, (_instance, state) => {
			state.storage.kv.delete("alarm-step-failed:schedules");
		});
		expect(idle).toEqual({ failed: [], worked: [] });
	});

	it("do not fail the step for a refusal the runtime answers", async () => {
		const stub = await withSchedule();
		const told = await alarm(stub, (instance, state) => {
			instance.startTriggerTurn = async () => ({ runId: null, error: "Refused" });
			dueNow(state);
		});
		expect(told.failed).toEqual([]);
	});
});

describe("reviews", () => {
	it("fail the step when every start threw", async () => {
		const stub = await registry();
		await stub.saveProviderKey({ provider: "anthropic", key: "sk-ant-api03-abcdefgh" }, "Ada");
		await stub.syncRepositories([repository]);
		const builder = await agentOf(stub, "Builder");
		const reviewer = await agentOf(stub, "Reviewer", true);
		const made = await stub.createReviewTrigger(
			{ name: "Review", prompt: "Review it", target: { kind: "agent", agentId: reviewer.id } },
			ADA,
		);
		if ("status" in made) throw new Error(made.message);
		const conversation = (await stub.startConversation(builder.id, ADA))?.id ?? "";
		const begun = await stub.beginTurn(conversation, "Build it");
		if ("status" in begun) throw new Error(begun.message);
		await stub.recordRunPullRequest(begun.runId, {
			repository: "acme/site",
			number: 12,
			url: "https://github.com/acme/site/pull/12",
			head: HEAD,
		});
		await stub.finishRun(begun.runId, {
			status: "succeeded",
			error: null,
			steps: 1,
			inputTokens: 1,
			outputTokens: 1,
			cachedInputTokens: 0,
			cost: null,
			endedAt: Date.now() + 1_000,
		});
		const told = await alarm(stub, (instance, state) => {
			Object.assign(instance.env, {
				SANDBOX: {},
				GITHUB_APP_ID: "1",
				GITHUB_APP_PRIVATE_KEY: "unused",
			});
			instance.startReviewTurn = broken;
			state.storage.sql.exec("UPDATE pull_request_reviews SET next_attempt_at = 1");
		});
		expect(told.failed).toContainEqual(["reviews", 1]);
	});
});

const repository = {
	provider: "github" as const,
	externalId: "7",
	installationId: "100",
	owner: "acme",
	name: "site",
	defaultBranch: "main",
	private: true,
};

describe("Track reports", () => {
	it("fail the step when the key cannot be opened", async () => {
		const stub = await registry();
		const told = await alarm(stub, (_instance, state) => {
			const db = drizzle(state.storage, { schema });
			db.insert(schema.trackSourceDestinations)
				.values({
					id: "destination",
					sourceId: "source",
					trackOrigin: "https://track.example",
					workspaceId: "workspace",
					teamId: "team",
					teamKey: "ENG",
					workspaceSlug: "acme",
					workspaceName: "Acme",
					teamName: "Engineering",
					sourceName: "Agents",
					sourceProduct: "agents",
					sealedKey: "not a sealed value",
				})
				.run();
			const now = Date.now();
			// Queued a while ago, so that it is due.
			queueTrackReport(
				db,
				{
					key: "run",
					sentAt: now - DAY / 2,
					phase: { state: "queued" },
					target: {
						destinationId: "destination",
						sourceId: "source",
						origin: "https://track.example",
						workspaceId: "workspace",
						teamId: "team",
						issue: "ENG-1",
						issueId: "issue",
						agent: "Triager",
						runsPage: null,
					},
				},
				now - 60 * 60_000,
			);
		});
		expect(told.failed).toContainEqual(["track-reports", 1]);
	});
});

/** A PKCS#8 key the app client can sign with; GitHub itself is faked. */
async function privateKey(): Promise<string> {
	const pair = (await crypto.subtle.generateKey(
		{
			name: "RSASSA-PKCS1-v1_5",
			modulusLength: 2048,
			publicExponent: new Uint8Array([1, 0, 1]),
			hash: "SHA-256",
		},
		true,
		["sign", "verify"],
	)) as CryptoKeyPair;
	const der = new Uint8Array(
		(await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
	);
	return `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----\n`;
}

function githubAnswers(status: number) {
	vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
		Response.json({ message: "No" }, { status }),
	);
}

async function withGitHub(appId: string) {
	const stub = await registry();
	await stub.syncRepositories([repository]);
	const key = await privateKey();
	await runInDurableObject(stub, (instance: RegistryDO) => {
		Object.assign((instance as unknown as Internals).env, {
			GITHUB_APP_ID: appId,
			GITHUB_APP_PRIVATE_KEY: key,
		});
	});
	return stub;
}

describe("scans", () => {
	const scanned = async (status: number) => {
		const stub = await withGitHub(`scan-${status}`);
		const [id = ""] = (await stub.listRepositories()).map((row) => row.id);
		await stub.requestScans([id], true);
		githubAnswers(status);
		return alarm(stub);
	};

	it("fail the step when every one failed for the app's own key", async () => {
		expect((await scanned(401)).failed).toContainEqual(["scans", 1]);
	});

	it("leave one repository's own trouble on that repository", async () => {
		expect((await scanned(404)).failed).toEqual([]);
	});
});

describe("check evidence", () => {
	const published = async (status: number) => {
		const stub = await withGitHub(`evidence-${status}`);
		githubAnswers(status);
		expect(await stub.publishEvidenceStatus("7", HEAD, 5)).toBe("accepted");
		return alarm(stub);
	};

	it("fails the step when GitHub does not take the app's token", async () => {
		expect((await published(401)).failed).toContainEqual(["check-evidence", 1]);
	});

	it("does not for an installation that refuses", async () => {
		expect((await published(403)).failed).toEqual([]);
	});
});

describe("the Devin watchdog", () => {
	// The one workspace the test settings pin sessions for.
	const watched = async (status: number) => {
		const stub = await registry("watchdog-readback-fixture");
		await runInDurableObject(stub, (_instance, state) => {
			state.storage.sql.exec("DELETE FROM devin_watchdog_sessions");
		});
		githubAnswers(status);
		return alarm(stub);
	};

	it("fails the step when Devin takes none of the reads with its token", async () => {
		expect((await watched(401)).failed).toContainEqual(["devin-watchdog", 1]);
	});

	it("does not for a provider that is down", async () => {
		const told = await watched(500);
		expect(told.failed).toEqual([]);
	});
});
