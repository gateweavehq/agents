import { z } from "zod";
import { bindDispatchId, evaluateDispatch } from "./devin-dispatch-policy";
import {
	type DevinMessageSendOutcome,
	devinDispatchReceiptLine,
	devinDispatchTaskLine,
	readDevinDispatchTask,
	readDevinMessageSenderConfig,
	sendPreparedDevinMessage,
} from "./devin-message-sender";
import type { DevinWatchdogBinding, DevinWatchdogObservation } from "./devin-watchdog";
import type {
	ClaimBinding,
	ClaimOutcome,
	DispatchClaim,
	DispatchClaimStore,
} from "./dispatch-claim";
import { releaseStagingConfigured } from "./release-links";

const opaque = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const laneName = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const bindingId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const sessionHandle = opaque
	.max(128)
	.refine((value) => !value.startsWith("devin-"), "raw provider session ids are not handles");
const dispatcherLane = z.strictObject({
	bindingId,
	lane: laneName,
	sessionHandle,
	dispatcherSender: opaque.max(128),
});
const dispatcherConfig = z.strictObject({
	enabled: z.literal(true),
	workspaceId: opaque.max(128),
	lanes: z.array(dispatcherLane).length(2),
});
const standbyEvidence = z.strictObject({
	primaryTaskKey: opaque.max(128),
	primaryEpisodeId: z.string().min(1).max(256),
	blockedBy: z.enum(["worker-authored", "provider", "policy", "unknown"]),
	scanComplete: z.boolean(),
	preapprovedPositive: z.boolean(),
});
const trackEvidence = z.strictObject({
	authenticated: z.literal(true),
	workspaceId: opaque.max(128),
	lane: laneName,
	bindingId,
	ownerLane: laneName,
	ownerBindingId: bindingId,
	taskKey: opaque.max(128),
	taskRevision: z.number().int().positive(),
	trackTaskState: z.string().min(1).max(64),
	trackApprovalPositive: z.boolean(),
	evidenceAt: z.number().finite(),
	approvalExpiresAt: z.number().finite(),
	holds: z.array(opaque.max(128)).max(16),
	standby: standbyEvidence.optional(),
});
const providerEvidence = z.strictObject({
	billing: z.enum(["free", "paid", "unknown"]),
	freeEligibilityConfirmed: z.boolean(),
	providerEvidenceAt: z.number().finite(),
	tokenPresent: z.boolean(),
});

export type DevinDispatcherLane = Readonly<z.infer<typeof dispatcherLane>>;
export type DevinDispatcherConfig = Readonly<
	Omit<z.infer<typeof dispatcherConfig>, "lanes"> & { lanes: readonly DevinDispatcherLane[] }
>;
export type DevinTrackAdmissionEvidence = z.infer<typeof trackEvidence>;
export type DevinProviderEvidence = z.infer<typeof providerEvidence>;

export interface DevinDispatcherEnv {
	BETTER_AUTH_URL?: string;
	AGENTS_DEMO?: string;
	AGENTS_DEVIN_DISPATCHER?: string;
	AGENTS_DEVIN_MESSAGE_SENDER?: string;
	AGENTS_DEVIN_MESSAGE_SENDER_TOKEN?: string;
}

function distinctLanes(input: z.infer<typeof dispatcherConfig>): boolean {
	const lanes = new Set<string>();
	const bindings = new Set<string>();
	const handles = new Set<string>();
	for (const row of input.lanes) {
		if (lanes.has(row.lane) || bindings.has(row.bindingId) || handles.has(row.sessionHandle)) {
			return false;
		}
		lanes.add(row.lane);
		bindings.add(row.bindingId);
		handles.add(row.sessionHandle);
	}
	return true;
}

function immutableDispatcherConfig(input: unknown): DevinDispatcherConfig | null {
	const parsed = dispatcherConfig.safeParse(input);
	if (!parsed.success || !distinctLanes(parsed.data)) return null;
	for (const row of parsed.data.lanes) Object.freeze(row);
	Object.freeze(parsed.data.lanes);
	return Object.freeze(parsed.data) as DevinDispatcherConfig;
}

