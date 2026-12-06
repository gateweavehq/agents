import { DispatchClaimStore } from "@gateweave/agents-registry";
import { describe, expect, it } from "vitest";
import {
	bindDispatchId,
	type DispatchObservation,
	type DispatchScope,
	evaluateDispatch,
	reconcileAcknowledgment,
	type TrustedProviderHistory,
} from "../src/devin-dispatch-policy";

/**
 * AGT-275 end-to-end synthetic harness: the merged observer/readback contract
 * (pinned lane aliases + authenticated Track assignment readback), the merged
 * #499 policy + durable claim store, and a sender-adapter seam driven against a
 * fake provider fetch. No network, no credentials, no scheduler wiring.
 *
 * Sender-adapter seam: the reviewed #501 adapter is not merged yet, so this
 * harness implements the narrow contract it reviews — POST exactly one message
 * per claimed attempt, treat a dropped response as an unknown acknowledgment,
 * and read delivery history only through the provider read path. When #501
 * lands, the adapter satisfies this seam and the doubles here are deleted.
 *
 * Nothing in these tests pre-seeds settled receipts: every receipt in the
 * store is produced by running the claim/POST/reconcile code path.
 */

const NOW = 1_800_000_000_000;
const FRESHNESS = 5_000;
const MAX_AGE = 60_000;
const WS = "ws-1";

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

// ---------------------------------------------------------------------------
// Pinned lane aliases — the observer contract pins an alias to exactly one
// lane/binding/session. Ticks address lanes by alias only.
// ---------------------------------------------------------------------------

interface PinnedLane {
	lane: string;
	bindingId: string;
	sessionId: string;
	sender: string;
	sessionHandle: string;
}

const PINNED_LANES: Readonly<Record<string, PinnedLane>> = {
	"travel-content": {
		lane: "lane-travel",
		bindingId: "bind_travel",
		sessionId: "session-travel",
		sender: "dispatcher-lane-travel",
		sessionHandle: "handle-session-travel",
	},
	"product-verify": {
		lane: "lane-product",
		bindingId: "bind_product",
		sessionId: "session-product",
		sender: "dispatcher-lane-product",
		sessionHandle: "handle-session-product",
	},
};

function resolveAlias(alias: string): PinnedLane {
	const pinned = PINNED_LANES[alias];
	if (!pinned) throw new Error(`unpinned lane alias: ${alias}`);
	return pinned;
}

// ---------------------------------------------------------------------------
// Fake provider fetch: records every POST (the provider-side effect) and
// serves trusted delivery history. Can drop a response AFTER recording it —
// the lost-ack shape.
// ---------------------------------------------------------------------------

interface ProviderPost {
	dispatchId: string;
	taskKey: string;
	episodeId: string;
	sender: string;
	sessionId: string;
	at: number;
}

function makeFakeProvider() {
	const posts: ProviderPost[] = [];
	const history: ProviderPost[] = [];
	let dropNext = false;
	return {
		posts,
		history,
		dropNextResponse() {
			dropNext = true;
		},
		async fetch(
			url: string,
			init?: { method?: string; body?: string },
		): Promise<{
			ok: boolean;
			status: number;
			json: () => Promise<unknown>;
		}> {
			if (init?.method === "POST" && url === "https://provider.invalid/v1/messages") {
				const body = JSON.parse(init.body ?? "{}") as ProviderPost;
				// The provider-side effect happens first — like a real network write.
				posts.push(body);
				history.push(body);
				if (dropNext) {
					dropNext = false;
					throw new Error("connection reset after write");
				}
				return {
					ok: true,
					status: 200,
					json: async () => ({ accepted: true, dispatchId: body.dispatchId }),
				};
			}
			if (url === "https://provider.invalid/v1/history") {
				return {
					ok: true,
					status: 200,
					json: async () => ({
						entries: history.map((p) => ({
							dispatchId: p.dispatchId,
							deliveredAt: p.at,
							sender: p.sender,
							sessionId: p.sessionId,
						})),
					}),
				};
			}
			throw new Error(`unexpected fake-provider request: ${init?.method ?? "GET"} ${url}`);
		},
	};
}

type FakeProvider = ReturnType<typeof makeFakeProvider>;

