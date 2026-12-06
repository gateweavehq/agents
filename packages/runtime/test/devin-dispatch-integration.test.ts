import {
	type ClaimBinding,
	type DevinWatchdogBinding,
	type DevinWatchdogScanState,
	DispatchClaimStore,
	devinDispatchReceiptLine,
	observeDevinWorker,
	sendPreparedDevinMessage,
} from "@gateweave/agents-registry";
import { describe, expect, it } from "vitest";
import {
	bindDispatchId,
	type DispatchObservation,
	evaluateDispatch,
} from "../src/devin-dispatch-policy";

const NOW = 1_800_000_000_000;
const FRESHNESS = 5_000;
const MAX_AGE = 60_000;
const orgId = "org-integration123";
const token = "fixture-send-token";
const dispatcherSender = "gateweave-dispatcher";

function fakeStorage() {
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

interface Lane {
	name: string;
	bindingId: string;
	sessionId: string;
	scan: DevinWatchdogScanState | null;
}

function lane(name: string, bindingId: string, sessionLetter: string): Lane {
	return { name, bindingId, sessionId: `devin-${sessionLetter.repeat(32)}`, scan: null };
}

function watchdogBinding(lane: Lane): DevinWatchdogBinding {
	return { bindingId: lane.bindingId, sessionId: lane.sessionId };
}

const senderConfig = {
	enabled: true as const,
	orgId,
	sessions: [
		{ bindingId: "worker-one", sessionId: `devin-${"a".repeat(32)}` },
		{ bindingId: "worker-two", sessionId: `devin-${"b".repeat(32)}` },
	],
};

interface TrackEvidence {
	taskKey: string;
	taskRevision: number;
	trackTaskState: string;
	trackApprovalPositive: boolean;
	evidenceAt: number;
	approvalExpiresAt: number;
}

function approvedTrack(taskKey: string, taskRevision: number): TrackEvidence {
	return {
		taskKey,
		taskRevision,
		trackTaskState: "todo",
		trackApprovalPositive: true,
		evidenceAt: NOW - 100,
		approvalExpiresAt: NOW + 60_000,
	};
}

function fakeFetch(respond: (url: string) => Response | Promise<Response>) {
	const calls: { url: string; init?: RequestInit }[] = [];
	return {
		calls,
		fetcher: async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			calls.push({ url, init });
			return respond(url);
		},
	};
}

function readyRows(handoffKey: string, eventId: string) {
	return [
		{
			event_id: eventId,
			source: "devin",
			message: `The bounded assignment is ready.\n\nGW-HANDOFF READY ${handoffKey}`,
		},
	];
}

