import { runDurableObjectAlarm } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENTS_STAGING, bindDispatchId, devinDispatcherConfigFor } from "../src";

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
	constructor(private readonly states: Record<string, "waiting" | "working">) {}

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
			const state = this.states[session.bindingId] ?? "working";
			const handoff = `${session.bindingId}-next`;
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
		const state = this.states[session.bindingId] ?? "working";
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
) {
	const episodeId = `${lane.bindingId}:${handoff}:${eventFor(lane.bindingId, handoff)}`;
	return {
		workspaceId,
		lane: lane.lane,
		bindingId: lane.bindingId,
		episodeId,
		taskKey,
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
			const lookup = claimLookup(workspaceId, lane, taskKey, `${lane.bindingId}-next`);
			expect(provider.posts.map((post) => JSON.stringify(post.body))).toContain(
				JSON.stringify({ message: `GW-DISPATCH-RECEIPT ${lookup.dispatchId}` }),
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
					claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next"),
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
				claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next"),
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
					claimLookup(workspaceId, lanes[0], "TEST-1001", "worker-one-next"),
				),
			).toBeNull();
		}
		expect(provider.posts).toHaveLength(0);
	});
});