// ---------------------------------------------------------------------------
// Sender-adapter seam (the disposable double for the reviewed #501 adapter).
// ---------------------------------------------------------------------------

type AdapterSendResult =
	| { kind: "acknowledged"; dispatchId: string }
	| { kind: "unknown"; dispatchId: string };

async function adapterSend(
	provider: FakeProvider,
	message: ProviderPost,
): Promise<AdapterSendResult> {
	try {
		const res = await provider.fetch("https://provider.invalid/v1/messages", {
			method: "POST",
			body: JSON.stringify(message),
		});
		if (!res.ok) return { kind: "unknown", dispatchId: message.dispatchId };
		return { kind: "acknowledged", dispatchId: message.dispatchId };
	} catch {
		return { kind: "unknown", dispatchId: message.dispatchId };
	}
}

async function adapterReadHistory(provider: FakeProvider): Promise<TrustedProviderHistory> {
	const res = await provider.fetch("https://provider.invalid/v1/history");
	const body = (await res.json()) as {
		entries: { dispatchId: string; deliveredAt: number; sender: string; sessionId: string }[];
	};
	return { fromTrustedProviderRead: true, entries: body.entries };
}

// ---------------------------------------------------------------------------
// Authenticated Track assignment readback. Assignments enter the harness ONLY
// through ingestAssignment; an entry missing the authenticated marker is
// rejected before it can influence anything.
// ---------------------------------------------------------------------------

interface AuthenticatedAssignment {
	authenticated: true;
	taskKey: string;
	taskRevision: number;
	ownerAlias: string;
	approvalPositive: boolean;
	approvalExpiresAt: number;
	evidenceAt: number;
}

function readbackAssignment(
	overrides: Partial<AuthenticatedAssignment> = {},
): AuthenticatedAssignment {
	return {
		authenticated: true,
		taskKey: "CARD-210",
		taskRevision: 7,
		ownerAlias: "travel-content",
		approvalPositive: true,
		approvalExpiresAt: NOW + 60_000,
		evidenceAt: NOW - 500,
		...overrides,
	};
}

interface Harness {
	store: DispatchClaimStore;
	provider: FakeProvider;
}

function harness(): Harness {
	return { store: new DispatchClaimStore(fakeStorage(), MAX_AGE), provider: makeFakeProvider() };
}

function ingestAssignment(h: Harness, entry: AuthenticatedAssignment) {
	if (entry.authenticated !== true) throw new Error("unauthenticated assignment refused");
	const owner = resolveAlias(entry.ownerAlias);
	return h.store.writeAuthoritySnapshot(
		{
			workspaceId: WS,
			lane: owner.lane,
			bindingId: owner.bindingId,
			taskKey: entry.taskKey,
		},
		{
			taskRevision: entry.taskRevision,
			approvalPositive: entry.approvalPositive,
			approvalExpiresAt: entry.approvalExpiresAt,
			ownerLane: owner.lane,
			ownerBindingId: owner.bindingId,
			evidenceAt: entry.evidenceAt,
		},
		NOW,
		FRESHNESS,
	);
}

/** The only source of operator arm/pause: explicit fixture commands, outside ticks. */
function operator(h: Harness, alias: string, generation: number, armed: boolean, paused: boolean) {
	const pinned = resolveAlias(alias);
	const result = h.store.writeOperatorReceipt(WS, pinned.lane, { generation, armed, paused }, NOW);
	expect(result).toEqual({ written: true });
}

interface EpisodeObservation {
	taskKey: string;
	taskRevision: number;
	episodeId: string;
	episodeState: DispatchObservation["episodeState"];
	trackTaskState: string;
	billing: "free" | "paid" | "unknown";
	freeEligibilityConfirmed: boolean;
	holds: readonly string[];
	tokenPresent: boolean;
	trackEvidenceAt: number;
	providerEvidenceAt: number;
	trackApprovalPositive: boolean;
	approvalExpiresAt: number;
}

function episode(overrides: Partial<EpisodeObservation> = {}): EpisodeObservation {
	return {
		taskKey: "CARD-210",
		taskRevision: 7,
		episodeId: "ep-1",
		episodeState: "waiting-ready",
		trackTaskState: "todo",
		billing: "free",
		freeEligibilityConfirmed: true,
		holds: [],
		tokenPresent: true,
		trackEvidenceAt: NOW - 500,
		providerEvidenceAt: NOW - 500,
		trackApprovalPositive: true,
		approvalExpiresAt: NOW + 60_000,
		...overrides,
	};
}

