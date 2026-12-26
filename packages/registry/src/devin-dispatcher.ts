import {
	array,
	boolean,
	booleanLiteral,
	check,
	gtValue,
	integer,
	length,
	matching,
	maxLength,
	minLength,
	number,
	picklist,
	pipe,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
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

const opaque = pipe(string(), matching(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/));
const opaqueUpTo128 = pipe(opaque, maxLength(128));
const laneName = pipe(string(), matching(/^[a-z][a-z0-9-]{0,63}$/));
const bindingId = pipe(string(), matching(/^[a-z][a-z0-9-]{0,31}$/));
const textUpTo = (most: number) => pipe(string(), minLength(1), maxLength(most));
const sessionHandle = pipe(
	opaqueUpTo128,
	check((value) => !value.startsWith("devin-"), "raw provider session ids are not handles"),
);
const dispatcherLane = strictObject({
	bindingId,
	lane: laneName,
	sessionHandle,
	dispatcherSender: opaqueUpTo128,
});
const dispatcherConfig = strictObject({
	enabled: booleanLiteral(true),
	workspaceId: opaqueUpTo128,
	lanes: pipe(array(dispatcherLane), length(2)),
});
const standbyEvidence = strictObject({
	primaryTaskKey: opaqueUpTo128,
	primaryEpisodeId: textUpTo(256),
	blockedBy: picklist(["worker-authored", "provider", "policy", "unknown"]),
	scanComplete: boolean(),
	preapprovedPositive: boolean(),
});
const revision = pipe(integer(), gtValue(0));
const trackEvidence = strictObject({
	authenticated: booleanLiteral(true),
	workspaceId: opaqueUpTo128,
	lane: laneName,
	bindingId,
	ownerLane: laneName,
	ownerBindingId: bindingId,
	taskKey: opaqueUpTo128,
	taskRevision: revision,
	trackTaskState: textUpTo(64),
	trackApprovalPositive: boolean(),
	evidenceAt: number(),
	approvalExpiresAt: number(),
	holds: pipe(array(opaqueUpTo128), maxLength(16)),
	standby: v.optional(standbyEvidence),
});
const providerEvidence = strictObject({
	billing: picklist(["free", "paid", "unknown"]),
	freeEligibilityConfirmed: boolean(),
	providerEvidenceAt: number(),
	tokenPresent: boolean(),
});

/**
 * The strict client's re-read pins, carried across the final evidence boundary: the
 * configured workspace/task/revision and the lane registration's generation and approval
 * exactly as validated. Track protocol ids — never tokens — and never browser-facing.
 */
const reReadPins = strictObject({
	trackWorkspaceId: opaqueUpTo128,
	taskKey: opaqueUpTo128,
	registrationGeneration: textUpTo(64),
	approvalId: textUpTo(64),
	approvalExpiresAt: number(),
	taskRevision: revision,
	evidenceAt: number(),
});

/** One lane's fresh positive admission read inside the final boundary. */
const finalLaneRead = strictObject({
	lane: laneName,
	bindingId,
	evidence: trackEvidence,
	// Required on every snapshot: supersession hides in the pins, never in the fields alone.
	reReadPins,
});

/** The schemas above, for the test that reads them as zod did. */
export const devinDispatcherSchemas = {
	dispatcherConfig,
	trackEvidence,
	providerEvidence,
	reReadPins,
	finalLaneRead,
};

export type DevinFinalLaneRead = v.InferOutput<typeof finalLaneRead>;

/**
 * What the bounded final read returns: a fresh positive admission for every configured lane
 * (candidate and siblings alike, each with its validated pins retained), the candidate's
 * fresh provider authorization, and the candidate's episode as re-poll read it. Null anywhere
 * inside means the read failed — and unknown is a stop, never a cached fallback.
 */
export interface DevinFinalEvidenceRead {
	tracks: readonly unknown[];
	provider: unknown;
	episode: DevinWatchdogObservation | null;
}

export type DevinDispatcherLane = Readonly<v.InferOutput<typeof dispatcherLane>>;
export type DevinDispatcherConfig = Readonly<
	Omit<v.InferOutput<typeof dispatcherConfig>, "lanes"> & { lanes: readonly DevinDispatcherLane[] }
>;
export type DevinTrackAdmissionEvidence = v.InferOutput<typeof trackEvidence>;
export type DevinProviderEvidence = v.InferOutput<typeof providerEvidence>;

export interface DevinDispatcherEnv {
	BETTER_AUTH_URL?: string;
	AGENTS_DEMO?: string;
	AGENTS_DEVIN_DISPATCHER?: string;
	AGENTS_DEVIN_MESSAGE_SENDER?: string;
	AGENTS_DEVIN_MESSAGE_SENDER_TOKEN?: string;
}

function distinctLanes(input: v.InferOutput<typeof dispatcherConfig>): boolean {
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
	const parsed = v.safeParse(dispatcherConfig, input);
	if (!parsed.success || !distinctLanes(parsed.output)) return null;
	for (const row of parsed.output.lanes) Object.freeze(row);
	Object.freeze(parsed.output.lanes);
	return Object.freeze(parsed.output) as DevinDispatcherConfig;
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
	const parsedTrack = v.safeParse(trackEvidence, trackInput);
	if (!parsedTrack.success) return { kind: "inactive", reason: "track-authorization-missing" };
	const track = parsedTrack.output;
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
/**
 * The cheap composition-level provider eligibility gate: strict shape, verified Free
 * billing, confirmed eligibility, the token present, and the evidence clock finite,
 * not in the future and inside the freshness window. A candidate failing any of these
 * can never dispatch, so the composition must not spend a single episode or provider
 * network read on it — the fine-grained policy evaluation inside the dispatch repeats
 * the same discipline on the final read before anything is claimed.
 */
export function parseDevinProviderEvidenceEligibility(
	input: unknown,
	now: number,
	freshnessMs: number,
): DevinProviderEvidence | null {
	const parsed = v.safeParse(providerEvidence, input);
	if (!parsed.success) return null;
	const evidence = parsed.output;
	if (evidence.billing !== "free" || !evidence.freeEligibilityConfirmed || !evidence.tokenPresent) {
		return null;
	}
	if (
		!Number.isFinite(now) ||
		!Number.isFinite(evidence.providerEvidenceAt) ||
		evidence.providerEvidenceAt > now ||
		now - evidence.providerEvidenceAt > freshnessMs
	) {
		return null;
	}
	return evidence;
}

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
	 * This tick's pre-pass admission snapshot for every configured lane, candidate included —
	 * evidence and the complete validated re-read pins of the original authenticated read.
	 * Required, never empty: the boundary compares every lane against it. It is only ever a
	 * baseline — never a substitute for a fresh read.
	 */
	laneTrackBaselines: readonly {
		lane: string;
		bindingId: string;
		evidence: unknown;
		reReadPins: unknown;
	}[];
	/**
	 * The bounded final read, after the original episode await: fresh admission evidence for
	 * every configured lane with its validated pins retained, the candidate's fresh provider
	 * authorization, and the candidate's episode as re-polled. Required. A null return, a
	 * throw, or anything missing inside stops the dispatch with no claim and no POST; there
	 * is no cached fallback to the pre-await snapshot.
	 */
	finalEvidenceRecheck: () => Promise<DevinFinalEvidenceRead | null>;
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

/** Ordered element-wise equality for the sorted hold list. */
function holdsEqual(left: readonly string[], right: readonly string[]): boolean {
	return left.length === right.length && left.every((hold, index) => hold === right[index]);
}

type Standby = DevinTrackAdmissionEvidence["standby"];

/** Field-by-field equality for the optional standby block, including its presence. */
function standbyEqual(left: Standby, right: Standby): boolean {
	if (left === undefined || right === undefined) return left === right;
	return (
		left.primaryTaskKey === right.primaryTaskKey &&
		left.primaryEpisodeId === right.primaryEpisodeId &&
		left.blockedBy === right.blockedBy &&
		left.scanComplete === right.scanComplete &&
		left.preapprovedPositive === right.preapprovedPositive
	);
}

/**
 * Exact equality on every normalized admission field except the clock. The clock is the one
 * field expected to move; everything else moving is a changed answer, and a changed answer
 * can never authorize on the old one's say-so.
 */
function admissionContentEqual(
	baseline: DevinTrackAdmissionEvidence,
	fresh: DevinTrackAdmissionEvidence,
): boolean {
	return (
		baseline.workspaceId === fresh.workspaceId &&
		baseline.lane === fresh.lane &&
		baseline.bindingId === fresh.bindingId &&
		baseline.ownerLane === fresh.ownerLane &&
		baseline.ownerBindingId === fresh.ownerBindingId &&
		baseline.taskKey === fresh.taskKey &&
		baseline.taskRevision === fresh.taskRevision &&
		baseline.trackTaskState === fresh.trackTaskState &&
		baseline.trackApprovalPositive === fresh.trackApprovalPositive &&
		baseline.approvalExpiresAt === fresh.approvalExpiresAt &&
		holdsEqual(baseline.holds, fresh.holds) &&
		standbyEqual(baseline.standby, fresh.standby)
	);
}

/** A clock may move forward only: never backwards, never into the future, never beyond freshness. */
function clockNonRegressing(
	baselineAt: number,
	freshAt: number,
	now: number,
	freshnessMs: number,
): boolean {
	return (
		Number.isFinite(freshAt) &&
		freshAt >= baselineAt &&
		freshAt <= now &&
		now - freshAt <= freshnessMs
	);
}

/**
 * Compose admission, eligibility, the durable claim and the one-shot transport. All external
 * reads happen before the synchronous claim; missing or unauthenticated evidence fails closed.
 */
export async function runDevinDispatch(
	input: DevinDispatchRunInput,
): Promise<DevinDispatchRunResult> {
	// The pre-pass ingest is the first authority write after the composition's network
	// reads: a move or deletion that began anywhere in that window freezes the
	// workspace, and a frozen workspace mutates no mirror at all — so the write
	// permission is rechecked here, before any write, not merely before the claim.
	if (input.mayWrite && !input.mayWrite())
		return { kind: "inactive", reason: "registry-unavailable" };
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

	const parsedProvider = v.safeParse(providerEvidence, input.providerInput);
	if (!parsedProvider.success) return { kind: "inactive", reason: "billing-evidence-missing" };
	const provider = parsedProvider.output;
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
	let claimNow = Date.now();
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

	// The final evidence boundary: after the original episode await, one bounded final
	// read — shared across the tick's candidates so no two of them can disagree — re-reads
	// every configured lane's admission, the candidate's provider authorization and the
	// exact waiting episode. Nothing here may fall back to the pre-await snapshot: a
	// failed, thrown or partial read is unknown, and unknown is a stop with no claim and
	// no POST.
	let finalRead: DevinFinalEvidenceRead | null;
	try {
		finalRead = await input.finalEvidenceRecheck();
	} catch {
		return { kind: "blocked", reasons: ["final-evidence-unavailable"] };
	}
	if (!finalRead) return { kind: "blocked", reasons: ["final-evidence-unavailable"] };
	const boundaryNow = Date.now();

	// The exact waiting episode must still be current at the bounded final read.
	if (
		finalRead.episode?.state !== "waiting" ||
		finalRead.episode.episodeKey !== input.observation.episodeKey
	) {
		return { kind: "blocked", reasons: ["episode-no-longer-ready"] };
	}
	// The READY observation's age is rechecked against this second await as well.
	const boundaryAge = observationAgeOf(boundaryNow);
	if (!Number.isFinite(boundaryNow) || boundaryAge < 0) {
		return { kind: "blocked", reasons: ["ready-observation-clock-invalid"] };
	}
	if (boundaryAge > input.freshnessMs) {
		return { kind: "blocked", reasons: ["ready-observation-stale"] };
	}

	// The unique lane/binding set of the final answer must be exactly the configured one —
	// a missing, extra or duplicate row is rejected before any map is built, because a
	// lookup table silently forgives all three.
	const requiredKeys = new Set(input.requiredLanes.map((row) => `${row.lane}:${row.bindingId}`));
	const freshTracks = new Map<string, v.InferOutput<typeof finalLaneRead>>();
	for (const row of finalRead.tracks) {
		const parsedRow = v.safeParse(finalLaneRead, row);
		if (!parsedRow.success) return { kind: "blocked", reasons: ["final-evidence-malformed"] };
		const key = `${parsedRow.output.lane}:${parsedRow.output.bindingId}`;
		if (freshTracks.has(key) || !requiredKeys.has(key)) {
			return { kind: "blocked", reasons: ["final-evidence-set-mismatch"] };
		}
		freshTracks.set(key, parsedRow.output);
	}
	if (freshTracks.size !== requiredKeys.size) {
		return { kind: "blocked", reasons: ["final-evidence-set-mismatch"] };
	}
	// The baseline is held to the same discipline: required, complete, exactly the
	// configured set, and every row carrying the full pins of its original read.
	const baselines = new Map<
		string,
		{ evidence: DevinTrackAdmissionEvidence; reReadPins: v.InferOutput<typeof reReadPins> }
	>();
	for (const row of input.laneTrackBaselines) {
		const key = `${row.lane}:${row.bindingId}`;
		if (baselines.has(key) || !requiredKeys.has(key)) {
			return { kind: "blocked", reasons: ["final-baseline-invalid"] };
		}
		const evidence = v.safeParse(trackEvidence, row.evidence);
		const pins = v.safeParse(reReadPins, row.reReadPins);
		if (!evidence.success || !pins.success) {
			return { kind: "blocked", reasons: ["final-baseline-invalid"] };
		}
		baselines.set(key, { evidence: evidence.output, reReadPins: pins.output });
	}
	if (baselines.size !== requiredKeys.size) {
		return { kind: "blocked", reasons: ["final-baseline-invalid"] };
	}

	// Validate the entire final batch before any of it is ingested: every lane compared
	// against its baseline — pins exactly, content exactly, clocks forward-only — and every
	// lane's approval alive at the decision moment, candidate and sibling alike.
	for (const required of input.requiredLanes) {
		const key = `${required.lane}:${required.bindingId}`;
		const baseline = baselines.get(key);
		const fresh = freshTracks.get(key);
		if (!baseline || !fresh) return { kind: "blocked", reasons: ["final-evidence-set-mismatch"] };
		// The pins must be internally consistent with the evidence they rode in with.
		if (
			fresh.reReadPins.taskKey !== fresh.evidence.taskKey ||
			fresh.reReadPins.taskRevision !== fresh.evidence.taskRevision
		) {
			return { kind: "blocked", reasons: ["final-evidence-malformed"] };
		}
		// Supersession hides in the pins, not in the normalized fields: a rotated
		// registration generation or a re-issued approval carrying identical task content
		// is a different authority, and a different authority can never ride the old
		// one's approval. Track workspace, task and revision, generation and approval id
		// compare exactly.
		if (
			fresh.reReadPins.trackWorkspaceId !== baseline.reReadPins.trackWorkspaceId ||
			fresh.reReadPins.taskKey !== baseline.reReadPins.taskKey ||
			fresh.reReadPins.taskRevision !== baseline.reReadPins.taskRevision ||
			fresh.reReadPins.registrationGeneration !== baseline.reReadPins.registrationGeneration ||
			fresh.reReadPins.approvalId !== baseline.reReadPins.approvalId
		) {
			return { kind: "blocked", reasons: ["final-evidence-superseded"] };
		}
		if (!admissionContentEqual(baseline.evidence, fresh.evidence)) {
			return { kind: "blocked", reasons: ["final-evidence-changed"] };
		}
		if (
			!clockNonRegressing(
				baseline.evidence.evidenceAt,
				fresh.evidence.evidenceAt,
				boundaryNow,
				input.freshnessMs,
			)
		) {
			return { kind: "blocked", reasons: ["final-evidence-clock-regression"] };
		}
		// The approval must be alive at the decision moment for every lane: a sibling's
		// expiry crossing during a deferred provider or episode read is a stop exactly
		// as the candidate's own is.
		if (!(fresh.evidence.approvalExpiresAt > boundaryNow)) {
			return { kind: "blocked", reasons: ["final-approval-expired"] };
		}
	}
	const candidateFresh = freshTracks.get(`${input.lane.lane}:${input.lane.bindingId}`);
	if (!candidateFresh) return { kind: "blocked", reasons: ["final-evidence-missing"] };

	// The candidate's provider authorization, fresh: same content or nothing, with the
	// same non-regressing clock discipline.
	const freshProvider = v.safeParse(providerEvidence, finalRead.provider);
	if (!freshProvider.success) return { kind: "blocked", reasons: ["final-evidence-missing"] };
	if (
		freshProvider.output.billing !== provider.billing ||
		freshProvider.output.freeEligibilityConfirmed !== provider.freeEligibilityConfirmed ||
		freshProvider.output.tokenPresent !== provider.tokenPresent
	) {
		return { kind: "blocked", reasons: ["final-evidence-changed"] };
	}
	if (
		!clockNonRegressing(
			provider.providerEvidenceAt,
			freshProvider.output.providerEvidenceAt,
			boundaryNow,
			input.freshnessMs,
		)
	) {
		return { kind: "blocked", reasons: ["final-evidence-clock-regression"] };
	}

	// Only now does the validated batch reach the claim source: every lane's fresh mirror
	// is ingested so the durable claim consumes current authority rather than the aged
	// pre-pass mirror. The write permission is rechecked first — the final evidence was
	// deferred network evidence, and a freeze or deletion beginning in that window must
	// leave every mirror and claim untouched, not merely stop the send.
	if (input.mayWrite && !input.mayWrite())
		return { kind: "inactive", reason: "registry-unavailable" };
	// One atomic batch for every lane: the store's own monotonic rules are the overwrite
	// fence — a newer conflicting snapshot anywhere refuses the whole batch and nothing
	// is written, so lane A can never advance while lane B's write is denied. A
	// byte-identical duplicate lane writes nothing and does not refuse the batch.
	const batchEntries = [];
	for (const required of input.requiredLanes) {
		const key = `${required.lane}:${required.bindingId}`;
		const fresh = freshTracks.get(key);
		if (!fresh) return { kind: "blocked", reasons: ["final-evidence-set-mismatch"] };
		batchEntries.push({
			scope: {
				workspaceId: input.workspaceId,
				lane: fresh.evidence.lane,
				bindingId: fresh.evidence.bindingId,
				taskKey: fresh.evidence.taskKey,
			},
			snapshot: {
				taskRevision: fresh.evidence.taskRevision,
				approvalPositive: fresh.evidence.trackApprovalPositive,
				approvalExpiresAt: fresh.evidence.approvalExpiresAt,
				taskState: fresh.evidence.trackTaskState,
				ownerLane: fresh.evidence.ownerLane,
				ownerBindingId: fresh.evidence.ownerBindingId,
				holds: fresh.evidence.holds,
				...(fresh.evidence.standby ? { standby: fresh.evidence.standby } : {}),
				evidenceAt: fresh.evidence.evidenceAt,
			},
		});
	}
	const batch = input.store.writeAuthoritySnapshotBatch(
		batchEntries,
		boundaryNow,
		input.freshnessMs,
	);
	if (!batch.written) return { kind: "blocked", reasons: [batch.reason ?? "final-ingest-refused"] };

	const authorizedTrack = candidateFresh.evidence;
	const authorizedProvider = freshProvider.output;
	claimNow = boundaryNow;

	// Eligibility is re-evaluated on the fresh evidence at the boundary's own moment:
	// expiry, holds, billing and revision decisions at the instant of the claim use
	// current content, never the pre-await copy.
	const boundaryEligibility = evaluateDispatch({
		scope: {
			lane: input.lane.lane,
			sessionId: input.binding.sessionId,
			taskKey: authorizedTrack.taskKey,
			taskRevision: authorizedTrack.taskRevision,
			episodeId: input.observation.episodeKey,
		},
		observed: {
			lane: authorizedTrack.lane,
			sessionId: input.binding.sessionId,
			taskKey: authorizedTrack.taskKey,
			taskRevision: authorizedTrack.taskRevision,
			episodeId: input.observation.episodeKey,
			episodeState: "waiting-ready",
			billing: authorizedProvider.billing,
			freeEligibilityConfirmed: authorizedProvider.freeEligibilityConfirmed,
			holds: authorizedTrack.holds ?? [],
			providerEvidenceAt: authorizedProvider.providerEvidenceAt,
			trackEvidenceAt: authorizedTrack.evidenceAt,
			tokenPresent: authorizedProvider.tokenPresent && !!input.sendToken,
			trackApprovalPositive: authorizedTrack.trackApprovalPositive,
			trackTaskState: authorizedTrack.trackTaskState,
			...(authorizedTrack.standby ? { standby: authorizedTrack.standby } : {}),
		},
		now: boundaryNow,
		freshnessMs: input.freshnessMs,
	});
	if (boundaryEligibility.decision === "blocked") {
		return { kind: "blocked", reasons: boundaryEligibility.reasons };
	}
	// After all final I/O, the write permission is rechecked before the synchronous
	// guards and the claim: a move or deletion beginning in the boundary's window
	// freezes this workspace just as it does anywhere else.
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
	const dispatchId = bindDispatchId(authorizedTrack.taskKey, input.observation.episodeKey);
	const claimBinding: ClaimBinding = {
		workspaceId: input.workspaceId,
		lane: input.lane.lane,
		bindingId: input.lane.bindingId,
		episodeId: input.observation.episodeKey,
		taskKey: authorizedTrack.taskKey,
		taskRevision: authorizedTrack.taskRevision,
		dispatchId,
		dispatcherSender: input.lane.dispatcherSender,
		sessionHandle: input.lane.sessionHandle,
	};
	const claim = input.store.claim(
		claimBinding,
		authorizedTrack.taskRevision,
		claimNow,
		input.requiredLanes,
	);
	if (claim.outcome !== "claimed") {
		return {
			kind: "blocked",
			reasons: [claim.outcome === "rejected" ? claim.reason : claim.outcome],
		};
	}

	const receipt = devinDispatchReceiptLine(dispatchId);
	const taskLineText = devinDispatchTaskLine(authorizedTrack.taskKey, authorizedTrack.taskRevision);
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
			taskKey: authorizedTrack.taskKey,
			taskRevision: authorizedTrack.taskRevision,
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
