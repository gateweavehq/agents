import {
	type ClaimBinding,
	type DevinWatchdogBinding,
	type DevinWatchdogScanState,
	DispatchClaimStore,
	devinDispatchReceiptLine,
	observeDevinWorker,
	readDevinDispatchReceipt,
	readDevinSessionDetails,
	readDevinSessionMessagesPage,
	sendPreparedDevinMessage,
} from "@gateweave/agents-registry";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	bindDispatchId,
	type DispatchObservation,
	evaluateDispatch,
} from "../src/devin-dispatch-policy";

const NOW = 1_800_000_000_000;
const FRESHNESS = 5_000;
const AFTER_PROVIDER_ACCEPTANCE = NOW + 600;
const MAX_AGE = 60_000;
const orgId = "org-integration123";
const readToken = "fixture-read-token";
const sendToken = "fixture-send-token";
const wrongSendToken = "fixture-wrong-send-token";
const dispatcherSender = "gateweave-dispatcher";
const otherSender = "other-dispatcher";

afterEach(() => {
	vi.unstubAllGlobals();
});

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
	sessionHandle: string;
	scan: DevinWatchdogScanState | null;
}

function lane(name: string, bindingId: string, sessionLetter: string): Lane {
	return {
		name,
		bindingId,
		sessionId: `devin-${sessionLetter.repeat(32)}`,
		sessionHandle: `opaque-${bindingId}`,
		scan: null,
	};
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
	authenticated: true;
	workspaceId: string;
	lane: string;
	bindingId: string;
	ownerLane: string;
	ownerBindingId: string;
	taskKey: string;
	taskRevision: number;
	trackTaskState: string;
	trackApprovalPositive: boolean;
	evidenceAt: number;
	approvalExpiresAt: number;
}

function approvedTrack(
	evidenceLane: Lane,
	taskKey: string,
	taskRevision: number,
	assignment = { lane: evidenceLane.name, bindingId: evidenceLane.bindingId },
): TrackEvidence {
	return {
		authenticated: true,
		workspaceId: "ws-1",
		lane: evidenceLane.name,
		bindingId: evidenceLane.bindingId,
		ownerLane: assignment.lane,
		ownerBindingId: assignment.bindingId,
		taskKey,
		taskRevision,
		trackTaskState: "todo",
		trackApprovalPositive: true,
		evidenceAt: NOW - 100,
		approvalExpiresAt: NOW + 60_000,
	};
}

interface ProviderEvidence {
	billing: DispatchObservation["billing"];
	freeEligibilityConfirmed: boolean;
	providerEvidenceAt: number;
	tokenPresent: boolean;
}

function freeProviderEvidence(): ProviderEvidence {
	return {
		billing: "free",
		freeEligibilityConfirmed: true,
		providerEvidenceAt: NOW - 100,
		tokenPresent: true,
	};
}

interface MessagePageFixture {
	items: {
		event_id: string;
		source: string;
		message: string;
	}[];
	end_cursor: string | null;
	has_next_page: boolean;
}

interface LaneScript {
	details: unknown;
	pages: MessagePageFixture[];
}

type PostMode = "ack" | "drop-after-accept" | "fail-before-accept";

class FakeDevinProvider {
	readonly calls: { url: string; method: string; authorization: string | null }[] = [];
	readonly posts: { url: string; authorization: string | null; body: unknown }[] = [];
	readonly accepted: {
		dispatchId: string;
		deliveredAt: number;
		sender: string;
		sessionId: string;
	}[] = [];
	postMode: PostMode = "ack";
	private readonly scripts = new Map<string, LaneScript>();
	private readonly lanesBySession = new Map<string, Lane>();

	constructor(lanes: readonly Lane[]) {
		for (const row of lanes) this.lanesBySession.set(row.sessionId, row);
	}

	setScript(lane: Lane, script: LaneScript): void {
		this.scripts.set(lane.sessionId, script);
	}

	history() {
		return {
			fromTrustedProviderRead: true as const,
			entries: this.accepted.map((entry) => ({ ...entry })),
		};
	}

	readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = new URL(String(input));
		const method = init?.method ?? "GET";
		const authorization = new Headers(init?.headers).get("authorization");
		this.calls.push({ url: url.toString(), method, authorization });
		const match = /^\/v3\/organizations\/([^/]+)\/sessions\/([^/]+)(\/messages)?$/.exec(
			url.pathname,
		);
		if (!match || decodeURIComponent(match[1] ?? "") !== orgId) {
			return new Response("not found", { status: 404 });
		}
		const lane = this.lanesBySession.get(decodeURIComponent(match[2] ?? ""));
		if (!lane) return new Response("not found", { status: 404 });
		const isMessages = match[3] === "/messages";

		if (method === "GET" && !isMessages) {
			if (authorization !== `Bearer ${readToken}`) return new Response("denied", { status: 401 });
			return Response.json(
				this.scripts.get(lane.sessionId)?.details ?? {
					status: "running",
					status_detail: "working",
				},
			);
		}

		if (method === "GET" && isMessages) {
			if (authorization !== `Bearer ${readToken}`) return new Response("denied", { status: 401 });
			const pages = this.scripts.get(lane.sessionId)?.pages ?? [];
			const after = url.searchParams.get("after");
			let index = 0;
			if (after) {
				const previous = pages.findIndex((page) => page.end_cursor === after);
				index = previous + 1;
			}
			const page = pages[Math.min(index, Math.max(0, pages.length - 1))] ?? {
				items: [],
				end_cursor: null,
				has_next_page: false,
			};
			return Response.json(page);
		}

		if (method === "POST" && isMessages) {
			const sender =
				authorization === `Bearer ${sendToken}`
					? dispatcherSender
					: authorization === `Bearer ${wrongSendToken}`
						? otherSender
						: null;
			const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
			this.posts.push({ url: url.toString(), authorization, body });
			if (!sender) return new Response("denied", { status: 401 });
			if (this.postMode === "fail-before-accept") {
				return new Response("lost before acceptance", { status: 503 });
			}
			const message = body && typeof body.message === "string" ? body.message : "";
			const dispatchId = readDevinDispatchReceipt(message);
			if (!dispatchId) return new Response("missing receipt", { status: 422 });
			this.accepted.push({
				dispatchId,
				deliveredAt: NOW + 500 + this.accepted.length,
				sender,
				sessionId: lane.sessionHandle,
			});
			if (this.postMode === "drop-after-accept") {
				return new Response("acknowledgment lost", { status: 503 });
			}
			return Response.json({ session_id: lane.sessionId, org_id: orgId });
		}