/**
 * One dispatcher tick for one pinned lane alias: evaluate the pure policy over
 * the episode observation, and only when eligible claim durably and POST once
 * through the sender-adapter seam. Assignment evidence must already have been
 * ingested through the authenticated readback — ticks never write authority.
 */
async function tick(h: Harness, alias: string, obs: EpisodeObservation) {
	const pinned = resolveAlias(alias);
	const scope: DispatchScope = {
		lane: pinned.lane,
		sessionId: pinned.sessionId,
		taskKey: obs.taskKey,
		taskRevision: obs.taskRevision,
		episodeId: obs.episodeId,
	};
	const eligibility = evaluateDispatch({
		scope,
		observed: {
			lane: pinned.lane,
			sessionId: pinned.sessionId,
			taskKey: obs.taskKey,
			taskRevision: obs.taskRevision,
			episodeId: obs.episodeId,
			episodeState: obs.episodeState,
			billing: obs.billing,
			freeEligibilityConfirmed: obs.freeEligibilityConfirmed,
			holds: obs.holds,
			providerEvidenceAt: obs.providerEvidenceAt,
			trackEvidenceAt: obs.trackEvidenceAt,
			tokenPresent: obs.tokenPresent,
			trackApprovalPositive: obs.trackApprovalPositive,
			trackTaskState: obs.trackTaskState,
		},
		now: NOW,
		freshnessMs: FRESHNESS,
	});
	if (eligibility.decision !== "eligible") return { posted: false as const, eligibility };

	const binding = {
		workspaceId: WS,
		lane: pinned.lane,
		bindingId: pinned.bindingId,
		episodeId: obs.episodeId,
		taskKey: obs.taskKey,
		dispatchId: bindDispatchId(obs.taskKey, obs.episodeId),
		dispatcherSender: pinned.sender,
		sessionHandle: pinned.sessionHandle,
	};
	const outcome = h.store.claim(binding, obs.taskRevision, NOW);
	if (outcome.outcome !== "claimed") return { posted: false as const, eligibility, outcome };

	// The provider-visible session identity is the opaque handle the dispatcher
	// pinned at claim time — never the raw provider session id — because trusted
	// history is matched against the pinned handle at reconciliation.
	const sent = await adapterSend(h.provider, {
		dispatchId: binding.dispatchId,
		taskKey: obs.taskKey,
		episodeId: obs.episodeId,
		sender: pinned.sender,
		sessionId: pinned.sessionHandle,
		at: NOW,
	});
	if (sent.kind === "acknowledged") {
		h.store.settle(binding, "delivered", NOW);
	} else {
		h.store.markAmbiguous(binding, NOW + 1);
	}
	return { posted: true as const, eligibility, outcome, binding, ack: sent.kind };
}

