import { runDurableObjectAlarm } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AGENTS_STAGING,
	bindDispatchId,
	devinDispatcherConfigFor,
	devinDispatchPayloadMatchesClaim,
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
	constructor(
		private readonly states: Record<string, "waiting" | "working">,
		private readonly flip: Record<string, "working" | "rewait" | "gone"> = {},
	) {}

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
			return Response.json({
				items:
					state === "waiting"
						? [
								{
									event_id: eventFor(session.bindingId, handoff),
									source: "devin",
									message: `GW-HANDOFF READY ${handoff}\n`,
									created_at: 1_700_000_000,
								},
							]
						: [],
				end_cursor: null,
				has_next_page: false,
			});
		}
		this.sessionReads.set(session.bindingId, (this.sessionReads.get(session.bindingId) ?? 0) + 1);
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

async function prepare(
	workspaceId: string,
	omit: string[] = [],
	evidence: Record<string, { track: unknown; provider: unknown } | null> = {},
) {
	const stub = env.REGISTRY_STAGING.getByName(workspaceId);
	await stub.setDevinDispatcherSettings(settings(workspaceId, omit));
	for (const lane of lanes) {
		const row = evidence[lane.bindingId];
		if (row) await stub.setDevinDispatcherEvidence(lane.bindingId, row.track, row.provider);
		await stub.writeDevinDispatcherOperator(workspaceId, lane.lane, 1, true, false);
	}
	return stub;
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
		for (const envInput of [
			{ BETTER_AUTH_URL: "https://agents.gateweave.com", AGENTS_DEVIN_DISPATCHER: setting },
			{ BETTER_AUTH_URL: `${AGENTS_STAGING}/path`, AGENTS_DEVIN_DISPATCHER: setting },
			{ BETTER_AUTH_URL: AGENTS_STAGING, AGENTS_DEMO: "1", AGENTS_DEVIN_DISPATCHER: setting },
			{ BETTER_AUTH_URL: AGENTS_STAGING, AGENTS_DEVIN_DISPATCHER: setting },
		]) {
			const workspace = envInput.AGENTS_DEMO === "1" ? workspaceId : "other-workspace";
			expect(devinDispatcherConfigFor(envInput, workspace)).toBeNull();
		}
		expect(
			devinDispatcherConfigFor(
				{
					BETTER_AUTH_URL: AGENTS_STAGING,
					AGENTS_DEVIN_DISPATCHER: JSON.stringify({
						enabled: true,
						workspaceId,
						lanes: [{ ...lanes[0], sessionHandle: sessions[0].sessionId }, lanes[1]],
					}),
				},
				workspaceId,
			),
		).toBeNull();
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

		await runDurableObjectAlarm(stub);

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

	it("fails closed with no dispatcher opt-in, sender config, send credential or Track evidence", async () => {
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "waiting" });
		vi.stubGlobal("fetch", provider.fetch);
		for (const [index, omit] of [
			["AGENTS_DEVIN_DISPATCHER"],
			["AGENTS_DEVIN_MESSAGE_SENDER"],
			["AGENTS_DEVIN_MESSAGE_SENDER_TOKEN"],
			["AGENTS_DEVIN_WATCHDOG_TOKEN"],
		].entries()) {
			const workspaceId = `dispatcher-disabled-${index}`;
			await prepare(workspaceId, omit, {
				"worker-one": {
					track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
					provider: providerEvidence(),
				},
			});
			const stub = env.REGISTRY_STAGING.getByName(workspaceId);
			await runDurableObjectAlarm(stub);
		}
		const mismatchedOrgWorkspace = "dispatcher-sender-org-mismatch";
		const mismatchedOrgStub = await prepare(mismatchedOrgWorkspace, [], {
			"worker-one": {
				track: trackEvidence(mismatchedOrgWorkspace, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
		});
		await mismatchedOrgStub.setDevinDispatcherSettings({
			AGENTS_DEVIN_MESSAGE_SENDER: JSON.stringify({
				enabled: true,
				orgId: "org-other123456",
				sessions,
			}),
		});
		await runDurableObjectAlarm(mismatchedOrgStub);
		const mismatchedPinWorkspace = "dispatcher-sender-pin-mismatch";
		const mismatchedPinStub = await prepare(mismatchedPinWorkspace, [], {
			"worker-one": {
				track: trackEvidence(mismatchedPinWorkspace, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
		});
		await mismatchedPinStub.setDevinDispatcherSettings({
			AGENTS_DEVIN_MESSAGE_SENDER: JSON.stringify({
				enabled: true,
				orgId: ORG,
				sessions: [
					{ ...sessions[0], sessionId: "devin-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" },
					sessions[1],
				],
			}),
		});
		await runDurableObjectAlarm(mismatchedPinStub);
		const missingTrackWorkspace = "dispatcher-missing-track";
		await prepare(missingTrackWorkspace, [], {
			"worker-one": { track: null, provider: providerEvidence() },
		});
		await runDurableObjectAlarm(env.REGISTRY_STAGING.getByName(missingTrackWorkspace));
		expect(provider.posts).toHaveLength(0);
	});

	it("fails closed for unknown or missing billing evidence", async () => {
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		for (const [index, evidence] of [
			{ billing: "unknown", freeEligibilityConfirmed: false },
			null,
		].entries()) {
			const workspaceId = `dispatcher-billing-${index}`;
			const stub = await prepare(workspaceId, [], {
				"worker-one": {
					track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
					provider: evidence === null ? null : providerEvidence(evidence),
				},
			});
			await runDurableObjectAlarm(stub);
			expect(
				await stub.readDevinDispatcherClaim(
					claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
				),
			).toBeNull();
		}
		expect(provider.posts).toHaveLength(0);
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
		await runDurableObjectAlarm(stub);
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
			await runDurableObjectAlarm(stub);
			expect(
				await stub.readDevinDispatcherClaim(
					claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
				),
			).toBeNull();
		}
		expect(provider.posts).toHaveLength(0);
	});

	it("a working lane's active hold blocks the waiting lane before any claim or POST", async () => {
		const workspaceId = "dispatcher-cross-lane-hold";
		const provider = new FakeProvider({ "worker-one": "waiting", "worker-two": "working" });
		vi.stubGlobal("fetch", provider.fetch);
		const stub = await prepare(workspaceId, [], {
			"worker-one": {
				track: trackEvidence(workspaceId, lanes[0], "TEST-1001", 7),
				provider: providerEvidence(),
			},
			"worker-two": {
				track: trackEvidence(workspaceId, lanes[1], "TEST-1002", 3, {
					holds: ["incident-response"],
				}),
				provider: providerEvidence(),
			},
		});
		await runDurableObjectAlarm(stub);
		expect(provider.posts).toHaveLength(0);
		expect(
			await stub.readDevinDispatcherClaim(
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next", 7),
			),
		).toBeNull();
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
		await runDurableObjectAlarm(stub);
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
		await runDurableObjectAlarm(stub);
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
		await runDurableObjectAlarm(stub);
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
		await runDurableObjectAlarm(stub);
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
		await runDurableObjectAlarm(stub);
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
		await runDurableObjectAlarm(stub);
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