/**
 * Reads the explicit server-side opt-in. The setting names only opaque lane/session handles;
 * credentials stay in the separate sender secret and are never part of this config.
 */
export function readDevinDispatcherConfig(
	setting: string | undefined,
): DevinDispatcherConfig | null {
	if (!setting || setting.length > 2048) return null;
	try {
		return immutableDispatcherConfig(JSON.parse(setting));
	} catch {
		return null;
	}
}

/** Staging-only dispatcher activation: exact staging origin, non-demo deployment and exact workspace. */
export function devinDispatcherConfigFor(
	env: DevinDispatcherEnv,
	workspaceId: string | undefined,
): DevinDispatcherConfig | null {
	if (!workspaceId || env.AGENTS_DEMO === "1" || !releaseStagingConfigured(env)) return null;
	const config = readDevinDispatcherConfig(env.AGENTS_DEVIN_DISPATCHER);
	return config?.workspaceId === workspaceId ? config : null;
}

/**
 * Whether the payload actually sent names the exact task key/revision of the durable
 * claim it would settle. A mismatched task must never consume an approved assignment
 * as delivered: anything but an exact two-sided match fails closed.
 */
export function devinDispatchPayloadMatchesClaim(
	message: string,
	persisted: { binding: { taskKey: string; taskRevision: number } },
	track: { taskKey: string; taskRevision: number },
): boolean {
	const sent = readDevinDispatchTask(message);
	return (
		persisted.binding.taskKey === track.taskKey &&
		persisted.binding.taskRevision === track.taskRevision &&
		sent?.taskKey === persisted.binding.taskKey &&
		sent?.taskRevision === persisted.binding.taskRevision
	);
}

export type DevinDispatchRunResult =
	| { kind: "inactive"; reason: string }
	| { kind: "ingested"; observation: "waiting" | "not_waiting"; authorityWritten: boolean }
	| {
			kind: "attempted";
			claim: ClaimOutcome;
			send: DevinMessageSendOutcome;
			settled: DispatchClaim | null;
	  }
	| { kind: "blocked"; reasons: string[] };

export interface DevinTrackIngestInput {
	store: DispatchClaimStore;
	workspaceId: string;
	lane: DevinDispatcherLane;
	trackInput: unknown;
	now: number;
	freshnessMs: number;
}

export type DevinTrackIngestResult =
	| { kind: "inactive"; reason: string }
	| {
			kind: "ingested";
			track: DevinTrackAdmissionEvidence;
			authorityWritten: boolean;
			writeReason?: string;
	  };

type ValidatedTrack =
	| { kind: "inactive"; reason: string }
	| { kind: "valid"; track: DevinTrackAdmissionEvidence };

function validateTrackEvidence(
	workspaceId: string,
	lane: DevinDispatcherLane,
	trackInput: unknown,
): ValidatedTrack {
	const parsedTrack = trackEvidence.safeParse(trackInput);
	if (!parsedTrack.success) return { kind: "inactive", reason: "track-authorization-missing" };
	const track = parsedTrack.data;
	return track.workspaceId === workspaceId &&
		track.lane === lane.lane &&
		track.bindingId === lane.bindingId
		? { kind: "valid", track }
		: { kind: "inactive", reason: "track-scope-mismatch" };
}

function writeTrackAuthority(
	input: DevinTrackIngestInput,
	track: DevinTrackAdmissionEvidence,
): { written: boolean; reason?: string } {
	return input.store.writeAuthoritySnapshot(
		{
			workspaceId: input.workspaceId,
			lane: track.lane,
			bindingId: track.bindingId,
			taskKey: track.taskKey,
		},
		{
			taskRevision: track.taskRevision,
			approvalPositive: track.trackApprovalPositive,
			approvalExpiresAt: track.approvalExpiresAt,
			taskState: track.trackTaskState,
			ownerLane: track.ownerLane,
			ownerBindingId: track.ownerBindingId,
			holds: track.holds,
			...(track.standby ? { standby: track.standby } : {}),
			evidenceAt: track.evidenceAt,
		},
		input.now,
		input.freshnessMs,
	);
}

