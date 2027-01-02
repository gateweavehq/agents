import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AGENTS_STAGING,
	bindDispatchId,
	devinDispatcherConfigFor,
	devinDispatchPayloadMatchesClaim,
	thaw,
} from "../src";

const ORG = "org-fixture123456";
const WATCHDOG_TOKEN = "watchdog-fixture-token";
const SEND_TOKEN = "send-fixture-token";
const sessions = [
	{ bindingId: "worker-one", sessionId: `devin-${"c".repeat(32)}` },
	{ bindingId: "worker-two", sessionId: `devin-${"d".repeat(32)}` },
] as const;
const lanes = [
	{
		bindingId: "worker-one",
		lane: "lane-one",
		sessionHandle: "opaque-handle-one",
		dispatcherSender: "dispatcher-one",
	},
	{
		bindingId: "worker-two",
		lane: "lane-two",
		sessionHandle: "opaque-handle-two",
		dispatcherSender: "dispatcher-two",
	},
] as const;

function settings(workspaceId: string, omit: string[] = []) {
	const values: Record<string, string> = {
		AGENTS_DEVIN_WATCHDOG: JSON.stringify({ workspaceId, orgId: ORG, sessions }),
		AGENTS_DEVIN_WATCHDOG_TOKEN: WATCHDOG_TOKEN,
		AGENTS_DEVIN_DISPATCHER: JSON.stringify({ enabled: true, workspaceId, lanes }),
		AGENTS_DEVIN_MESSAGE_SENDER: JSON.stringify({ enabled: true, orgId: ORG, sessions }),
		AGENTS_DEVIN_MESSAGE_SENDER_TOKEN: SEND_TOKEN,
	};
	for (const key of omit) delete values[key];
	return Object.fromEntries(
		Object.keys({
			AGENTS_DEVIN_WATCHDOG: 1,
			AGENTS_DEVIN_WATCHDOG_TOKEN: 1,
			AGENTS_DEVIN_DISPATCHER: 1,
			AGENTS_DEVIN_MESSAGE_SENDER: 1,
			AGENTS_DEVIN_MESSAGE_SENDER_TOKEN: 1,
		}).map((key) => [key, values[key] ?? null]),
	);
}

function trackEvidence(
	workspaceId: string,
	lane: (typeof lanes)[number],
	taskKey: string,
	taskRevision: number,
	overrides: Record<string, unknown> = {},
) {
	const now = Date.now();
	return {
		authenticated: true,
		workspaceId,
		lane: lane.lane,
		bindingId: lane.bindingId,
		ownerLane: lane.lane,
		ownerBindingId: lane.bindingId,
		taskKey,
		taskRevision,
		trackTaskState: "todo",
		trackApprovalPositive: true,
		holds: [],
		evidenceAt: now,
		approvalExpiresAt: now + 60_000,
		...overrides,
	};
}

function providerEvidence(overrides: Record<string, unknown> = {}) {
	return {
		billing: "free",
		freeEligibilityConfirmed: true,
		providerEvidenceAt: Date.now(),
		tokenPresent: true,
		...overrides,
	};
}

function eventFor(bindingId: string, handoff: string) {
	return `${bindingId}-${handoff}`;
}

class FakeProvider {
	posts: { sessionId: string; body: unknown }[] = [];
	readonly sessionReads = new Map<string, number>();
	/** Extra history pages before the READY item: each entry is one page of filler events. */
	fillerPages = 0;
	/** Milliseconds a session-details re-read (after the first) is delayed. */
	rereadDelayMs = 0;
	/** Holds a session-details re-read until the test releases it. */
	holdReread = false;
	releaseReread = false;
	/** Bindings whose session-details re-reads hold until the test removes them from the set. */
	readonly heldReReads = new Set<string>();
	/** Hook run after a session-details read is counted, before it is answered. */
	onSessionRead: ((bindingId: string, reads: number) => Promise<void>) | null = null;
	constructor(
		readonly states: Record<string, "waiting" | "working">,
		public flip: Record<string, "working" | "rewait" | "gone"> = {},
	) {}

	setState(bindingId: string, state: "waiting" | "working"): void {
		this.states[bindingId] = state;
	}

	private stateOf(bindingId: string): "waiting" | "working" {
		const reads = this.sessionReads.get(bindingId) ?? 0;
		const flipped = this.flip[bindingId];
		if (reads >= 2 && (flipped === "working" || flipped === "gone")) return "working";
		return this.states[bindingId] ?? "working";
	}

	fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = String(input);
		const session = sessions.find((row) => url.includes(row.sessionId));
		if (!session) return new Response("unknown fixture", { status: 404 });
		if (init?.method === "POST" && url.includes("/messages")) {
			this.posts.push({
				sessionId: session.sessionId,
				body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
			});
			return Response.json({ session_id: session.sessionId, org_id: ORG });
		}
		if (url.includes("/messages")) {
			const state = this.stateOf(session.bindingId);
			const reads = this.sessionReads.get(session.bindingId) ?? 0;
			const rewaited = reads >= 2 && this.flip[session.bindingId] === "rewait";
			const handoff = rewaited ? `${session.bindingId}-rewaited` : `${session.bindingId}-next`;
			const readyItems =
				state === "waiting"
					? [
							{
								event_id: eventFor(session.bindingId, handoff),
								source: "devin",
								message: `GW-HANDOFF READY ${handoff}\n`,
								created_at: 1_700_000_000,
							},
						]
					: [];
			if (this.fillerPages > 0) {
				const pages: unknown[][] = [];
				for (let page = 0; page < this.fillerPages; page++) {
					pages.push([
						{
							event_id: `${session.bindingId}-filler-${page}`,
							source: "devin",
							message: `filler page ${page}`,
							created_at: 1_699_000_000 + page,
						},
					]);
				}
				pages.push(readyItems);
				const after = new URL(url).searchParams.get("after");
				const index = after === null ? 0 : Number(after) + 1;
				const items = index < pages.length ? pages[index] : [];
				const hasNext = index + 1 < pages.length;
				return Response.json({
					items,
					end_cursor: String(index),
					has_next_page: hasNext,
				});
			}
			return Response.json({
				items: readyItems,
				end_cursor: null,
				has_next_page: false,
			});
		}
		this.sessionReads.set(session.bindingId, (this.sessionReads.get(session.bindingId) ?? 0) + 1);
		const readsNow = this.sessionReads.get(session.bindingId) ?? 0;
		// Captured before the hook: arming a hold inside read N affects read N+1, never
		// the read that armed it.
		const heldAtStart = this.holdReread || this.heldReReads.has(session.bindingId);
		if (this.onSessionRead) await this.onSessionRead(session.bindingId, readsNow);
		if (readsNow >= 2 && heldAtStart) {
			while ((this.holdReread && !this.releaseReread) || this.heldReReads.has(session.bindingId)) {
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
		} else if (readsNow >= 2 && this.rereadDelayMs > 0) {
			await new Promise((resolve) => setTimeout(resolve, this.rereadDelayMs));
		}
		const state = this.stateOf(session.bindingId);
		return Response.json({
			status: "running",
			status_detail: state === "waiting" ? "waiting_for_user" : "working",
		});
	};
}

function claimLookup(
	workspaceId: string,
	lane: (typeof lanes)[number],
	taskKey: string,
	handoff: string,
	taskRevision: number,
) {
	const episodeId = `${lane.bindingId}:${handoff}:${eventFor(lane.bindingId, handoff)}`;
	return {
		workspaceId,
		lane: lane.lane,
		bindingId: lane.bindingId,
		episodeId,
		taskKey,
		taskRevision,
		dispatchId: bindDispatchId(taskKey, episodeId),
		dispatcherSender: lane.dispatcherSender,
		sessionHandle: lane.sessionHandle,
	};
}

/**
 * A workspace whose alarms only the test runs, with `alarmNow`. The settings arm an alarm for
 * "now", which fires on its own: before the set-up is done, it would lease the lanes against
 * half-written evidence, and the test's own alarm would find none due.
 */
async function heldRegistry(workspaceId: string) {
	const stub = env.REGISTRY_STAGING.getByName(workspaceId);
	await stub.holdAlarms();
	return stub;
}

async function prepare(
	workspaceId: string,
	omit: string[] = [],
	evidence: Record<string, { track: unknown; provider: unknown } | null> = {},
) {
	const stub = await heldRegistry(workspaceId);
	await stub.setDevinDispatcherSettings(settings(workspaceId, omit));
	for (const lane of lanes) {
		const row = evidence[lane.bindingId];
		if (row) await stub.setDevinDispatcherEvidence(lane.bindingId, row.track, row.provider);
		await stub.writeDevinDispatcherOperator(workspaceId, lane.lane, 1, true, false);
	}
	return stub;
}

/** Waits until the alarm the settings armed for "now" has fired on its own. */
async function untilArmedAlarmFired(stub: ReturnType<typeof env.REGISTRY_STAGING.getByName>) {
	await vi.waitFor(
		async () => {
			const at = await stub.maintenanceAlarmAt();
			expect(at === null || at > Date.now()).toBe(true);
		},
		{ timeout: 10_000, interval: 10 },
	);
}