interface Harness {
	store: DispatchClaimStore;
	calls: { url: string; init?: RequestInit }[];
	fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

function harness(respond: (url: string) => Response | Promise<Response> = () => new Response()) {
	const transport = fakeFetch(respond);
	return {
		store: new DispatchClaimStore(fakeStorage(), MAX_AGE),
		calls: transport.calls,
		fetcher: transport.fetcher,
	};
}

function operator(h: Harness, lane: Lane, generation: number, armed: boolean, paused: boolean) {
	expect(
		h.store.writeOperatorReceipt("ws-1", lane.name, { generation, armed, paused }, NOW),
	).toEqual({ written: true });
}

interface DispatchInput {
	track: TrackEvidence;
	billing?: DispatchObservation["billing"];
	freeEligibilityConfirmed?: boolean;
	holds?: readonly string[];
	tokenPresent?: boolean;
	handoffKey: string;
	eventId: string;
}

async function dispatchLane(h: Harness, lane: Lane, input: DispatchInput) {
	const poll = await observeDevinWorker(
		watchdogBinding(lane),
		lane.scan,
		async () => ({ status: "running", status_detail: "waiting_for_user" }),
		async () => ({
			items: readyRows(input.handoffKey, input.eventId),
			endCursor: null,
			hasNextPage: false,
		}),
	);
	if (poll.scan) lane.scan = poll.scan;
	const observation = poll.observation;
	if (observation.state !== "waiting") return { posted: false as const, observation };

	const scope = {
		lane: lane.name,
		sessionId: lane.sessionId,
		taskKey: input.track.taskKey,
		taskRevision: input.track.taskRevision,
		episodeId: observation.episodeKey,
	};
	const providerEvidenceAt = NOW - 100;
	const observed: DispatchObservation = {
		lane: lane.name,
		sessionId: lane.sessionId,
		taskKey: input.track.taskKey,
		taskRevision: input.track.taskRevision,
		episodeId: observation.episodeKey,
		episodeState: "waiting-ready",
		billing: input.billing ?? "free",
		freeEligibilityConfirmed: input.freeEligibilityConfirmed ?? true,
		holds: input.holds ?? [],
		providerEvidenceAt,
		trackEvidenceAt: input.track.evidenceAt,
		tokenPresent: input.tokenPresent ?? true,
		trackApprovalPositive: input.track.trackApprovalPositive,
		trackTaskState: input.track.trackTaskState,
	};
	const eligibility = evaluateDispatch({ scope, observed, now: NOW, freshnessMs: FRESHNESS });

	h.store.writeAuthoritySnapshot(
		{
			workspaceId: "ws-1",
			lane: lane.name,
			bindingId: lane.bindingId,
			taskKey: input.track.taskKey,
		},
		{
			taskRevision: input.track.taskRevision,
			approvalPositive: input.track.trackApprovalPositive,
			approvalExpiresAt: input.track.approvalExpiresAt,
			ownerLane: lane.name,
			ownerBindingId: lane.bindingId,
			evidenceAt: input.track.evidenceAt,
		},
		NOW,
		FRESHNESS,
	);
	if (eligibility.decision !== "eligible")
		return { posted: false as const, observation, eligibility };

	const binding: ClaimBinding = {
		workspaceId: "ws-1",
		lane: lane.name,
		bindingId: lane.bindingId,
		episodeId: observation.episodeKey,
		taskKey: input.track.taskKey,
		dispatchId: bindDispatchId(input.track.taskKey, observation.episodeKey),
		dispatcherSender,
		sessionHandle: `handle-${lane.sessionId}`,
	};
	const claim = h.store.claim(binding, input.track.taskRevision, NOW);
	if (claim.outcome !== "claimed")
		return { posted: false as const, observation, eligibility, claim };

	const receipt = devinDispatchReceiptLine(binding.dispatchId);
	if (!receipt) throw new Error("fixture receipt invalid");
	const adapterOutcome = await sendPreparedDevinMessage(
		{
			orgId,
			bindingId: lane.bindingId,
			dispatchId: binding.dispatchId,
			message: `Continue ${input.track.taskKey}.\n\n${receipt}`,
		},
		senderConfig,
		input.tokenPresent === false ? undefined : token,
		h.fetcher,
	);
	if (adapterOutcome.kind === "sent") h.store.settle(binding, "delivered", NOW + 1);
	if (adapterOutcome.kind === "rejected") h.store.settle(binding, "refused", NOW + 1);
	if (adapterOutcome.kind === "ambiguous") h.store.markAmbiguous(binding, NOW + 1);
	return { posted: true as const, observation, eligibility, claim, binding, adapterOutcome };
}

function readyInput(taskKey: string, revision: number, suffix: string): DispatchInput {
	return {
		track: approvedTrack(taskKey, revision),
		handoffKey: `${taskKey.toLowerCase()}-${suffix}`,
		eventId: `evt-${suffix}`,
	};
}

describe("AGT-275 synthetic observer-policy-claim-transport integration", () => {
	it("two authorized API-shaped lanes each produce one allowlisted POST and a durable settled receipt", async () => {
		const h = harness((url) =>
			Response.json({
				session_id: url.includes("aaaa") ? `devin-${"a".repeat(32)}` : `devin-${"b".repeat(32)}`,
				org_id: orgId,
			}),
		);
		const a = lane("lane-a", "worker-one", "a");
		const b = lane("lane-b", "worker-two", "b");
		operator(h, a, 1, true, false);
		operator(h, b, 1, true, false);

		const first = await dispatchLane(h, a, readyInput("CARD-210", 7, "lane-a"));
		const second = await dispatchLane(h, b, readyInput("CARD-999", 3, "lane-b"));

		expect(first.posted).toBe(true);
		expect(second.posted).toBe(true);
		if (!first.posted || !second.posted) throw new Error("setup");
		expect(first.adapterOutcome.kind).toBe("sent");
		expect(second.adapterOutcome.kind).toBe("sent");
		expect(h.calls).toHaveLength(2);
		expect(h.calls[0]?.url).toContain(`sessions/${a.sessionId}/messages`);
		expect(h.calls[1]?.url).toContain(`sessions/${b.sessionId}/messages`);
		expect(h.store.read(first.binding)?.state).toBe("delivered");
		expect(h.store.read(second.binding)?.state).toBe("delivered");
		expect(String(h.calls[0]?.init?.body)).toContain(
			`GW-DISPATCH-RECEIPT ${first.binding.dispatchId}`,
		);
	});

	it("unknown billing, revoked assignment and operator pause produce no POST", async () => {
		const unknown = harness(() => new Response("unexpected", { status: 503 }));
		const a = lane("lane-a", "worker-one", "a");
		operator(unknown, a, 1, true, false);
		const billing = await dispatchLane(unknown, a, {
			...readyInput("CARD-210", 7, "billing"),
			billing: "unknown",
		});
		expect(billing.posted).toBe(false);
		expect(unknown.calls).toHaveLength(0);
		const unconfirmed = await dispatchLane(unknown, a, {
			...readyInput("CARD-210", 7, "unconfirmed"),
			freeEligibilityConfirmed: false,
		});
		expect(unconfirmed.posted).toBe(false);
		expect(unknown.calls).toHaveLength(0);

		const revoked = harness(() => new Response("unexpected", { status: 503 }));
		const b = lane("lane-b", "worker-two", "b");
		operator(revoked, a, 1, true, false);
		expect(
			revoked.store.writeAuthoritySnapshot(
				{ workspaceId: "ws-1", lane: "lane-b", bindingId: "worker-two", taskKey: "CARD-210" },
				{
					taskRevision: 8,
					approvalPositive: true,
					approvalExpiresAt: NOW + 60_000,
					ownerLane: "lane-b",
					ownerBindingId: "worker-two",
					evidenceAt: NOW - 50,
				},
				NOW,
				FRESHNESS,
			),
		).toEqual({ written: true });
		const moved = await dispatchLane(revoked, a, readyInput("CARD-210", 7, "revoked"));
		expect(moved.posted).toBe(false);
		expect(revoked.calls).toHaveLength(0);
		void b;

		const paused = harness(() => new Response("unexpected", { status: 503 }));
		operator(paused, a, 1, true, true);
		const stopped = await dispatchLane(paused, a, readyInput("CARD-210", 7, "paused"));
		expect(stopped.posted).toBe(false);
		expect(paused.calls).toHaveLength(0);
	});

	it("duplicate and overlapping ticks never produce a duplicate POST", async () => {
		const h = harness(() =>
			Response.json({ session_id: `devin-${"a".repeat(32)}`, org_id: orgId }),
		);
		const a = lane("lane-a", "worker-one", "a");
		operator(h, a, 1, true, false);
		const input = readyInput("CARD-210", 7, "overlap");
		const [one, two] = await Promise.all([dispatchLane(h, a, input), dispatchLane(h, a, input)]);
		expect([one.posted, two.posted].filter(Boolean)).toHaveLength(1);
		expect(h.calls).toHaveLength(1);
		const again = await dispatchLane(h, a, input);
		expect(again.posted).toBe(false);
		expect(h.calls).toHaveLength(1);
	});

	it("lost acknowledgment is durably reconciled without any automatic duplicate POST", async () => {
		const h = harness(() => new Response("lost upstream", { status: 503 }));
		const a = lane("lane-a", "worker-one", "a");
		operator(h, a, 1, true, false);
		const input = readyInput("CARD-210", 7, "lost-ack");
		const first = await dispatchLane(h, a, input);
		if (!first.posted) throw new Error("setup");
		expect(first.adapterOutcome.kind).toBe("ambiguous");
		expect(h.store.read(first.binding)?.state).toBe("ambiguous");
		expect(h.store.releaseForAutomaticResend(first.binding).released).toBe(false);

		const retry = await dispatchLane(h, a, input);
		expect(retry.posted).toBe(false);
		expect(h.calls).toHaveLength(1);

		const receipt = {
			dispatchId: first.binding.dispatchId,
			deliveredAt: NOW + 500,
			sender: dispatcherSender,
			sessionId: first.binding.sessionHandle,
		};
		expect(
			h.store.reconcileAndSettle(
				{
					workspaceId: "ws-1",
					lane: a.name,
					bindingId: a.bindingId,
					episodeId: first.binding.episodeId,
					taskKey: first.binding.taskKey,
				},
				{ fromTrustedProviderRead: true, entries: [receipt] },
				NOW + 2,
			).transition,
		).toBe("applied");
		expect(h.store.read(first.binding)?.state).toBe("delivered");
		expect(h.calls).toHaveLength(1);
	});
});