/** Validate authenticated admission evidence for this exact lane and write it before any send. */
export function ingestDevinTrackEvidence(input: DevinTrackIngestInput): DevinTrackIngestResult {
	const valid = validateTrackEvidence(input.workspaceId, input.lane, input.trackInput);
	if (valid.kind === "inactive") return valid;
	const write = writeTrackAuthority(input, valid.track);
	return {
		kind: "ingested",
		track: valid.track,
		authorityWritten: write.written,
		...(write.written ? {} : { writeReason: write.reason }),
	};
}

export interface DevinDispatchRunInput {
	store: DispatchClaimStore;
	workspaceId: string;
	orgId: string;
	expectedSessions: readonly DevinWatchdogBinding[];
	lane: DevinDispatcherLane;
	binding: DevinWatchdogBinding;
	observation: DevinWatchdogObservation;
	/** When the observation's provider poll completed (ms epoch). */
	observedAt: number;
	trackInput: unknown;
	providerInput: unknown;
	senderSetting: string | undefined;
	sendToken: string | undefined;
	/** The watchdog's own read credential: it must be distinct from the send credential. */
	observerCredential: string | undefined;
	/** Every configured lane: each one's current hold state is required before any claim. */
	requiredLanes: readonly { lane: string; bindingId: string }[];
	/**
	 * Re-polls the provider for this exact binding immediately before the claim, so a
	 * READY that transitioned to working — or re-waited on a newer episode — since the
	 * original observation can never be sent to. Returns null when the read fails.
	 */
	reverifyEpisode: () => Promise<DevinWatchdogObservation | null>;
	/**
	 * Synchronously reads whether the episode's READY evidence is still the durable
	 * scan state: same evidence and handoff key, and never the revoked marker. The
	 * observation this dispatch builds on may be in-memory from before a freeze —
	 * which retires every live episode — so the durable state is consulted again
	 * immediately before the claim and again immediately before the send. Anything
	 * short of an exact match fails closed.
	 */
	episodeStillDurable?: () => boolean;
	now: number;
	freshnessMs: number;
	mayWrite?: () => boolean;
	fetchImplementation?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

/**
 * Compose admission, eligibility, the durable claim and the one-shot transport. All external
 * reads happen before the synchronous claim; missing or unauthenticated evidence fails closed.
 */
export async function runDevinDispatch(
	input: DevinDispatchRunInput,
): Promise<DevinDispatchRunResult> {
	const ingested = ingestDevinTrackEvidence({
		store: input.store,
		workspaceId: input.workspaceId,
		lane: input.lane,
		trackInput: input.trackInput,
		now: input.now,
		freshnessMs: input.freshnessMs,
	});
	if (ingested.kind === "inactive") return ingested;
	if (!ingested.authorityWritten && ingested.writeReason !== "evidence-not-newer") {
		return { kind: "blocked", reasons: [ingested.writeReason ?? "evidence-write-refused"] };
	}
	const track = ingested.track;
	const authorityWritten = ingested.authorityWritten;

	if (input.observation.state !== "waiting") {
		return { kind: "ingested", observation: "not_waiting", authorityWritten };
	}
	if (!input.observation.episodeKey) return { kind: "blocked", reasons: ["episode-missing"] };

	const parsedProvider = providerEvidence.safeParse(input.providerInput);
	if (!parsedProvider.success) return { kind: "inactive", reason: "billing-evidence-missing" };
	const provider = parsedProvider.data;
	const eligibility = evaluateDispatch({
		scope: {
			lane: input.lane.lane,
			sessionId: input.binding.sessionId,
			taskKey: track.taskKey,
			taskRevision: track.taskRevision,
			episodeId: input.observation.episodeKey,
		},
		observed: {
			lane: track.lane,
			sessionId: input.binding.sessionId,
			taskKey: track.taskKey,
			taskRevision: track.taskRevision,
			episodeId: input.observation.episodeKey,
			episodeState: "waiting-ready",
			billing: provider.billing,
			freeEligibilityConfirmed: provider.freeEligibilityConfirmed,
			holds: track.holds ?? [],
			providerEvidenceAt: provider.providerEvidenceAt,
			trackEvidenceAt: track.evidenceAt,
			tokenPresent: provider.tokenPresent && !!input.sendToken,
			trackApprovalPositive: track.trackApprovalPositive,
			trackTaskState: track.trackTaskState,
			...(track.standby ? { standby: track.standby } : {}),
		},
		now: input.now,
		freshnessMs: input.freshnessMs,
	});
	if (eligibility.decision === "blocked") return { kind: "blocked", reasons: eligibility.reasons };

	const sender = readDevinMessageSenderConfig(input.senderSetting);
	if (!sender) return { kind: "inactive", reason: "sender-config-missing" };
	if (!input.sendToken) return { kind: "inactive", reason: "send-credential-missing" };
	if (sender.orgId !== input.orgId) return { kind: "inactive", reason: "sender-scope-mismatch" };
	const exactPins =
		sender.sessions.length === input.expectedSessions.length &&
		input.expectedSessions.every((expected) =>
			sender.sessions.some(
				(row) => row.bindingId === expected.bindingId && row.sessionId === expected.sessionId,
			),
		);
	const senderBinding = sender.sessions.find((row) => row.bindingId === input.lane.bindingId);
	if (!exactPins || !senderBinding || senderBinding.sessionId !== input.binding.sessionId) {
		return { kind: "inactive", reason: "sender-scope-mismatch" };
	}
	if (input.mayWrite && !input.mayWrite())
		return { kind: "inactive", reason: "registry-unavailable" };

	// Observer and sender credentials must be distinct keys before any claim: one
	// credential holding both read and send scope fails closed, with no claim or POST.
	// Whitespace is rejected first: a transport may normalize it away, so a padded
	// credential must never evade the equality check nor ride the wire at all.
	if (
		!input.observerCredential ||
		input.observerCredential !== input.observerCredential.trim() ||
		input.sendToken !== input.sendToken.trim()
	) {
		return { kind: "inactive", reason: "credential-malformed" };
	}
	if (input.observerCredential === input.sendToken) {
		return { kind: "inactive", reason: "credentials-not-distinct" };
	}

	// The READY observation is bound to its timestamp and episode across every await:
	// its age is rechecked against the moment of the claim, never the tick's start, so
	// fresh Track/billing evidence can never authorize a stale READY.
	const observationAgeOf = (at: number) => at - input.observedAt;
	const preAwaitAge = observationAgeOf(Date.now());
	if (!Number.isFinite(input.observedAt) || preAwaitAge < 0) {
		return { kind: "blocked", reasons: ["ready-observation-clock-invalid"] };
	}
	if (preAwaitAge > input.freshnessMs) {
		return { kind: "blocked", reasons: ["ready-observation-stale"] };
	}

	// The episode is re-verified against the provider immediately before the claim: a
	// session that went working, or re-waited on a newer episode, since the original
	// observation yields zero POST. A failed re-read is unknown, and unknown is a stop.
	const current = await input.reverifyEpisode();
	if (!current) return { kind: "blocked", reasons: ["episode-reverification-unavailable"] };
	if (current.state !== "waiting" || current.episodeKey !== input.observation.episodeKey) {
		return { kind: "blocked", reasons: ["episode-no-longer-ready"] };
	}

	// Everything time- or permission-sensitive is rechecked after the final await, at
	// the moment of the claim: the observation's age, the approval/billing/hold
	// evidence freshness and the registry's write permission may all have turned
	// while the provider re-read was in flight.
	const claimNow = Date.now();
	const postAwaitAge = observationAgeOf(claimNow);
	if (!Number.isFinite(claimNow) || postAwaitAge < 0) {
		return { kind: "blocked", reasons: ["ready-observation-clock-invalid"] };
	}
	if (postAwaitAge > input.freshnessMs) {
		return { kind: "blocked", reasons: ["ready-observation-stale"] };
	}
	const postAwaitEligibility = evaluateDispatch({
		scope: {
			lane: input.lane.lane,
			sessionId: input.binding.sessionId,
			taskKey: track.taskKey,
			taskRevision: track.taskRevision,
			episodeId: input.observation.episodeKey,
		},
		observed: {
			lane: track.lane,
			sessionId: input.binding.sessionId,
			taskKey: track.taskKey,
			taskRevision: track.taskRevision,
			episodeId: input.observation.episodeKey,
			episodeState: "waiting-ready",
			billing: provider.billing,
			freeEligibilityConfirmed: provider.freeEligibilityConfirmed,
			holds: track.holds ?? [],
			providerEvidenceAt: provider.providerEvidenceAt,
			trackEvidenceAt: track.evidenceAt,
			tokenPresent: provider.tokenPresent && !!input.sendToken,
			trackApprovalPositive: track.trackApprovalPositive,
			trackTaskState: track.trackTaskState,
			...(track.standby ? { standby: track.standby } : {}),
		},
		now: claimNow,
		freshnessMs: input.freshnessMs,
	});
	if (postAwaitEligibility.decision === "blocked") {
		return { kind: "blocked", reasons: postAwaitEligibility.reasons };
	}
	if (input.mayWrite && !input.mayWrite())
		return { kind: "inactive", reason: "registry-unavailable" };

	// The durable scan state is the episode's only ground truth: the observation and
	// the re-verification above may both be in-memory continuations of a scan the
	// freeze has since retired. Synchronously require the exact evidence and handoff
	// key to still be the durable ones — and never the revoked marker — before the
	// claim consumes anything.
	if (input.episodeStillDurable && !input.episodeStillDurable()) {
		return { kind: "blocked", reasons: ["episode-evidence-retired"] };
	}
	const dispatchId = bindDispatchId(track.taskKey, input.observation.episodeKey);
	const claimBinding: ClaimBinding = {
		workspaceId: input.workspaceId,
		lane: input.lane.lane,
		bindingId: input.lane.bindingId,
		episodeId: input.observation.episodeKey,
		taskKey: track.taskKey,
		taskRevision: track.taskRevision,
		dispatchId,
		dispatcherSender: input.lane.dispatcherSender,
		sessionHandle: input.lane.sessionHandle,
	};
	const claim = input.store.claim(claimBinding, track.taskRevision, claimNow, input.requiredLanes);
	if (claim.outcome !== "claimed") {
		return {
			kind: "blocked",
			reasons: [claim.outcome === "rejected" ? claim.reason : claim.outcome],
		};
	}

	const receipt = devinDispatchReceiptLine(dispatchId);
	const taskLineText = devinDispatchTaskLine(track.taskKey, track.taskRevision);
	if (!receipt || !taskLineText) return { kind: "inactive", reason: "dispatch-receipt-invalid" };
	const message = `${receipt}\n${taskLineText}`;
	// And once more immediately before the wire: the claim is already consumed, but a
	// retired episode must never reach the provider — an unconsumed attempt is
	// conservative, a stale POST is not.
	if (input.episodeStillDurable && !input.episodeStillDurable()) {
		return {
			kind: "attempted",
			claim,
			send: { kind: "refused", reason: "episode-evidence-retired" },
			settled: null,
		};
	}
	const send = await sendPreparedDevinMessage(
		{
			orgId: sender.orgId,
			bindingId: input.lane.bindingId,
			dispatchId,
			message,
		},
		sender,
		input.sendToken,
		input.fetchImplementation,
	);
	if (input.mayWrite && !input.mayWrite()) {
		return { kind: "attempted", claim, send, settled: null };
	}
	const settledAt = Date.now();
	// A delivered receipt is settled only when the payload actually sent names the exact
	// task key/revision of the durable claim it settles: a mismatched task can never
	// consume an approved assignment as delivered.
	const persisted = input.store.read(claim.claim.binding);
	const payloadMatchesClaim =
		persisted !== undefined &&
		devinDispatchPayloadMatchesClaim(message, persisted, {
			taskKey: track.taskKey,
			taskRevision: track.taskRevision,
		});
	const settled =
		send.kind === "sent"
			? payloadMatchesClaim
				? input.store.settle(claim.claim.binding, "delivered", settledAt)
				: { transition: "rejected" as const, reason: "payload-task-mismatch", existing: persisted }
			: send.kind === "rejected" || send.kind === "refused"
				? input.store.settle(claim.claim.binding, "refused", settledAt)
				: input.store.markAmbiguous(claim.claim.binding, settledAt);
	return {
		kind: "attempted",
		claim,
		send,
		settled: settled.transition === "applied" ? settled.claim : null,
	};
}