/** Makes every watchdog lane due again at once, as a poll interval having elapsed would. */
async function forceWatchdogsDue(stub: unknown): Promise<void> {
	await runInDurableObject(stub as never, (_instance, state) => {
		state.storage.sql.exec("UPDATE devin_watchdog_sessions SET next_poll_at = 0");
	});
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("the staging-only scheduled Devin dispatcher composition", () => {
	it("requires the exact staging origin, exact workspace, distinct lanes and opaque handles", () => {
		const workspaceId = "dispatcher-config";
		const setting = JSON.stringify({ enabled: true, workspaceId, lanes });
		expect(
			devinDispatcherConfigFor(
				{ BETTER_AUTH_URL: AGENTS_STAGING, AGENTS_DEVIN_DISPATCHER: setting },
				workspaceId,
			),
		).toMatchObject({ workspaceId });
		// Each is the accepted setting above with one thing wrong, so only that can refuse it.
		const staging = { BETTER_AUTH_URL: AGENTS_STAGING, AGENTS_DEVIN_DISPATCHER: setting };
		for (const [name, envInput, workspace] of [
			["production", { ...staging, BETTER_AUTH_URL: "https://agents.gateweave.com" }, workspaceId],
			["a path", { ...staging, BETTER_AUTH_URL: `${AGENTS_STAGING}/path` }, workspaceId],
			["the demo", { ...staging, AGENTS_DEMO: "1" }, workspaceId],
			["another workspace", staging, "other-workspace"],
		] as const) {
			expect(devinDispatcherConfigFor(envInput, workspace), name).toBeNull();
		}
		for (const [name, first] of [
			["a provider's session id", { ...lanes[0], sessionHandle: sessions[0].sessionId }],
			["a repeated lane", { ...lanes[0], lane: lanes[1].lane }],
			["a repeated binding", { ...lanes[0], bindingId: lanes[1].bindingId }],
			["a repeated handle", { ...lanes[0], sessionHandle: lanes[1].sessionHandle }],
		] as const) {
			const AGENTS_DEVIN_DISPATCHER = JSON.stringify({
				enabled: true,
				workspaceId,
				lanes: [first, lanes[1]],
			});
			expect(
				devinDispatcherConfigFor({ ...staging, AGENTS_DEVIN_DISPATCHER }, workspaceId),
				name,
			).toBeNull();
		}
	});

	it("dispatches two distinct waiting lanes once during one simultaneous alarm", async () => {
		const workspaceId = "dispatcher-simultaneous";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});

		await stub.alarmNow();

		expect(provider.posts).toHaveLength(2);
		for (const [index, lane] of lanes.entries()) {
			const taskKey = index === 0 ? "TEST-1001" : "TEST-1002";
			const lookup = claimLookup(
				workspaceId,
				lane,
				taskKey,
				`${lane.bindingId}-next`,
				index === 0 ? 7 : 3,
			);
			expect(provider.posts.map((post) => JSON.stringify(post.body))).toContain(
				JSON.stringify({
					message: `GW-DISPATCH-RECEIPT ${lookup.dispatchId}\nGW-DISPATCH-TASK ${taskKey}@${index === 0 ? 7 : 3}`,
				}),
			);
			const claim = await stub.readDevinDispatcherClaim(lookup);
			expect(claim?.state).toBe("delivered");
			const pinnedSession = index === 0 ? sessions[0] : sessions[1];
			expect(JSON.stringify(claim)).not.toContain(pinnedSession.sessionId);
		}
	});

	it("fails the alarm's step when a dispatch throws, without saying what it read", async () => {
		const workspaceId = "dispatcher-throws";
		vi.stubGlobal(
			"fetch",
			new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" }).fetch,
		);
		const stub = await prepare(workspaceId);
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const failed = await runInDurableObject(stub, async (instance) => {
				const steps: string[] = [];
				const inside = instance as unknown as {
					alarmStepFailed(step: string): Promise<void>;
					readDevinDispatcherTrackPositive(): Promise<never>;
				};
				inside.alarmStepFailed = async (step) => {
					steps.push(step);
				};
				inside.readDevinDispatcherTrackPositive = async () => {
					throw new Error("a private answer");
				};
				await instance.alarmNow();
				return steps;
			});
			expect(failed).toEqual(["devin-watchdog"]);
			expect(JSON.stringify(errors.mock.calls)).not.toContain("a private answer");
		} finally {
			errors.mockRestore();
		}
	});

	it("leaves the lanes to the test when the alarm armed during set-up fires on its own", async () => {
		const workspaceId = "dispatcher-own-alarm";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		await untilArmedAlarmFired(stub);
		expect(provider.sessionReads.size).toBe(0);

		await stub.alarmNow();

		expect(provider.posts).toHaveLength(2);
	});

	it("fails closed with no dispatcher opt-in, sender config, send credential or Track evidence", async () => {
		const sender = (orgId: string, pins: readonly unknown[]) => ({
			AGENTS_DEVIN_MESSAGE_SENDER: JSON.stringify({ enabled: true, orgId, sessions: pins }),
		});
		// Both lanes have all their evidence, so only what a case takes away can stop the message.
		const postsOf = async (
			name: string,
			{
				omit = [],
				change = {},
				track = true,
			}: { omit?: string[]; change?: Record<string, string>; track?: boolean } = {},
		) => {
			const workspaceId = `dispatcher-closed-${name}`;
			const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
			vi.stubGlobal("fetch", provider.fetch);
			const stub = await prepare(workspaceId, omit, {
				"worker-one": {
					track: track ? trackEvidence(workspaceId, lanes[0], "TEST-1001", 7) : null,
					provider: providerEvidence(),
				},
				"worker-two": {
					track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
					provider: providerEvidence(),
				},
			});
			await stub.setDevinDispatcherSettings(change);
			await stub.alarmNow();
			return provider.posts.length;
		};
		expect(await postsOf("nothing-missing")).toBe(1);
		for (const key of [
			"AGENTS_DEVIN_DISPATCHER",
			"AGENTS_DEVIN_MESSAGE_SENDER",
			"AGENTS_DEVIN_MESSAGE_SENDER_TOKEN",
			"AGENTS_DEVIN_WATCHDOG_TOKEN",
		]) {
			expect(await postsOf(key, { omit: [key] }), key).toBe(0);
		}
		expect(await postsOf("sender-org", { change: sender("org-other123456", sessions) })).toBe(0);
		// The waiting lane's own pin, then its neighbour's: both must be the watchdog's.
		const elsewhere = `devin-${"e".repeat(32)}`;
		for (const [index, pins] of [
			[{ ...sessions[0], sessionId: elsewhere }, sessions[1]],
			[sessions[0], { ...sessions[1], sessionId: elsewhere }],
		].entries()) {
			expect(await postsOf(`sender-pin-${index}`, { change: sender(ORG, pins) })).toBe(0);
		}
		expect(await postsOf("track", { track: false })).toBe(0);
	});

	it("fails closed for unknown or missing billing evidence", async () => {
		for (const [name, provider, posts] of [
			["confirmed", providerEvidence(), 1],
			["unknown", providerEvidence({ billing: "unknown", freeEligibilityConfirmed: false }), 0],
			["missing", null, 0],
		] as const) {
			const devin = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
			vi.stubGlobal("fetch", devin.fetch);
			const workspaceId = `dispatcher-billing-${name}`;
			// The other lane's evidence is whole: without it nothing is sent, whatever the billing.
			const stub = await prepare(workspaceId, [], {
				"worker-one": { track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7), provider },
				"worker-two": {
					track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
					provider: providerEvidence(),
				},
			});
			await stub.alarmNow();
			expect(devin.posts, name).toHaveLength(posts);
			const claim = await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			);
			expect(claim?.state ?? null, name).toBe(posts === 1 ? "delivered" : null);
		}
	});

	it("ingests a newer reassignment from a working lane before the stale waiting lane may send", async () => {
		const workspaceId = "dispatcher-reassignment";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		const now = Date.now();
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7, { evidenceAt: now }),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1001", 8, { evidenceAt: now + 1 }),
				provider: providerEvidence(),
			},
		});
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("a same-time done-to-todo replay is refused and never produces a second-alarm POST", async () => {
		const workspaceId = "dispatcher-task-state-replay";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		const evidenceAt = Date.now() - 1_000;
		const done = trackEvidence(workspaceId, lanes[0], "TEST-1001", 7, {
			trackTaskState: "done",
			evidenceAt,
		});
		const stub = await prepare(workspaceId, [], {
			"worker-one": { track: done, provider: providerEvidence() },
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);

		const replayedTodo = trackEvidence(workspaceId, lanes[0], "TEST-1001", 7, {
			trackTaskState: "todo",
			evidenceAt,
			approvalExpiresAt: done.approvalExpiresAt,
		});
		await stub.setDevinDispatcherEvidence("worker-one", replayedTodo, providerEvidence());
		await forceWatchdogsDue(stub);
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("a working lane's newer revocation for the same task/revision/owner blocks the waiting owner", async () => {
		const workspaceId = "dispatcher-cross-lane-revocation";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		const now = Date.now();
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7, {
					evidenceAt: now - 1_000,
				}),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1001", 7, {
					ownerLane: lanes[0].lane,
					ownerBindingId: lanes[0].bindingId,
					trackApprovalPositive: false,
					evidenceAt: now - 500,
				}),
				provider: providerEvidence(),
			},
		});
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("fails closed for active holds and an operator pause without rewriting stale generations", async () => {
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		for (const mode of ["hold", "pause"] as const) {
			const workspaceId = `dispatcher-${mode}`;
			const stub = await prepare(workspaceId, [], {
				"worker-one": {
					track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7, {
						...(mode === "hold" ? { holds: ["release-gate"] } : {}),
					}),
					provider: providerEvidence(),
				},
				"worker-two": {
					track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
					provider: providerEvidence(),
				},
			});
			if (mode === "pause") {
				expect(
					await stub.writeDevinDispatcherOperator(workspaceId, lanes[0].lane, 2, true, true),
				).toEqual({ written: true });
				expect(
					await stub.writeDevinDispatcherOperator(workspaceId, lanes[0].lane, 1, true, false),
				).toEqual({ written: false, reason: "generation-not-newer" });
			}
			await stub.alarmNow();
			expect(
				await stub.readDevinDispatcherClaim(
					claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
				),
			).toBeNull();
		}
		expect(provider.posts).toHaveLength(0);
	});

	it("an active hold on either lane blocks the waiting one before any claim or POST", async () => {
		// The waiting lane's own hold is refused twice, by the policy and by the claim store. A hold
		// on the lane that is working is refused by the claim store alone.
		for (const [name, own, sibling, posts] of [
			["none", [], [], 1],
			["own", ["release-gate"], [], 0],
			["sibling", [], ["incident-response"], 0],
		] as const) {
			const workspaceId = `dispatcher-lane-holds-${name}`;
			const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
			vi.stubGlobal("fetch", provider.fetch);
			const stub = await prepare(workspaceId, [], {
				"worker-one": {
					track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7, { holds: [...own] }),
					provider: providerEvidence(),
				},
				"worker-two": {
					track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3, { holds: [...sibling] }),
					provider: providerEvidence(),
				},
			});
			await stub.alarmNow();
			expect(provider.posts, name).toHaveLength(posts);
			const claim = await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			);
			expect(claim?.state ?? null, name).toBe(posts === 1 ? "delivered" : null);
		}
	});

	it("a lane whose evidence never lands fails the waiting lane closed as unknown", async () => {
		const workspaceId = "dispatcher-lane-unknown";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
		});
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("evidence missing its hold state is refused rather than defaulted empty", async () => {
		const workspaceId = "dispatcher-holds-required";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		const withoutHolds = trackEvidence(workspaceId, lanes[0], "TEST-1001", 7) as Record<
			string,
			unknown
		>;
		delete withoutHolds.holds;
		const stub = await prepare(workspaceId, [], {
			"worker-one": { track: withoutHolds, provider: providerEvidence() },
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("fresh evidence can never authorize a READY that aged out across slow evidence reads", async () => {
		const workspaceId = "dispatcher-stale-ready";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		await stub.setDevinDispatcherSettings({ AGENTS_DEVIN_DISPATCH_FRESHNESS_MS: "250" });
		await stub.setDevinDispatcherEvidenceDelay("worker-one", 800);
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("a waiting-to-working transition before the claim yields zero POST", async () => {
		const workspaceId = "dispatcher-flip-working";
		const provider = new FakeProvider(
			{ "worker-one": "waiting", "worker-two": "working" },
			{ "worker-one": "working" },
		);
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("a re-waited newer episode before the claim yields zero POST for the stale episode", async () => {
		const workspaceId = "dispatcher-rewaited";
		const provider = new FakeProvider(
			{ "worker-one": "waiting", "worker-two": "working" },
			{ "worker-one": "rewait" },
		);
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("observer and sender credentials being the same key fails closed with no claim or POST", async () => {
		const workspaceId = "dispatcher-same-credential";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		await stub.setDevinDispatcherSettings({ AGENTS_DEVIN_MESSAGE_SENDER_TOKEN: WATCHDOG_TOKEN });
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("credentials carrying leading or trailing whitespace are rejected before any claim", async () => {
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		for (const [index, override] of (
			[
				{ AGENTS_DEVIN_MESSAGE_SENDER_TOKEN: `${SEND_TOKEN} ` },
				{ AGENTS_DEVIN_WATCHDOG_TOKEN: ` ${WATCHDOG_TOKEN}` },
				{ AGENTS_DEVIN_MESSAGE_SENDER_TOKEN: `${WATCHDOG_TOKEN}\t` },
			] as Record<string, string>[]
		).entries()) {
			const workspaceId = `dispatcher-whitespace-${index}`;
			const stub = await prepare(workspaceId, [], {
				"worker-one": {
					track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
					provider: providerEvidence(),
				},
				"worker-two": {
					track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
					provider: providerEvidence(),
				},
			});
			await stub.setDevinDispatcherSettings(override);
			await stub.alarmNow();
			expect(
				await stub.readDevinDispatcherClaim(
					claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
				),
			).toBeNull();
		}
		expect(provider.posts).toHaveLength(0);
	});

	it("a prior fresh empty hold record cannot authorize a claim when current evidence is missing", async () => {
		const workspaceId = "dispatcher-stale-empty-holds";
		const provider = new FakeProvider({ "worker-one": "working", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		// First cycle: both lanes ingest clean evidence while neither waits — the empty
		// hold records land durably and stay inside their freshness window.
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);

		// Second cycle: worker-one waits, but worker-two's current evidence never arrives.
		// Without a successful current ingest for every lane, the stale-but-in-window
		// empty record must not authorize anything.
		provider.setState("worker-one", "waiting");
		await stub.setDevinDispatcherEvidence("worker-two", null, providerEvidence());
		await forceWatchdogsDue(stub);
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("re-verification resumes the completed scan cursor, so an episode beyond one poll's pages still sends", async () => {
		const workspaceId = "dispatcher-deep-history";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		provider.fillerPages = 3;
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		// The scan catches up across polls: the first alarms read history two pages at a
		// time, the last of them reaches the current READY. Re-verification must resume
		// from that completed cursor — rescanning from the beginning could never reach
		// the episode within one poll's budget.
		for (let alarm = 0; alarm < 4; alarm++) {
			await forceWatchdogsDue(stub);
			await stub.alarmNow();
		}
		expect(provider.posts.length).toBe(1);
	});

	it("conflicting current evidence in a later cycle blocks the waiting lane before any claim", async () => {
		const workspaceId = "dispatcher-evidence-conflict";
		const provider = new FakeProvider({ "worker-one": "working", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		const pinned = Date.now();
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7, { evidenceAt: pinned }),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3, { evidenceAt: pinned }),
				provider: providerEvidence(),
			},
		});
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);

		// The same task at the same revision and timestamp suddenly carries an incident
		// hold: two evidence sources disagree about the present, so the ingest must fail
		// closed rather than pass as a duplicate of the cached empty record.
		provider.setState("worker-one", "waiting");
		await stub.setDevinDispatcherEvidence(
			"worker-two",
			trackEvidence(workspaceId, lanes[1], "TEST-1002", 3, {
				evidenceAt: pinned,
				holds: ["incident-response"],
			}),
			providerEvidence(),
		);
		await forceWatchdogsDue(stub);
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();

		// A second consecutive cycle of the same incident: the refusal is atomic, so
		// nothing of the first conflict landed and the repeat is a conflict again —
		// never a harmless duplicate of a partial write. Before the atomicity fix the
		// task key had landed in the first cycle and this repeat passed as a duplicate,
		// letting the cached empty holds authorize a claim.
		await stub.setDevinDispatcherEvidence(
			"worker-two",
			trackEvidence(workspaceId, lanes[1], "TEST-1002", 3, {
				evidenceAt: pinned,
				holds: ["incident-response"],
			}),
			providerEvidence(),
		);
		await forceWatchdogsDue(stub);
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("a READY revoked during re-verification stays revoked when the session re-waits without a new READY", async () => {
		const workspaceId = "dispatcher-reverify-revocation";
		const provider = new FakeProvider(
			{ "worker-one": "waiting", "worker-two": "working" },
			{ "worker-one": "working" },
		);
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		// First cycle: the original observation is waiting, but the re-read already sees
		// the session working — nothing sends, and the episode's READY is durably revoked.
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		await runInDurableObject(
			stub as never,
			(_instance, state) =>
				[
					...state.storage.sql.exec<{
						scan_evidence_id: string | null;
						scan_revoked_evidence_id: string | null;
						scan_handoff_key: string | null;
					}>(
						"SELECT scan_evidence_id, scan_revoked_evidence_id, scan_handoff_key FROM devin_watchdog_sessions WHERE binding_id = 'worker-one'",
					),
				][0],
		);

		// The session waits again before the next alarm without posting a new READY:
		// the old episode's evidence must stay revoked, so no scan resurrects it.
		provider.flip = {};
		provider.setState("worker-one", "waiting");
		await forceWatchdogsDue(stub);
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("a move beginning during the provider re-verify prevents the revocation write", async () => {
		const workspaceId = "dispatcher-reverify-freeze";
		// The re-read still sees the session waiting: the post-thaw continuation's
		// in-memory pre-freeze scan then passes episode re-verification, which is the
		// exact race — only the durable-evidence fence may stop the dispatch.
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		// The re-verification re-read is held inside the fixture, and the move freezes
		// this object in that window — after the dispatch's own write-permission checks
		// but before the revocation mutation the scan leads to. A nested entry would
		// deadlock against the fetch the object is awaiting, so the freeze is a separate
		// top-level entry racing the re-read, as a real move's would. The hold makes that
		// ordering explicit; wall-clock delays lose it under parallel load.
		provider.holdReread = true;
		const alarm = stub.alarmNow();
		while ((provider.sessionReads.get("worker-one") ?? 0) < 2) {
			await new Promise((resolve) => setTimeout(resolve, 1));
		}
		// The real freeze path: moveOut's freeze carries the scan-episode invalidation
		// atomically in its own transaction, exactly as a move beginning mid-reverify.
		const move = await stub.moveOut("move-during-reverify", "elsewhere");
		expect("frozen" in move && move.frozen).toBe(true);
		// The move dies at once and the freeze thaws BEFORE the held provider answer is
		// released: the re-verification's continuation then runs after thaw, exactly the
		// race in which its in-memory pre-freeze scan must not authorize anything.
		await runInDurableObject(stub as never, (_instance, state) => {
			thaw(state.storage);
		});
		provider.releaseReread = true;
		await alarm;
		expect(provider.posts).toHaveLength(0);
		const scan = await runInDurableObject(
			stub as never,
			(_instance, state) =>
				[
					...state.storage.sql.exec<{
						scan_evidence_id: string | null;
						scan_revoked_evidence_id: string | null;
					}>(
						"SELECT scan_evidence_id, scan_revoked_evidence_id FROM devin_watchdog_sessions WHERE binding_id = 'worker-one'",
					),
				][0],
		);
		// The freeze itself retired the live episode evidence atomically, and nothing
		// in the post-thaw continuation restored it: not the re-verification whose
		// in-memory scan still held it, and not the poll whose lease died with the
		// freeze.
		expect(scan?.scan_evidence_id).toBeNull();
		expect(scan?.scan_revoked_evidence_id).toBe("worker-one-worker-one-next");

		// The session waits again without a new READY: the retired episode must not
		// thaw back into a dispatch — the old READY can never be reused, however the
		// scan reads the session now.
		provider.flip = {};
		provider.setState("worker-one", "waiting");
		await forceWatchdogsDue(stub);
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("evidence aging out during the provider re-read yields zero POST", async () => {
		const workspaceId = "dispatcher-expiry-in-await";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		provider.rereadDelayMs = 900;
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3),
				provider: providerEvidence(),
			},
		});
		await stub.setDevinDispatcherSettings({ AGENTS_DEVIN_DISPATCH_FRESHNESS_MS: "500" });
		await stub.alarmNow();
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});
});

describe("the dispatch payload's exact task binding", () => {
	it("passes only when the sent task key/revision matches the durable claim exactly", () => {
		const message =
			"GW-DISPATCH-RECEIPT dsp_0123456789abcdef0123456789abcdef\nGW-DISPATCH-TASK TEST-1001@7";
		const claimOf = (taskKey: string, taskRevision: number) => ({
			binding: { taskKey, taskRevision },
		});
		const trackOf = (taskKey: string, taskRevision: number) => ({ taskKey, taskRevision });
		expect(
			devinDispatchPayloadMatchesClaim(message, claimOf("TEST-1001", 7), trackOf("TEST-1001", 7)),
		).toBe(true);
		// a mismatched task — in the payload, in the claim or in the approved evidence — can never settle as delivered
		expect(
			devinDispatchPayloadMatchesClaim(message, claimOf("TEST-1002", 7), trackOf("TEST-1002", 7)),
		).toBe(false);
		expect(
			devinDispatchPayloadMatchesClaim(message, claimOf("TEST-1001", 8), trackOf("TEST-1001", 8)),
		).toBe(false);
		expect(
			devinDispatchPayloadMatchesClaim(message, claimOf("TEST-1001", 7), trackOf("TEST-1001", 8)),
		).toBe(false);
		const withoutTask = "GW-DISPATCH-RECEIPT dsp_0123456789abcdef0123456789abcdef";
		expect(
			devinDispatchPayloadMatchesClaim(
				withoutTask,
				claimOf("TEST-1001", 7),
				trackOf("TEST-1001", 7),
			),
		).toBe(false);
	});
});

describe("runDevinDispatch post-await rechecks", () => {
	const unitLanes = [
		{
			bindingId: "worker-one",
			lane: "lane-one",
			sessionHandle: "opaque-handle-one",
			dispatcherSender: "dispatcher-one",
		},
		{
			bindingId: "worker-two",
			lane: "lane-two",
			sessionHandle: "opaque-handle-two",
			dispatcherSender: "dispatcher-two",
		},
	] as const;

	function memoryStore() {
		const map = new Map<string, unknown>();
		return {
			kv: {
				get: <T>(key: string) => map.get(key) as T | undefined,
				put: (key: string, value: unknown) => void map.set(key, value),
				delete: (key: string) => void map.delete(key),
			},
			transactionSync<T>(closure: () => T): T {
				return closure();
			},
		};
	}

	async function unitSetup(options: { reverify: () => Promise<unknown>; mayWrite: () => boolean }) {
		const { DispatchClaimStore } = await import("../src/dispatch-claim");
		const { runDevinDispatch } = await import("../src/devin-dispatcher");
		const storage = memoryStore();
		const now = Date.now();
		const store = new DispatchClaimStore(storage, 500);
		const workspaceId = "unit-ws";
		for (const [index, lane] of unitLanes.entries()) {
			const taskKey = index === 0 ? "TEST-1001" : "TEST-1002";
			const revision = index === 0 ? 7 : 3;
			if (index !== 0)
				expect(
					store.writeAuthoritySnapshot(
						{ workspaceId, lane: lane.lane, bindingId: lane.bindingId, taskKey },
						{
							taskRevision: revision,
							approvalPositive: true,
							approvalExpiresAt: now + 60_000,
							taskState: "todo",
							ownerLane: lane.lane,
							ownerBindingId: lane.bindingId,
							holds: [],
							evidenceAt: now,
						},
						now,
						500,
					),
				).toEqual({ written: true });
			expect(
				store.writeOperatorReceipt(
					workspaceId,
					lane.lane,
					{ generation: 1, armed: true, paused: false },
					now,
				),
			).toEqual({ written: true });
		}
		const episodeKey = "worker-one:worker-one-next:worker-one-worker-one-next";
		const posts: unknown[] = [];
		const fetchFake = async () => {
			posts.push(1);
			return Response.json({ session_id: sessions[0].sessionId, org_id: ORG });
		};
		const candidateBaseline = trackEvidence(workspaceId, unitLanes[0], "TEST-1001", 7, {
			evidenceAt: now,
		});
		const siblingBaseline = trackEvidence(workspaceId, unitLanes[1], "TEST-1002", 3, {
			evidenceAt: now,
		});
		const pinsOf = (
			evidence: {
				taskKey: string;
				taskRevision: number;
				evidenceAt: number;
				approvalExpiresAt: number;
			},
			bindingId: string,
		) => ({
			trackWorkspaceId: "tw_test_double",
			taskKey: evidence.taskKey,
			registrationGeneration: `gen/${bindingId}`,
			approvalId: `apv/${bindingId}`,
			approvalExpiresAt: evidence.approvalExpiresAt,
			taskRevision: evidence.taskRevision,
			evidenceAt: evidence.evidenceAt,
		});
		const episode = {
			state: "waiting" as const,
			handoffKey: "worker-one-next",
			evidenceId: "worker-one-worker-one-next",
			episodeKey,
		};
		// The default final read: identical content, forward-only clocks, full pins — exactly
		// what an unchanged task's fresh re-read returns. Tests that target earlier gates
		// never reach it; tests of the boundary itself override it.
		const passingRecheck = async () => {
			const freshAt = Date.now();
			const candidate = trackEvidence(workspaceId, unitLanes[0], "TEST-1001", 7, {
				evidenceAt: freshAt,
				approvalExpiresAt: candidateBaseline.approvalExpiresAt,
			});
			const sibling = trackEvidence(workspaceId, unitLanes[1], "TEST-1002", 3, {
				evidenceAt: freshAt,
				approvalExpiresAt: siblingBaseline.approvalExpiresAt,
			});
			return {
				tracks: [
					{
						lane: unitLanes[0].lane,
						bindingId: unitLanes[0].bindingId,
						evidence: candidate,
						reReadPins: pinsOf(candidate, unitLanes[0].bindingId),
					},
					{
						lane: unitLanes[1].lane,
						bindingId: unitLanes[1].bindingId,
						evidence: sibling,
						reReadPins: pinsOf(sibling, unitLanes[1].bindingId),
					},
				],
				provider: providerEvidence({ providerEvidenceAt: freshAt }),
				episode,
			};
		};
		const input = {
			store,
			workspaceId,
			orgId: ORG,
			expectedSessions: [...sessions],
			lane: unitLanes[0],
			binding: sessions[0],
			observation: {
				state: "waiting" as const,
				handoffKey: "worker-one-next",
				evidenceId: "worker-one-worker-one-next",
				episodeKey,
			},
			observedAt: now,
			trackInput: candidateBaseline,
			providerInput: providerEvidence({ providerEvidenceAt: now }),
			senderSetting: JSON.stringify({ enabled: true, orgId: ORG, sessions }),
			sendToken: SEND_TOKEN,
			observerCredential: WATCHDOG_TOKEN,
			requiredLanes: unitLanes.map((lane) => ({ lane: lane.lane, bindingId: lane.bindingId })),
			reverifyEpisode: options.reverify as never,
			laneTrackBaselines: [
				{
					lane: unitLanes[0].lane,
					bindingId: unitLanes[0].bindingId,
					evidence: candidateBaseline,
					reReadPins: pinsOf(candidateBaseline, unitLanes[0].bindingId),
				},
				{
					lane: unitLanes[1].lane,
					bindingId: unitLanes[1].bindingId,
					evidence: siblingBaseline,
					reReadPins: pinsOf(siblingBaseline, unitLanes[1].bindingId),
				},
			],
			finalEvidenceRecheck: passingRecheck as never,
			now,
			freshnessMs: 500,
			mayWrite: options.mayWrite,
			fetchImplementation: fetchFake as never,
		};
		return { runDevinDispatch, input, posts, store };
	}

	it("a direct call stops on an ingestion refusal rather than sending from rejected evidence", async () => {
		const episodeKey = "worker-one:worker-one-next:worker-one-worker-one-next";
		const { runDevinDispatch, input, posts, store } = await unitSetup({
			reverify: async () => ({
				state: "waiting",
				handoffKey: "worker-one-next",
				evidenceId: "worker-one-worker-one-next",
				episodeKey,
			}),
			mayWrite: () => true,
		});
		expect(
			store.writeAuthoritySnapshot(
				{
					workspaceId: input.workspaceId,
					lane: "lane-one",
					bindingId: "worker-one",
					taskKey: "TEST-1001",
				},
				{
					taskRevision: 7,
					approvalPositive: true,
					approvalExpiresAt: input.now + 30_000,
					taskState: "todo",
					ownerLane: "lane-one",
					ownerBindingId: "worker-one",
					holds: [],
					evidenceAt: input.now,
				},
				input.now,
				500,
			),
		).toEqual({ written: true });
		const result = await runDevinDispatch(input);
		expect(result).toEqual({ kind: "blocked", reasons: ["evidence-conflict"] });
		expect(posts).toHaveLength(0);
	});

	it("a byte-identical duplicate remains the one ingestion refusal that may proceed", async () => {
		const episodeKey = "worker-one:worker-one-next:worker-one-worker-one-next";
		const { runDevinDispatch, input, posts, store } = await unitSetup({
			reverify: async () => ({
				state: "waiting",
				handoffKey: "worker-one-next",
				evidenceId: "worker-one-worker-one-next",
				episodeKey,
			}),
			mayWrite: () => true,
		});
		const track = input.trackInput as {
			taskRevision: number;
			trackApprovalPositive: boolean;
			approvalExpiresAt: number;
			trackTaskState: string;
			ownerLane: string;
			ownerBindingId: string;
			holds: string[];
			evidenceAt: number;
		};
		expect(
			store.writeAuthoritySnapshot(
				{
					workspaceId: input.workspaceId,
					lane: "lane-one",
					bindingId: "worker-one",
					taskKey: "TEST-1001",
				},
				{
					taskRevision: track.taskRevision,
					approvalPositive: track.trackApprovalPositive,
					approvalExpiresAt: track.approvalExpiresAt,
					taskState: track.trackTaskState,
					ownerLane: track.ownerLane,
					ownerBindingId: track.ownerBindingId,
					holds: track.holds,
					evidenceAt: track.evidenceAt,
				},
				input.now,
				500,
			),
		).toEqual({ written: true });
		const result = await runDevinDispatch(input);
		expect(result.kind).toBe("attempted");
		expect(posts).toHaveLength(1);
	});

	it("a move beginning during the provider re-read yields no claim and no POST", async () => {
		let moved = false;
		const episodeKey = "worker-one:worker-one-next:worker-one-worker-one-next";
		const { runDevinDispatch, input, posts, store } = await unitSetup({
			reverify: async () => {
				moved = true;
				return {
					state: "waiting",
					handoffKey: "worker-one-next",
					evidenceId: "worker-one-worker-one-next",
					episodeKey,
				};
			},
			mayWrite: () => !moved,
		});
		const result = await runDevinDispatch(input);
		expect(result.kind).not.toBe("attempted");
		expect(posts).toHaveLength(0);
		expect(
			store.read({
				workspaceId: input.workspaceId,
				lane: "lane-one",
				bindingId: "worker-one",
				episodeId: episodeKey,
				taskKey: "TEST-1001",
				taskRevision: 7,
				dispatchId: bindDispatchId("TEST-1001", episodeKey),
				dispatcherSender: "dispatcher-one",
				sessionHandle: "opaque-handle-one",
			}),
		).toBeUndefined();
	});

	it("a still-waiting re-read with write permission intact reaches exactly one POST", async () => {
		const episodeKey = "worker-one:worker-one-next:worker-one-worker-one-next";
		const { runDevinDispatch, input, posts } = await unitSetup({
			reverify: async () => ({
				state: "waiting",
				handoffKey: "worker-one-next",
				evidenceId: "worker-one-worker-one-next",
				episodeKey,
			}),
			mayWrite: () => true,
		});
		const result = await runDevinDispatch(input);
		expect(result.kind).toBe("attempted");
		expect(posts).toHaveLength(1);
	});
});

describe("the final evidence boundary", () => {
	const boundaryLanes = [
		{
			bindingId: "worker-one",
			lane: "lane-one",
			sessionHandle: "opaque-handle-one",
			dispatcherSender: "dispatcher-one",
		},
		{
			bindingId: "worker-two",
			lane: "lane-two",
			sessionHandle: "opaque-handle-two",
			dispatcherSender: "dispatcher-two",
		},
	] as const;

	function boundaryMemoryStore() {
		const map = new Map<string, unknown>();
		return {
			map,
			kv: {
				get: <T>(key: string) => map.get(key) as T | undefined,
				put: (key: string, value: unknown) => void map.set(key, value),
				delete: (key: string) => void map.delete(key),
			},
			transactionSync<T>(closure: () => T): T {
				return closure();
			},
		};
	}

	function pinsFor(evidence: { taskKey: string; taskRevision: number; evidenceAt: number }) {
		return {
			trackWorkspaceId: "tw_remote_track",
			taskKey: evidence.taskKey,
			registrationGeneration: "rotation/1",
			approvalId: "apv_lane+current",
			approvalExpiresAt: evidence.evidenceAt + 60_000,
			taskRevision: evidence.taskRevision,
			evidenceAt: evidence.evidenceAt,
		};
	}

	async function boundarySetup() {
		const { DispatchClaimStore } = await import("../src/dispatch-claim");
		const { runDevinDispatch } = await import("../src/devin-dispatcher");
		const storage = boundaryMemoryStore();
		const now = Date.now();
		const store = new DispatchClaimStore(storage, 500);
		const workspaceId = "boundary-ws";
		for (const [index, lane] of boundaryLanes.entries()) {
			const taskKey = index === 0 ? "TEST-1001" : "TEST-1002";
			const revision = index === 0 ? 7 : 3;
			expect(
				store.writeAuthoritySnapshot(
					{ workspaceId, lane: lane.lane, bindingId: lane.bindingId, taskKey },
					{
						taskRevision: revision,
						approvalPositive: true,
						approvalExpiresAt: now + 60_000,
						taskState: "todo",
						ownerLane: lane.lane,
						ownerBindingId: lane.bindingId,
						holds: [],
						evidenceAt: now,
					},
					now,
					500,
				),
			).toEqual({ written: true });
			expect(
				store.writeOperatorReceipt(
					workspaceId,
					lane.lane,
					{ generation: 1, armed: true, paused: false },
					now,
				),
			).toEqual({ written: true });
		}
		const episodeKey = "worker-one:worker-one-next:worker-one-worker-one-next";
		const episode = {
			state: "waiting" as const,
			handoffKey: "worker-one-next",
			evidenceId: "worker-one-worker-one-next",
			episodeKey,
		};
		const candidateBaseline = trackEvidence(workspaceId, boundaryLanes[0], "TEST-1001", 7, {
			evidenceAt: now,
			approvalExpiresAt: now + 60_000,
		});
		const siblingBaseline = trackEvidence(workspaceId, boundaryLanes[1], "TEST-1002", 3, {
			evidenceAt: now,
			approvalExpiresAt: now + 60_000,
		});
		const providerBaseline = providerEvidence({ providerEvidenceAt: now });
		const posts: unknown[] = [];
		const fetchFake = async () => {
			posts.push(1);
			return Response.json({ session_id: sessions[0].sessionId, org_id: ORG });
		};
		// The default fresh read: identical content, clocks moved forward only, pins retained.
		const defaultRecheck = async () => {
			const freshNow = Date.now();
			const candidate = trackEvidence(workspaceId, boundaryLanes[0], "TEST-1001", 7, {
				evidenceAt: freshNow,
				approvalExpiresAt: now + 60_000,
			});
			const sibling = trackEvidence(workspaceId, boundaryLanes[1], "TEST-1002", 3, {
				evidenceAt: freshNow,
				approvalExpiresAt: now + 60_000,
			});
			return {
				tracks: [
					{
						lane: boundaryLanes[0].lane,
						bindingId: boundaryLanes[0].bindingId,
						evidence: candidate,
						reReadPins: pinsFor(candidate),
					},
					{
						lane: boundaryLanes[1].lane,
						bindingId: boundaryLanes[1].bindingId,
						evidence: sibling,
						reReadPins: pinsFor(sibling),
					},
				],
				provider: providerEvidence({ providerEvidenceAt: freshNow }),
				episode,
			};
		};
		const buildInput = (
			recheck: (() => Promise<unknown>) | null,
			overrides: Record<string, unknown> = {},
		) => ({
			store,
			workspaceId,
			orgId: ORG,
			expectedSessions: [...sessions],
			lane: boundaryLanes[0],
			binding: sessions[0],
			observation: episode,
			observedAt: now,
			trackInput: candidateBaseline,
			providerInput: providerBaseline,
			senderSetting: JSON.stringify({ enabled: true, orgId: ORG, sessions }),
			sendToken: SEND_TOKEN,
			observerCredential: WATCHDOG_TOKEN,
			requiredLanes: boundaryLanes.map((lane) => ({ lane: lane.lane, bindingId: lane.bindingId })),
			reverifyEpisode: (async () => episode) as never,
			laneTrackBaselines: [
				{
					lane: boundaryLanes[0].lane,
					bindingId: boundaryLanes[0].bindingId,
					evidence: candidateBaseline,
					reReadPins: pinsFor(candidateBaseline),
				},
				{
					lane: boundaryLanes[1].lane,
					bindingId: boundaryLanes[1].bindingId,
					evidence: siblingBaseline,
					reReadPins: pinsFor(siblingBaseline),
				},
			],
			...(recheck ? { finalEvidenceRecheck: recheck as never } : {}),
			now,
			freshnessMs: 500,
			mayWrite: () => true,
			fetchImplementation: fetchFake as never,
			episodeStillDurable: () => true,
			...overrides,
		});
		return {
			runDevinDispatch,
			posts,
			store,
			storage,
			buildInput,
			defaultRecheck,
			now,
			episode,
			workspaceId,
		};
	}

	it("dispatches when the final read confirms identical content with forward-only clocks and retained pins", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts } = await boundarySetup();
		const result = await runDevinDispatch(buildInput(defaultRecheck) as never);
		expect(result.kind).toBe("attempted");
		expect(posts).toHaveLength(1);
	});

	it("blocks with no claim and no post when the final read itself is unavailable", async () => {
		const { runDevinDispatch, buildInput, posts, store } = await boundarySetup();
		const result = await runDevinDispatch(buildInput(async () => null) as never);
		expect(result).toEqual({ kind: "blocked", reasons: ["final-evidence-unavailable"] });
		expect(posts).toHaveLength(0);
		expect(
			store.read({
				workspaceId: "boundary-ws",
				lane: "lane-one",
				bindingId: "worker-one",
				episodeId: "worker-one:worker-one-next:worker-one-worker-one-next",
				taskKey: "TEST-1001",
				taskRevision: 7,
				dispatchId: bindDispatchId(
					"TEST-1001",
					"worker-one:worker-one-next:worker-one-worker-one-next",
				),
				dispatcherSender: "dispatcher-one",
				sessionHandle: "opaque-handle-one",
			}),
		).toBeUndefined();
	});

	it("blocks when a sibling lane's read is missing from the final answer", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts } = await boundarySetup();
		const recheck = async () => {
			const read = (await defaultRecheck()) as { tracks: unknown[] };
			return { ...read, tracks: read.tracks.slice(0, 1) };
		};
		const result = await runDevinDispatch(buildInput(recheck) as never);
		expect(result).toEqual({ kind: "blocked", reasons: ["final-evidence-set-mismatch"] });
		expect(posts).toHaveLength(0);
	});

	it("blocks on extra or duplicate rows before any lookup is built", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts } = await boundarySetup();
		const duplicated = async () => {
			const read = (await defaultRecheck()) as { tracks: unknown[] };
			return { ...read, tracks: [...read.tracks, read.tracks[0]] };
		};
		expect(await runDevinDispatch(buildInput(duplicated) as never)).toEqual({
			kind: "blocked",
			reasons: ["final-evidence-set-mismatch"],
		});
		const extra = async () => {
			const read = (await defaultRecheck()) as { tracks: unknown[] };
			const foreign = JSON.parse(JSON.stringify(read.tracks[0])) as {
				lane: string;
				bindingId: string;
			};
			foreign.lane = "lane-three";
			foreign.bindingId = "worker-three";
			return { ...read, tracks: [...read.tracks, foreign] };
		};
		expect(await runDevinDispatch(buildInput(extra) as never)).toEqual({
			kind: "blocked",
			reasons: ["final-evidence-set-mismatch"],
		});
		expect(posts).toHaveLength(0);
	});

	it("blocks when a sibling lane's holds changed since the baseline", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts } = await boundarySetup();
		const recheck = async () => {
			const read = (await defaultRecheck()) as {
				tracks: { bindingId: string; evidence: Record<string, unknown> }[];
			};
			for (const row of read.tracks) {
				if (row.bindingId === "worker-two") row.evidence = { ...row.evidence, holds: ["freeze"] };
			}
			return read;
		};
		const result = await runDevinDispatch(buildInput(recheck) as never);
		expect(result).toEqual({ kind: "blocked", reasons: ["final-evidence-changed"] });
		expect(posts).toHaveLength(0);
	});

	it("blocks when the candidate's task revision moved", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts } = await boundarySetup();
		const recheck = async () => {
			const read = (await defaultRecheck()) as {
				tracks: { bindingId: string; evidence: Record<string, unknown> }[];
			};
			// A real re-read of an advanced task carries the new revision in both the evidence
			// and its pins — internally consistent, but changed since the baseline.
			for (const row of read.tracks) {
				if (row.bindingId === "worker-one") {
					row.evidence = { ...row.evidence, taskRevision: 8 };
					const pins = (row as { reReadPins?: Record<string, unknown> }).reReadPins;
					if (pins)
						(row as { reReadPins?: Record<string, unknown> }).reReadPins = {
							...pins,
							taskRevision: 8,
						};
				}
			}
			return read;
		};
		const result = await runDevinDispatch(buildInput(recheck) as never);
		expect(result).toEqual({ kind: "blocked", reasons: ["final-evidence-superseded"] });
		expect(posts).toHaveLength(0);
	});

	it("blocks when only the approval id or the registration generation rotated", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts } = await boundarySetup();
		for (const field of ["approvalId", "registrationGeneration"] as const) {
			const recheck = async () => {
				const read = (await defaultRecheck()) as {
					tracks: { reReadPins?: Record<string, unknown> }[];
				};
				// Content identical in every normalized field — only the authority rotated.
				// Matching fields alone would hide the supersession; the pins never do.
				const first = read.tracks[0];
				if (first?.reReadPins)
					first.reReadPins = { ...first.reReadPins, [field]: `${first.reReadPins[field]}+rotated` };
				return read;
			};
			expect(await runDevinDispatch(buildInput(recheck) as never)).toEqual({
				kind: "blocked",
				reasons: ["final-evidence-superseded"],
			});
		}
		expect(posts).toHaveLength(0);
	});

	it("blocks on a regressing evidence clock even when content is identical", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts, now } = await boundarySetup();
		const recheck = async () => {
			const read = (await defaultRecheck()) as {
				tracks: { evidence: Record<string, unknown> }[];
			};
			// Older than the baseline: a clock must never move backwards across the boundary.
			for (const row of read.tracks) row.evidence = { ...row.evidence, evidenceAt: now - 5 };
			return read;
		};
		const result = await runDevinDispatch(buildInput(recheck) as never);
		expect(result).toEqual({ kind: "blocked", reasons: ["final-evidence-clock-regression"] });
		expect(posts).toHaveLength(0);
	});

	it("blocks when the provider authorization flipped across the await", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts } = await boundarySetup();
		const recheck = async () => {
			const read = (await defaultRecheck()) as { provider: unknown };
			return {
				...read,
				provider: providerEvidence({ billing: "paid", freeEligibilityConfirmed: false }),
			};
		};
		const result = await runDevinDispatch(buildInput(recheck) as never);
		expect(result).toEqual({ kind: "blocked", reasons: ["final-evidence-changed"] });
		expect(posts).toHaveLength(0);
	});

	it("blocks when the exact waiting episode is no longer current at the final read", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts } = await boundarySetup();
		for (const episode of [
			{ state: "working" },
			null,
			{
				state: "waiting",
				handoffKey: "worker-one-next",
				evidenceId: "x",
				episodeKey: "other-episode",
			},
		]) {
			const recheck = async () => ({ ...((await defaultRecheck()) as object), episode });
			const result = await runDevinDispatch(buildInput(recheck) as never);
			expect(result).toEqual({ kind: "blocked", reasons: ["episode-no-longer-ready"] });
		}
		expect(posts).toHaveLength(0);
	});

	it("blocks on malformed rows and on pins inconsistent with their evidence", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts } = await boundarySetup();
		const malformed = async () => {
			const read = (await defaultRecheck()) as { tracks: unknown[] };
			return { ...read, tracks: [{ lane: "lane-one" }, ...read.tracks.slice(1)] };
		};
		expect(await runDevinDispatch(buildInput(malformed) as never)).toEqual({
			kind: "blocked",
			reasons: ["final-evidence-malformed"],
		});
		const inconsistentPins = async () => {
			const read = (await defaultRecheck()) as {
				tracks: { reReadPins?: Record<string, unknown> }[];
			};
			const first = read.tracks[0];
			if (first?.reReadPins) first.reReadPins = { ...first.reReadPins, taskRevision: 99 };
			return read;
		};
		expect(await runDevinDispatch(buildInput(inconsistentPins) as never)).toEqual({
			kind: "blocked",
			reasons: ["final-evidence-malformed"],
		});
		expect(posts).toHaveLength(0);
	});

	it("blocks when a sibling's approval expires during a deferred provider or episode read", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts, workspaceId } =
			await boundarySetup();
		// The sibling's approval dies mid-read: every read reports the same expiry (so the
		// content compares equal), but the deferral crosses it — by the boundary's own
		// decision moment the approval is no longer alive, even though the candidate's is.
		const dyingAt = Date.now() + 150;
		const lane = boundaryLanes[1];
		if (!lane) throw new Error("fixture");
		const dyingSibling = trackEvidence(workspaceId, lane, "TEST-1002", 3, {
			evidenceAt: Date.now(),
			approvalExpiresAt: dyingAt,
		});
		const input = buildInput(null, { freshnessMs: 2_000 });
		// Only the sibling baseline carries the dying approval: the candidate is never
		// re-ingested into the claim mirror in a way that conflicts with the harness seed,
		// and the sibling's final write would be newer than the seed anyway.
		const baselines = (input.laneTrackBaselines as unknown[]).map((row) => {
			const typed = row as { bindingId: string };
			if (typed.bindingId !== lane.bindingId) return row;
			return {
				...(row as Record<string, unknown>),
				evidence: dyingSibling,
				reReadPins: pinsFor(dyingSibling),
			};
		});
		input.laneTrackBaselines = baselines as never;
		input.finalEvidenceRecheck = (async () => {
			// The deferral: the provider/episode answers arrive only after the expiry died.
			await new Promise((resolve) => setTimeout(resolve, 400));
			const read = (await defaultRecheck()) as {
				tracks: { bindingId: string; evidence: unknown; reReadPins: unknown }[];
			};
			return {
				...read,
				tracks: read.tracks.map((row) => {
					if (row.bindingId !== lane.bindingId) return row;
					const fresh = { ...dyingSibling, evidenceAt: Date.now() };
					return { ...row, evidence: fresh, reReadPins: pinsFor(fresh) };
				}),
			};
		}) as never;
		const result = await runDevinDispatch(input as never);
		expect(result).toEqual({ kind: "blocked", reasons: ["final-approval-expired"] });
		expect(posts).toHaveLength(0);
	});

	it("a freeze beginning while the final evidence is deferred mutates no mirror or claim and sends nothing", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts, storage } = await boundarySetup();
		let frozen = false;
		const recheck = async () => {
			// The freeze begins inside the deferred evidence window — after the pre-pass
			// ingest, before the final batch could be written.
			const read = await defaultRecheck();
			frozen = true;
			return read;
		};
		const input = buildInput(recheck, { mayWrite: () => !frozen, freshnessMs: 2_000 });
		const dump = () =>
			JSON.stringify([...storage.map.keys()].sort().map((key) => [key, storage.map.get(key)]));
		const before = dump();
		const result = await runDevinDispatch(input as never);
		expect(result).toEqual({ kind: "inactive", reason: "registry-unavailable" });
		expect(posts).toHaveLength(0);
		// The complete KV — task authority, latest assignments, lane hold mirrors, claims —
		// is byte-identical: the pre-pass ingest was a duplicate of the harness seed, and
		// the freeze stopped the final batch before its first write.
		expect(dump()).toEqual(before);
	});

	it("blocks when a baseline snapshot is missing, empty or carries no pins", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts } = await boundarySetup();
		const input = buildInput(defaultRecheck) as Record<string, unknown>;
		expect(await runDevinDispatch({ ...input, laneTrackBaselines: [] } as never)).toEqual({
			kind: "blocked",
			reasons: ["final-baseline-invalid"],
		});
		const baselines = input.laneTrackBaselines as Record<string, unknown>[];
		expect(
			await runDevinDispatch({
				...input,
				laneTrackBaselines: baselines.map((row) => ({ ...row, reReadPins: null })),
			} as never),
		).toEqual({ kind: "blocked", reasons: ["final-baseline-invalid"] });
		expect(
			await runDevinDispatch({ ...input, laneTrackBaselines: baselines.slice(0, 1) } as never),
		).toEqual({ kind: "blocked", reasons: ["final-baseline-invalid"] });
		expect(posts).toHaveLength(0);
	});

	it("blocks when the final read itself throws rather than answering", async () => {
		const { runDevinDispatch, buildInput, posts } = await boundarySetup();
		const throwing = async () => {
			throw new Error("synthetic transport failure");
		};
		const result = await runDevinDispatch(buildInput(throwing) as never);
		expect(result).toEqual({ kind: "blocked", reasons: ["final-evidence-unavailable"] });
		expect(posts).toHaveLength(0);
	});

	it("blocks when the READY observation aged out during the boundary's own delayed read", async () => {
		const { runDevinDispatch, buildInput, defaultRecheck, posts, now } = await boundarySetup();
		const recheck = async () => {
			// The boundary's I/O itself takes longer than the freshness budget: the READY
			// observation it was built on is stale by the time it completes.
			await new Promise((resolve) => setTimeout(resolve, 600));
			return defaultRecheck();
		};
		const result = await runDevinDispatch(buildInput(recheck, { observedAt: now - 100 }) as never);
		expect(result).toEqual({ kind: "blocked", reasons: ["ready-observation-stale"] });
		expect(posts).toHaveLength(0);
	});
});