		return new Response("method not allowed", { status: 405 });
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

function waitingScript(handoffKey: string, eventId: string): LaneScript {
	const cursor = `cursor-${eventId}`;
	return {
		details: { status: "running", status_detail: "waiting_for_user" },
		pages: [
			{
				items: [
					{
						event_id: `${eventId}-noise`,
						source: "devin",
						message: "The worker is still reasoning.",
					},
				],
				end_cursor: cursor,
				has_next_page: true,
			},
			{
				items: readyRows(handoffKey, eventId),
				end_cursor: null,
				has_next_page: false,
			},
		],
	};
}

function workingScript(): LaneScript {
	return {
		details: { status: "running", status_detail: "working" },
		pages: [],
	};
}

interface Harness {
	store: DispatchClaimStore;
	provider: FakeDevinProvider;
	fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

function harness(...lanes: Lane[]): Harness {
	const provider = new FakeDevinProvider(lanes);
	vi.stubGlobal("fetch", provider.fetch);
	return {
		store: new DispatchClaimStore(fakeStorage(), MAX_AGE),
		provider,
		fetcher: provider.fetch,
	};
}

function operator(h: Harness, lane: Lane, generation: number, armed: boolean, paused: boolean) {
	expect(
		h.store.writeOperatorReceipt("ws-1", lane.name, { generation, armed, paused }, NOW),
	).toEqual({ written: true });
}

function ingestAuthenticatedTrackEvidence(h: Harness, evidence: TrackEvidence) {
	if ((evidence as { authenticated: unknown }).authenticated !== true) {
		throw new Error("unauthenticated assignment refused");
	}
	return h.store.writeAuthoritySnapshot(
		{
			workspaceId: evidence.workspaceId,
			lane: evidence.lane,
			bindingId: evidence.bindingId,
			taskKey: evidence.taskKey,
		},
		{
			taskRevision: evidence.taskRevision,
			approvalPositive: evidence.trackApprovalPositive,
			approvalExpiresAt: evidence.approvalExpiresAt,
			taskState: evidence.trackTaskState,
			ownerLane: evidence.ownerLane,
			ownerBindingId: evidence.ownerBindingId,
			holds: [],
			evidenceAt: evidence.evidenceAt,
		},
		NOW,
		FRESHNESS,
	);
}

interface DispatchInput {
	track: TrackEvidence;
	provider?: ProviderEvidence;
	holds?: readonly string[];
	handoffKey: string;
	eventId: string;
	sendToken?: string;
}

async function dispatchLane(h: Harness, lane: Lane, input: DispatchInput) {
	const trackWrite = ingestAuthenticatedTrackEvidence(h, input.track);
	const binding = watchdogBinding(lane);
	const poll = await observeDevinWorker(
		binding,
		lane.scan,
		(current) => readDevinSessionDetails(current, readToken, orgId),
		(after) => readDevinSessionMessagesPage(binding, readToken, orgId, after),
	);
	if (poll.scan) lane.scan = poll.scan;
	const observation = poll.observation;
	if (observation.state !== "waiting") return { posted: false as const, observation, trackWrite };

	const scope = {
		lane: lane.name,
		sessionId: lane.sessionId,
		taskKey: input.track.taskKey,
		taskRevision: input.track.taskRevision,
		episodeId: observation.episodeKey,
	};
	const observed: DispatchObservation = {
		lane: lane.name,
		sessionId: lane.sessionId,
		taskKey: input.track.taskKey,
		taskRevision: input.track.taskRevision,
		episodeId: observation.episodeKey,
		episodeState: "waiting-ready",
		billing: input.provider?.billing ?? "unknown",
		freeEligibilityConfirmed: input.provider?.freeEligibilityConfirmed ?? false,
		holds: input.holds ?? [],
		providerEvidenceAt: input.provider?.providerEvidenceAt ?? NOW - 100,
		trackEvidenceAt: input.track.evidenceAt,
		tokenPresent: input.provider?.tokenPresent ?? false,
		trackApprovalPositive: input.track.trackApprovalPositive,
		trackTaskState: input.track.trackTaskState,
	};
	const eligibility = evaluateDispatch({ scope, observed, now: NOW, freshnessMs: FRESHNESS });
	if (eligibility.decision !== "eligible") {
		return { posted: false as const, observation, trackWrite, eligibility };
	}

	const claimBinding: ClaimBinding = {
		workspaceId: "ws-1",
		lane: lane.name,
		bindingId: lane.bindingId,
		episodeId: observation.episodeKey,
		taskKey: input.track.taskKey,
		taskRevision: input.track.taskRevision,
		dispatchId: bindDispatchId(input.track.taskKey, observation.episodeKey),
		dispatcherSender,
		sessionHandle: lane.sessionHandle,
	};
	const claim = h.store.claim(claimBinding, input.track.taskRevision, NOW, [
		{ lane: lane.name, bindingId: lane.bindingId },
	]);
	if (claim.outcome !== "claimed") {
		return { posted: false as const, observation, trackWrite, eligibility, claim };
	}

	const receipt = devinDispatchReceiptLine(claimBinding.dispatchId);
	if (!receipt) throw new Error("fixture receipt invalid");
	const adapterOutcome = await sendPreparedDevinMessage(
		{
			orgId,
			bindingId: lane.bindingId,
			dispatchId: claimBinding.dispatchId,
			message: `Continue ${input.track.taskKey}.\n\n${receipt}`,
		},
		senderConfig,
		input.provider?.tokenPresent === false ? undefined : (input.sendToken ?? sendToken),
		h.fetcher,
	);
	if (adapterOutcome.kind === "sent") h.store.settle(claimBinding, "delivered", NOW + 1);
	if (adapterOutcome.kind === "rejected") h.store.settle(claimBinding, "refused", NOW + 1);
	if (adapterOutcome.kind === "ambiguous") h.store.markAmbiguous(claimBinding, NOW + 1);
	return {
		posted: true as const,
		observation,
		trackWrite,
		eligibility,
		claim,
		binding: claimBinding,
		adapterOutcome,
	};
}

function readyInput(owner: Lane, taskKey: string, revision: number, suffix: string): DispatchInput {
	return {
		track: approvedTrack(owner, taskKey, revision),
		provider: freeProviderEvidence(),
		handoffKey: `${taskKey.toLowerCase()}-${suffix}`,
		eventId: `evt-${suffix}`,
	};
}

function lookupFor(lane: Lane, binding: ClaimBinding) {
	return {
		workspaceId: "ws-1",
		lane: lane.name,
		bindingId: lane.bindingId,
		episodeId: binding.episodeId,
		taskKey: binding.taskKey,
	};
}

describe("AGT-275 synthetic observer-policy-claim-transport integration", () => {
	it("two authorized API-shaped lanes each produce one allowlisted POST and a durable settled receipt", async () => {
		const a = lane("lane-a", "worker-one", "a");
		const b = lane("lane-b", "worker-two", "b");
		const h = harness(a, b);
		const inputA = readyInput(a, "CARD-210", 7, "lane-a");
		const inputB = readyInput(b, "CARD-999", 3, "lane-b");
		h.provider.setScript(a, waitingScript(inputA.handoffKey, inputA.eventId));
		h.provider.setScript(b, waitingScript(inputB.handoffKey, inputB.eventId));
		operator(h, a, 1, true, false);
		operator(h, b, 1, true, false);

		const first = await dispatchLane(h, a, inputA);
		const second = await dispatchLane(h, b, inputB);

		expect(first.posted).toBe(true);
		expect(second.posted).toBe(true);
		if (!first.posted || !second.posted) throw new Error("setup");
		expect(first.adapterOutcome.kind).toBe("sent");
		expect(second.adapterOutcome.kind).toBe("sent");
		expect(h.provider.posts).toHaveLength(2);
		expect(h.provider.posts[0]?.url).toContain(`sessions/${a.sessionId}/messages`);
		expect(h.provider.posts[1]?.url).toContain(`sessions/${b.sessionId}/messages`);
		expect(h.store.read(first.binding)?.state).toBe("delivered");
		expect(h.store.read(second.binding)?.state).toBe("delivered");
		expect(h.store.read(first.binding)?.binding.sessionHandle).toBe(a.sessionHandle);
		expect(JSON.stringify(h.store.read(first.binding))).not.toContain(a.sessionId);
		expect(JSON.stringify(h.provider.accepted)).not.toContain(a.sessionId);
		expect(JSON.stringify(h.provider.posts[0]?.body)).toContain(
			`GW-DISPATCH-RECEIPT ${first.binding.dispatchId}`,
		);
		expect(h.provider.calls.some((call) => call.url.includes("after=cursor-evt-lane-a"))).toBe(
			true,
		);
		expect(h.provider.calls.some((call) => call.url.includes("after=cursor-evt-lane-b"))).toBe(
			true,
		);
		expect(
			h.provider.calls
				.filter((call) => call.method === "GET")
				.every((call) => call.authorization === `Bearer ${readToken}`),
		).toBe(true);
		expect(h.provider.posts.every((call) => call.authorization === `Bearer ${sendToken}`)).toBe(
			true,
		);
	});

	it("missing, unknown or unconfirmed Free evidence and operator pause produce no POST", async () => {
		const a = lane("lane-a", "worker-one", "a");
		const h = harness(a);
		const input = readyInput(a, "CARD-210", 7, "billing");
		h.provider.setScript(a, waitingScript(input.handoffKey, input.eventId));
		operator(h, a, 1, true, false);

		for (const candidate of [
			{ ...input, provider: undefined },
			{ ...input, provider: { ...freeProviderEvidence(), billing: "unknown" as const } },
			{
				...input,
				provider: { ...freeProviderEvidence(), freeEligibilityConfirmed: false },
			},
		]) {
			const result = await dispatchLane(h, a, candidate);
			expect(result.posted).toBe(false);
		}
		expect(h.provider.posts).toHaveLength(0);

		const held = await dispatchLane(h, a, { ...input, holds: ["release-gate"] });
		expect(held.posted).toBe(false);
		expect(h.provider.posts).toHaveLength(0);

		operator(h, a, 2, true, true);
		const stopped = await dispatchLane(h, a, input);
		expect(stopped.posted).toBe(false);
		expect(h.provider.posts).toHaveLength(0);
	});

	it("refuses unauthenticated Track evidence before authority or transport", async () => {
		const a = lane("lane-a", "worker-one", "a");
		const h = harness(a);
		const input = readyInput(a, "CARD-210", 7, "forged");
		h.provider.setScript(a, waitingScript(input.handoffKey, input.eventId));
		operator(h, a, 1, true, false);
		const forged = {
			...input,
			track: { ...input.track, authenticated: false },
		} as unknown as DispatchInput;
		await expect(dispatchLane(h, a, forged)).rejects.toThrow("unauthenticated assignment refused");
		expect(h.provider.posts).toHaveLength(0);
	});

	it("feeds reassignment through authenticated Track evidence while the new owner is working", async () => {
		const a = lane("lane-a", "worker-one", "a");
		const b = lane("lane-b", "worker-two", "b");
		const h = harness(a, b);
		h.provider.setScript(a, workingScript());
		h.provider.setScript(b, workingScript());
		operator(h, a, 1, true, false);
		operator(h, b, 1, true, false);

		const initial = readyInput(a, "CARD-210", 7, "initial-owner");
		const beforeMove = await dispatchLane(h, a, initial);
		expect(beforeMove.posted).toBe(false);
		const reassigned = readyInput(b, "CARD-210", 8, "reassigned");
		reassigned.track = approvedTrack(b, "CARD-210", 8, {
			lane: "lane-b",
			bindingId: "worker-two",
		});
		const move = await dispatchLane(h, b, reassigned);
		expect(move.posted).toBe(false);
		expect(h.provider.posts).toHaveLength(0);

		const staleInput = readyInput(a, "CARD-210", 7, "stale-after-reassignment");
		h.provider.setScript(a, waitingScript(staleInput.handoffKey, staleInput.eventId));
		staleInput.track = { ...staleInput.track, evidenceAt: NOW };
		const stale = await dispatchLane(h, a, staleInput);
		expect(stale.posted).toBe(false);
		expect("claim" in stale && stale.claim).toMatchObject({
			outcome: "rejected",
			reason: "assignment-superseded",
		});
		expect(h.provider.posts).toHaveLength(0);
	});

	it("duplicate and overlapping ticks never produce a duplicate POST", async () => {
		const a = lane("lane-a", "worker-one", "a");
		const h = harness(a);
		const input = readyInput(a, "CARD-210", 7, "overlap");
		h.provider.setScript(a, waitingScript(input.handoffKey, input.eventId));
		operator(h, a, 1, true, false);

		const [one, two] = await Promise.all([dispatchLane(h, a, input), dispatchLane(h, a, input)]);
		expect([one.posted, two.posted].filter(Boolean)).toHaveLength(1);
		expect(h.provider.posts).toHaveLength(1);
		const again = await dispatchLane(h, a, input);
		expect(again.posted).toBe(false);
		expect(h.provider.posts).toHaveLength(1);
		expect(h.provider.calls.some((call) => call.url.includes("after=cursor-evt-overlap"))).toBe(
			true,
		);
	});

	async function lostAttempt(mode: PostMode, credential = sendToken) {
		const a = lane("lane-a", "worker-one", "a");
		const h = harness(a);
		const input = { ...readyInput(a, "CARD-210", 7, "lost-ack"), sendToken: credential };
		h.provider.setScript(a, waitingScript(input.handoffKey, input.eventId));
		h.provider.postMode = mode;
		operator(h, a, 1, true, false);
		const first = await dispatchLane(h, a, input);
		if (!first.posted) throw new Error("setup");
		expect(first.adapterOutcome.kind).toBe("ambiguous");
		expect(h.store.read(first.binding)?.state).toBe("ambiguous");
		return { h, a, first };
	}

	it("lost acknowledgment reconciles only independently recorded trusted provider evidence", async () => {
		const { h, a, first } = await lostAttempt("drop-after-accept");
		expect(h.provider.accepted).toHaveLength(1);
		expect(h.provider.posts).toHaveLength(1);
		expect(h.store.releaseForAutomaticResend(first.binding).released).toBe(false);

		const retry = await dispatchLane(h, a, {
			...readyInput(a, "CARD-210", 7, "lost-ack-retry"),
			eventId: "evt-lost-ack",
			handoffKey: "card210-lost-ack",
		});
		expect(retry.posted).toBe(false);
		expect(h.provider.posts).toHaveLength(1);

		const untrusted = {
			fromTrustedProviderRead: false,
			entries: h.provider.history().entries,
		} as unknown as ReturnType<FakeDevinProvider["history"]>;
		expect(
			h.store.reconcileAndSettle(lookupFor(a, first.binding), null, AFTER_PROVIDER_ACCEPTANCE),
		).toMatchObject({
			transition: "rejected",
			reason: "evidence-unavailable-hold",
		});
		expect(
			h.store.reconcileAndSettle(lookupFor(a, first.binding), untrusted, AFTER_PROVIDER_ACCEPTANCE),
		).toMatchObject({ transition: "rejected", reason: "evidence-unavailable-hold" });
		expect(h.store.read(first.binding)?.state).toBe("ambiguous");

		const independent = h.provider.history();
		expect(independent.entries[0]).toMatchObject({
			dispatchId: first.binding.dispatchId,
			sender: dispatcherSender,
			sessionId: a.sessionHandle,
		});
		expect(JSON.stringify(independent)).not.toContain(a.sessionId);
		expect(
			h.store.reconcileAndSettle(
				lookupFor(a, first.binding),
				independent,
				AFTER_PROVIDER_ACCEPTANCE,
			).transition,
		).toBe("applied");
		expect(h.store.read(first.binding)?.state).toBe("delivered");
		expect(h.provider.posts).toHaveLength(1);
	});

	it("absent and wrong-sender provider history keep the attempt ambiguous", async () => {
		const absent = await lostAttempt("fail-before-accept");
		expect(absent.h.provider.accepted).toHaveLength(0);
		expect(
			absent.h.store.reconcileAndSettle(
				lookupFor(absent.a, absent.first.binding),
				absent.h.provider.history(),
				AFTER_PROVIDER_ACCEPTANCE,
			),
		).toMatchObject({ transition: "rejected", reason: "not-found-hold" });
		expect(absent.h.store.read(absent.first.binding)?.state).toBe("ambiguous");

		const wrong = await lostAttempt("drop-after-accept", wrongSendToken);
		expect(wrong.h.provider.accepted[0]?.sender).toBe(otherSender);
		expect(
			wrong.h.store.reconcileAndSettle(
				lookupFor(wrong.a, wrong.first.binding),
				wrong.h.provider.history(),
				AFTER_PROVIDER_ACCEPTANCE,
			),
		).toMatchObject({ transition: "rejected", reason: "not-found-hold" });
		expect(wrong.h.store.read(wrong.first.binding)?.state).toBe("ambiguous");
		expect(absent.h.provider.posts).toHaveLength(1);
		expect(wrong.h.provider.posts).toHaveLength(1);
	});
});