describe("dispatch end-to-end harness: observer contract + #499 claim + sender seam", () => {
	it("each lane advances its own assignment: exactly one POST and receipt per lane", async () => {
		const h = harness();
		operator(h, "travel-content", 1, true, false);
		operator(h, "product-verify", 1, true, false);
		ingestAssignment(h, readbackAssignment());
		ingestAssignment(
			h,
			readbackAssignment({ taskKey: "CARD-999", taskRevision: 3, ownerAlias: "product-verify" }),
		);

		const a = await tick(h, "travel-content", episode({ episodeId: "ep-travel" }));
		const b = await tick(
			h,
			"product-verify",
			episode({ taskKey: "CARD-999", taskRevision: 3, episodeId: "ep-product" }),
		);
		expect(a.posted).toBe(true);
		expect(b.posted).toBe(true);
		expect(h.provider.posts).toHaveLength(2);
		expect(h.provider.posts.map((p) => [p.sender, p.taskKey].join(":")).sort()).toEqual([
			"dispatcher-lane-product:CARD-999",
			"dispatcher-lane-travel:CARD-210",
		]);
		if (a.posted && "binding" in a) {
			expect(h.store.read(a.binding)?.state).toBe("delivered");
		}
		if (b.posted && "binding" in b) {
			expect(h.store.read(b.binding)?.state).toBe("delivered");
		}
	});

	it("duplicate and overlap ticks produce no duplicate POST", async () => {
		const h = harness();
		operator(h, "travel-content", 1, true, false);
		operator(h, "product-verify", 1, true, false);
		ingestAssignment(h, readbackAssignment());

		const first = await tick(h, "travel-content", episode({ episodeId: "ep-travel" }));
		expect(first.posted).toBe(true);
		expect(h.provider.posts).toHaveLength(1);

		// Same lane, same episode retried (a duplicate tick).
		const dupe = await tick(h, "travel-content", episode({ episodeId: "ep-travel" }));
		expect(dupe.posted).toBe(false);
		// The other lane was never assigned CARD-210 in the authenticated
		// readback, so it holds no authority for it at all.
		const noAuthority = await tick(h, "product-verify", episode({ episodeId: "ep-product" }));
		expect(noAuthority.posted).toBe(false);
		if (!noAuthority.posted && "outcome" in noAuthority && noAuthority.outcome) {
			expect(noAuthority.outcome).toMatchObject({
				outcome: "rejected",
				reason: "authority-snapshot-absent",
			});
		}
		expect(h.provider.posts).toHaveLength(1);

		// Overlap fence proper: a transitional readback double-assigns the same
		// task+revision to both lanes — the second claim hits the consumed
		// workspace assignment even with valid authority of its own.
		const h2 = harness();
		operator(h2, "travel-content", 1, true, false);
		operator(h2, "product-verify", 1, true, false);
		ingestAssignment(h2, readbackAssignment({ ownerAlias: "product-verify" }));
		ingestAssignment(h2, readbackAssignment());
		const winner = await tick(h2, "travel-content", episode({ episodeId: "ep-travel" }));
		expect(winner.posted).toBe(true);
		// The conflicting readback keeps arriving for the other lane with a newer
		// evidence clock, so its ownership check passes — and the consumed
		// workspace assignment is the fence that still stops the duplicate.
		ingestAssignment(
			h2,
			readbackAssignment({ ownerAlias: "product-verify", evidenceAt: NOW - 400 }),
		);
		const overlap = await tick(h2, "product-verify", episode({ episodeId: "ep-product" }));
		expect(overlap.posted).toBe(false);
		if (!overlap.posted && "outcome" in overlap && overlap.outcome) {
			expect(overlap.outcome).toMatchObject({
				outcome: "rejected",
				reason: "assignment-already-consumed",
			});
		}
		expect(h2.provider.posts).toHaveLength(1);
	});

	it("stale or revoked assignment posts nothing", async () => {
		const h = harness();
		operator(h, "travel-content", 1, true, false);
		operator(h, "product-verify", 1, true, false);
		ingestAssignment(h, readbackAssignment());

		// Ownership moves to the other lane at rev8 — ingested as authenticated
		// readback even though that lane never ticks.
		ingestAssignment(
			h,
			readbackAssignment({ taskRevision: 8, ownerAlias: "product-verify", evidenceAt: NOW - 400 }),
		);
		const staleOwner = await tick(h, "travel-content", episode({ episodeId: "ep-travel" }));
		expect(staleOwner.posted).toBe(false);
		if (!staleOwner.posted && "outcome" in staleOwner && staleOwner.outcome) {
			expect(staleOwner.outcome).toMatchObject({
				outcome: "rejected",
				reason: "assignment-superseded",
			});
		}

		// A same-lane regressive revision write is refused outright — revocation
		// cannot be rolled back even with a newer read clock.
		const regression = ingestAssignment(
			h,
			readbackAssignment({ taskRevision: 6, ownerAlias: "product-verify", evidenceAt: NOW - 300 }),
		);
		expect(regression).toMatchObject({ written: false });

		// A stale rev7 write into the OLD owner's scoped authority is harmless:
		// the workspace latest revision still fences the claim.
		ingestAssignment(
			h,
			readbackAssignment({ taskRevision: 7, ownerAlias: "travel-content", evidenceAt: NOW - 200 }),
		);
		const stillFenced = await tick(h, "travel-content", episode({ episodeId: "ep-travel-3" }));
		expect(stillFenced.posted).toBe(false);
		if (!stillFenced.posted && "outcome" in stillFenced && stillFenced.outcome) {
			expect(stillFenced.outcome).toMatchObject({
				outcome: "rejected",
				reason: "assignment-superseded",
			});
		}

		expect(h.provider.posts).toHaveLength(0);
	});

	it("operator pause posts nothing even when the episode is fully eligible", async () => {
		const h = harness();
		operator(h, "travel-content", 1, true, true);
		ingestAssignment(h, readbackAssignment());
		const paused = await tick(h, "travel-content", episode({ episodeId: "ep-travel" }));
		expect(paused.posted).toBe(false);
		if (!paused.posted && "outcome" in paused && paused.outcome) {
			expect(paused.outcome).toMatchObject({ outcome: "rejected", reason: "paused" });
		}
		expect(h.provider.posts).toHaveLength(0);
	});

	it("unknown Free eligibility posts nothing", async () => {
		const h = harness();
		operator(h, "travel-content", 1, true, false);
		ingestAssignment(h, readbackAssignment());
		const unconfirmed = await tick(
			h,
			"travel-content",
			episode({ episodeId: "ep-travel", freeEligibilityConfirmed: false }),
		);
		expect(unconfirmed.posted).toBe(false);
		expect(unconfirmed.eligibility).toMatchObject({ decision: "blocked" });
		const unknownBilling = await tick(
			h,
			"travel-content",
			episode({ episodeId: "ep-travel-2", billing: "unknown" }),
		);
		expect(unknownBilling.posted).toBe(false);
		expect(h.provider.posts).toHaveLength(0);
	});

	it("lost ACK reconciles to delivered through trusted history without any resend", async () => {
		const h = harness();
		operator(h, "travel-content", 1, true, false);
		ingestAssignment(h, readbackAssignment());

		// The provider records the write but the response never arrives.
		h.provider.dropNextResponse();
		const first = await tick(h, "travel-content", episode({ episodeId: "ep-travel" }));
		expect(first.posted).toBe(true);
		if (!first.posted || !("binding" in first)) throw new Error("setup");
		expect(first.ack).toBe("unknown");
		expect(h.provider.posts).toHaveLength(1);
		expect(h.store.read(first.binding)?.state).toBe("ambiguous");

		// No automatic resend is possible.
		expect(h.store.releaseForAutomaticResend(first.binding).released).toBe(false);

		// Reconcile through the trusted provider read: the runtime mints the proof,
		// the store re-derives every expectation from the pinned attempt.
		const history = await adapterReadHistory(h.provider);
		const reconciliation = reconcileAcknowledgment({
			ack: { kind: "unknown", dispatchId: first.binding.dispatchId },
			history,
			expectedSender: resolveAlias("travel-content").sender,
			expectedSessionId: resolveAlias("travel-content").sessionHandle,
			expectedScope: {
				workspaceId: WS,
				lane: first.binding.lane,
				bindingId: first.binding.bindingId,
				episodeId: first.binding.episodeId,
			},
			attemptedAt: NOW,
		});
		expect(reconciliation.resolution).toBe("delivered");
		expect(
			h.store.reconcileAndSettle(
				{
					workspaceId: WS,
					lane: first.binding.lane,
					bindingId: first.binding.bindingId,
					episodeId: first.binding.episodeId,
					taskKey: first.binding.taskKey,
				},
				history,
				NOW + 2,
			).transition,
		).toBe("applied");
		expect(h.store.read(first.binding)?.state).toBe("delivered");

		// A retry tick after reconciliation hits the consumed episode — still one POST.
		const retry = await tick(h, "travel-content", episode({ episodeId: "ep-travel" }));
		expect(retry.posted).toBe(false);
		expect(h.provider.posts).toHaveLength(1);
	});

	it("unauthenticated assignment data never enters the store", async () => {
		const h = harness();
		operator(h, "travel-content", 1, true, false);
		const forged = {
			...readbackAssignment(),
			authenticated: false,
		} as unknown as AuthenticatedAssignment;
		expect(() => ingestAssignment(h, forged)).toThrow("unauthenticated");
		const r = await tick(h, "travel-content", episode({ episodeId: "ep-travel" }));
		expect(r.posted).toBe(false);
		expect(h.provider.posts).toHaveLength(0);
	});
});