describe("the production Track hook composition", () => {
	const TRACK_ORIGIN = "https://track.example.test";
	const HOOK_CREDENTIAL = "hook-read-credential";

	function trackHookSetting(workspaceId: string, overrides: Record<string, unknown> = {}) {
		return JSON.stringify({
			enabled: true,
			admissionUrl: `${TRACK_ORIGIN}/api/dispatch-admission`,
			workspaceSlug: "gateweave",
			agentsWorkspaceId: workspaceId,
			trackWorkspaceId: "tw_remote_track",
			admittedStates: ["todo", "in_progress"],
			lanes: [
				{
					lane: lanes[0].lane,
					bindingId: lanes[0].bindingId,
					sessionHandle: lanes[0].sessionHandle,
					taskKey: "TEST-1001",
					taskRevision: 7,
					registrationGeneration: "rotation/1",
					approvalId: "apv_lane-one+current",
				},
				{
					lane: lanes[1].lane,
					bindingId: lanes[1].bindingId,
					sessionHandle: lanes[1].sessionHandle,
					taskKey: "TEST-1002",
					taskRevision: 3,
					registrationGeneration: "rotation/2",
					approvalId: "apv_lane-two+current",
				},
			],
			...overrides,
		});
	}

	function positiveAdmissionWire(laneIndex: 0 | 1, approvalExpiry: number) {
		const lane = lanes[laneIndex];
		const now = Date.now();
		return {
			ok: true,
			authenticated: true,
			workspaceId: "tw_remote_track",
			taskKey: laneIndex === 0 ? "TEST-1001" : "TEST-1002",
			taskRevision: laneIndex === 0 ? 7 : 3,
			lane: lane.lane,
			bindingId: lane.bindingId,
			registrationGeneration: laneIndex === 0 ? "rotation/1" : "rotation/2",
			approvalId: laneIndex === 0 ? "apv_lane-one+current" : "apv_lane-two+current",
			approvalExpiresAt: approvalExpiry,
			trackTaskState: "todo",
			holds: [],
			evidenceAt: now - 500,
		};
	}

	class FakeTrack {
		/** Stable per approval, as Track issues it: every read of the same approval agrees. */
		readonly approvalExpiry = Date.now() + 60 * 60_000;
		readonly posts: { body: unknown; authorization: string | null }[] = [];
		/** Per-task answer override: a wire object, or a canonical refusal code. */
		answers: Record<string, unknown> = {};
		fetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const body = JSON.parse(String(init?.body));
			this.posts.push({
				body,
				authorization: new Headers(init?.headers).get("authorization"),
			});
			const laneIndex = body.taskKey === "TEST-1001" ? 0 : body.taskKey === "TEST-1002" ? 1 : -1;
			if (laneIndex < 0) {
				return Response.json({
					ok: false,
					authenticated: true,
					reason: "task-not-found",
					evidenceAt: Date.now() - 100,
				});
			}
			const answer = this.answers[body.taskKey as string];
			if (typeof answer === "string") {
				return Response.json({
					ok: false,
					authenticated: true,
					reason: answer,
					evidenceAt: Date.now() - 100,
				});
			}
			if (answer) return Response.json(answer);
			return Response.json(positiveAdmissionWire(laneIndex as 0 | 1, this.approvalExpiry));
		};
	}

	function routedFetch(provider: FakeProvider, track: FakeTrack) {
		return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const requestUrl = input instanceof Request ? input.url : input;
			if (new URL(requestUrl).origin === TRACK_ORIGIN) return track.fetch(input, init);
			return provider.fetch(input, init);
		};
	}

	async function prepareHooked(
		workspaceId: string,
		extraSettings: Record<string, string | null> = {},
	) {
		const stub = await heldRegistry(workspaceId);
		await stub.setDevinDispatcherSettings({
			...settings(workspaceId),
			AGENTS_DEVIN_TRACK_HOOK: trackHookSetting(workspaceId),
			AGENTS_DEVIN_TRACK_READ_TOKEN: HOOK_CREDENTIAL,
			...extraSettings,
		});
		for (const lane of lanes) {
			await stub.setDevinDispatcherEvidence(lane.bindingId, null, providerEvidence());
			await stub.writeDevinDispatcherOperator(workspaceId, lane.lane, 1, true, false);
		}
		await stub.useRealTrackHook();
		return stub;
	}

	it("dispatches both waiting lanes through the real authenticated read in the fully injected valid case", async () => {
		const workspaceId = "hook-valid-replay";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
		const track = new FakeTrack();
		vi.stubGlobal("fetch", routedFetch(provider, track));
		const stub = await prepareHooked(workspaceId);

		await stub.alarmNow();

		expect(provider.posts).toHaveLength(2);
		for (const [index, lane] of lanes.entries()) {
			const taskKey = index === 0 ? "TEST-1001" : "TEST-1002";
			const claim = await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lane, taskKey, `${lane.bindingId}-next`, index === 0 ? 7 : 3),
			);
			expect(claim?.state).toBe("delivered");
		}
		// Read economics, by design: one pre-pass read per lane (2), plus the single shared
		// final read of every lane once per tick (2) — four total no matter how many
		// candidates wait, because the boundary snapshot is shared across them. No read is
		// ever the reused pre-await snapshot.
		expect(track.posts).toHaveLength(4);
		const taskKeys = track.posts.map((post) => (post.body as { taskKey: string }).taskKey).sort();
		expect(taskKeys).toEqual(["TEST-1001", "TEST-1001", "TEST-1002", "TEST-1002"]);
		for (const post of track.posts) {
			expect(Object.keys(post.body as object).sort()).toEqual(["taskKey", "workspace"]);
			expect((post.body as { workspace: string }).workspace).toBe("gateweave");
			expect(post.authorization).toBe(`Bearer ${HOOK_CREDENTIAL}`);
		}
		// Nothing derived ever carries the credential into the durable claim.
		const firstClaim = await stub.readDevinDispatcherClaim(
			claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
		);
		expect(JSON.stringify(firstClaim)).not.toContain(HOOK_CREDENTIAL);
	});

	it("leaves the hooked lanes to the test when the alarm armed during set-up fires on its own", async () => {
		const workspaceId = "hook-own-alarm";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
		const track = new FakeTrack();
		vi.stubGlobal("fetch", routedFetch(provider, track));
		const stub = await prepareHooked(workspaceId);
		await untilArmedAlarmFired(stub);
		expect(provider.sessionReads.size).toBe(0);
		expect(track.posts).toHaveLength(0);

		await stub.alarmNow();

		expect(provider.posts).toHaveLength(2);
	});

	it("sees a hold injected during the delayed provider and episode reads, because the shared Track read is last", async () => {
		const workspaceId = "hook-ordering-hold";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
		const track = new FakeTrack();
		// The provider and episode final reads are slow. The hold is injected exactly when
		// the candidate's FINAL episode re-read begins — deep inside that slow window. If
		// the shared Track read ran before the provider/episode reads, it would miss the
		// hold entirely; running last, it must see it.
		provider.rereadDelayMs = 200;
		let holdInjected = false;
		provider.onSessionRead = async (_bindingId, reads) => {
			if (reads >= 3) holdInjected = true;
		};
		const original = track.fetch;
		let trackReads = 0;
		track.fetch = async (input, init) => {
			trackReads += 1;
			const body = JSON.parse(String(init?.body));
			if (holdInjected && body.taskKey === "TEST-1002") {
				const wire = positiveAdmissionWire(1, track.approvalExpiry) as Record<string, unknown>;
				return Response.json({ ...wire, holds: ["freeze"] });
			}
			return original(input, init);
		};
		vi.stubGlobal("fetch", routedFetch(provider, track));
		const stub = await prepareHooked(workspaceId);

		await stub.alarmNow();

		// The shared read did happen — pre-pass two plus shared two — and it was late
		// enough to see the hold: no candidate proceeded, nothing was posted or claimed.
		expect(trackReads).toBe(4);
		expect(holdInjected).toBe(true);
		expect(provider.posts).toHaveLength(0);
		for (const [laneIndex, lane] of lanes.entries()) {
			expect(
				await stub.readDevinDispatcherClaim(
					claimLookup(
						workspaceId,
						lane,
						laneIndex === 0 ? "TEST-1001" : "TEST-1002",
						`${lane.bindingId}-next`,
						laneIndex === 0 ? 7 : 3,
					),
				),
			).toBeNull();
		}
	});

	it("spends no episode or shared Track reads on lanes whose provider evidence is missing, paid, unknown, unconfirmed or tokenless", async () => {
		const variants: [string, unknown][] = [
			["null", null],
			["paid", providerEvidence({ billing: "paid" })],
			["unknown", providerEvidence({ billing: "unknown" })],
			["unconfirmed", providerEvidence({ freeEligibilityConfirmed: false })],
			["tokenless", providerEvidence({ tokenPresent: false })],
		];
		for (const [label, evidenceValue] of variants) {
			const workspaceId = `hook-skip-${label}`;
			const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
			const track = new FakeTrack();
			vi.stubGlobal("fetch", routedFetch(provider, track));
			const stub = await prepareHooked(workspaceId);
			for (const lane of lanes) {
				await stub.setDevinDispatcherEvidence(lane.bindingId, null, evidenceValue);
			}

			await stub.alarmNow();

			// Exactly the two pre-pass admission reads: no lane was eligible, so the shared
			// final read was never spent and nothing was posted.
			expect(track.posts).toHaveLength(2);
			expect(provider.posts).toHaveLength(0);
		}
	});

	it("never re-reads the episode of a paid lane while its valid sibling dispatches", async () => {
		const workspaceId = "hook-skip-paid-mixed";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
		const track = new FakeTrack();
		vi.stubGlobal("fetch", routedFetch(provider, track));
		const stub = await prepareHooked(workspaceId);
		await stub.setDevinDispatcherEvidence(
			"worker-one",
			null,
			providerEvidence({ billing: "paid" }),
		);

		await stub.alarmNow();

		// The valid sibling dispatches; the paid lane never does.
		expect(provider.posts).toHaveLength(1);
		expect(provider.posts[0]?.sessionId).toBe(sessions[1]?.sessionId);
		// The shared read still happens once for the surviving candidate.
		expect(track.posts).toHaveLength(4);
		// The counter proof: the paid lane's session is never re-read beyond the scan,
		// while the eligible lane pays for its preparation and final confirmation.
		const paidReads = provider.sessionReads.get("worker-one") ?? 0;
		const validReads = provider.sessionReads.get("worker-two") ?? 0;
		expect(validReads - paidReads).toBeGreaterThanOrEqual(2);
	});

	it("rejects a sole eligible lane whose final provider stamp regresses by one millisecond before the shared Track read", async () => {
		const workspaceId = "hook-provider-regress";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
		const track = new FakeTrack();
		vi.stubGlobal("fetch", routedFetch(provider, track));
		const stub = await prepareHooked(workspaceId);
		// Lane two is never eligible, so lane one is the sole possible survivor — and its
		// final provider stamp steps backwards by exactly one millisecond.
		await stub.setDevinDispatcherEvidence(
			"worker-two",
			null,
			providerEvidence({ billing: "paid" }),
		);
		await stub.setDevinDispatcherProviderRegress("worker-one", 1);

		await stub.alarmNow();

		// Exactly the two pre-pass admission reads: the regression is rejected before the
		// shared all-lane Track network is spent, so no claim and no POST exist.
		expect(track.posts).toHaveLength(2);
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("settles a rejected provider read and a held episode read before the shared Track phase starts", async () => {
		const workspaceId = "hook-allsettled-order";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
		const track = new FakeTrack();
		vi.stubGlobal("fetch", routedFetch(provider, track));
		const stub = await prepareHooked(workspaceId);
		// Lane one's final provider read rejects fast; its episode read is the slow one.
		await stub.setDevinDispatcherProviderThrow("worker-one");
		// Arm the hold exactly when lane one's preparation completes, so only the FINAL
		// episode re-read hangs — the preparation itself flows normally.
		provider.onSessionRead = async (bindingId, reads) => {
			if (bindingId === "worker-one" && reads >= 2) provider.heldReReads.add("worker-one");
		};

		const alarm = stub.alarmNow();
		// Wait until lane one's final episode re-read is in flight (and held).
		await vi.waitFor(
			() => {
				expect(provider.sessionReads.get("worker-one") ?? 0).toBeGreaterThanOrEqual(3);
			},
			{ timeout: 10_000, interval: 20 },
		);
		// The provider read rejected long ago; the episode read is still held. Give the
		// composition every chance to misbehave: the shared Track phase must NOT start
		// while a started authorization call is still running.
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(track.posts).toHaveLength(2);
		provider.heldReReads.delete("worker-one");
		await alarm;

		// Lane two — the different eligible candidate — dispatches; lane one never does.
		expect(provider.posts).toHaveLength(1);
		expect(provider.posts[0]?.sessionId).toBe(sessions[1]?.sessionId);
		expect(track.posts).toHaveLength(4);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("stops both simultaneous candidates consistently when the shared read sees a new sibling hold or an unknown one", async () => {
		for (const [index, flip] of (["hold-appears", "holds-unknown"] as const).entries()) {
			const workspaceId = `hook-shared-flip-${index}`;
			const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
			const track = new FakeTrack();
			// The pre-pass answers clean positives; the shared final read is the first time
			// the flip is visible — a new hold on lane-two's task, or holds turning unknown.
			let reads = 0;
			const original = track.fetch;
			track.fetch = async (input, init) => {
				reads += 1;
				if (reads > 2) {
					const body = JSON.parse(String(init?.body));
					if (body.taskKey === "TEST-1002") {
						if (flip === "hold-appears") {
							const wire = positiveAdmissionWire(1, track.approvalExpiry) as Record<
								string,
								unknown
							>;
							return Response.json({ ...wire, holds: ["freeze"] });
						}
						return Response.json({
							ok: false,
							authenticated: true,
							reason: "holds-unknown",
							evidenceAt: Date.now() - 100,
						});
					}
				}
				return original(input, init);
			};
			vi.stubGlobal("fetch", routedFetch(provider, track));
			const stub = await prepareHooked(workspaceId);

			await stub.alarmNow();

			// Both candidates stop: there is exactly one snapshot, so no candidate can
			// proceed from an older positive while the other sees the hold.
			expect(provider.posts).toHaveLength(0);
			for (const [laneIndex, lane] of lanes.entries()) {
				expect(
					await stub.readDevinDispatcherClaim(
						claimLookup(
							workspaceId,
							lane,
							laneIndex === 0 ? "TEST-1001" : "TEST-1002",
							`${lane.bindingId}-next`,
							laneIndex === 0 ? 7 : 3,
						),
					),
				).toBeNull();
			}
		}
	});

	it("blocks every lane when the sibling's wire answers a canonical refusal", async () => {
		const workspaceId = "hook-sibling-refusal";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		const track = new FakeTrack();
		// lane-two's task is ineligible this cycle: the all-lanes pre-pass requirement means
		// lane-one — itself perfectly positive — may not claim or send anything either.
		track.answers["TEST-1002"] = "task-ineligible";
		vi.stubGlobal("fetch", routedFetch(provider, track));
		const stub = await prepareHooked(workspaceId);

		await stub.alarmNow();

		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
	});

	it("fails closed when the hook config is unset, mismatched or the credential absent", async () => {
		const failureSettings: Record<string, string | null>[] = [
			{ AGENTS_DEVIN_TRACK_HOOK: null },
			{ AGENTS_DEVIN_TRACK_READ_TOKEN: null },
			{ AGENTS_DEVIN_TRACK_HOOK: trackHookSetting("some-other-workspace") },
			{ AGENTS_DEVIN_TRACK_HOOK: "not json" },
		];
		for (const [index, extra] of failureSettings.entries()) {
			const workspaceId = `hook-disabled-${index}`;
			const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
			const track = new FakeTrack();
			vi.stubGlobal("fetch", routedFetch(provider, track));
			const stub = await prepareHooked(workspaceId, extra);
			await stub.alarmNow();
			expect(provider.posts).toHaveLength(0);
			expect(
				await stub.readDevinDispatcherClaim(
					claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
				),
			).toBeNull();
		}
	});
});
