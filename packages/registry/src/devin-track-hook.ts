import {
	array,
	booleanLiteral,
	gtValue,
	integer,
	matching,
	maxLength,
	minLength,
	pipe,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
import type { DevinDispatcherLane, DevinTrackAdmissionEvidence } from "./devin-dispatcher";
import {
	type DevinTrackAdmissionReReadPins,
	readDevinTrackAdmission,
	readTrackAdmissionConfig,
} from "./track-admission-read";

const opaqueUpTo128 = pipe(string(), matching(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/), maxLength(128));
const laneName = pipe(string(), matching(/^[a-z][a-z0-9-]{0,63}$/));
const bindingId = pipe(string(), matching(/^[a-z][a-z0-9-]{0,31}$/));
/** Track protocol ids verbatim (1 to 64 characters): punctuation is legal. */
const trackId = pipe(string(), minLength(1), maxLength(64));
const stateName = pipe(string(), minLength(1), maxLength(64));

/**
 * One dispatcher lane's exact pins: the lane/binding/session it must be the same triple as,
 * the exact Track task and revision it may ever read, and the lane registration's generation
 * and approval exactly as Track issued them. Anything read for a lane that is not pinned here
 * is no evidence at all.
 */
const hookLane = strictObject({
	lane: laneName,
	bindingId,
	sessionHandle: opaqueUpTo128,
	taskKey: opaqueUpTo128,
	taskRevision: pipe(integer(), gtValue(0)),
	registrationGeneration: trackId,
	approvalId: trackId,
});

/**
 * The hook's explicit opt-in. There is no default: the setting absent, malformed or pinned to
 * anything but this exact workspace and lane triple means the read never happens and the
 * composition fails closed. The credential is a separate binding, never part of this config.
 */
const hookConfig = strictObject({
	enabled: booleanLiteral(true),
	admissionUrl: pipe(string(), maxLength(512)),
	workspaceSlug: opaqueUpTo128,
	agentsWorkspaceId: opaqueUpTo128,
	trackWorkspaceId: opaqueUpTo128,
	admittedStates: pipe(array(stateName), minLength(1), maxLength(8)),
	lanes: pipe(array(hookLane), minLength(1), maxLength(8)),
});

export type DevinTrackHookLane = Readonly<v.InferOutput<typeof hookLane>>;
export type DevinTrackHookConfig = Readonly<
	Omit<v.InferOutput<typeof hookConfig>, "lanes"> & { lanes: readonly DevinTrackHookLane[] }
>;

export interface DevinTrackHookEnv {
	AGENTS_DEVIN_TRACK_HOOK?: string;
	AGENTS_DEVIN_TRACK_READ_TOKEN?: string;
}

function immutableHookConfig(input: unknown): DevinTrackHookConfig | null {
	const parsed = v.safeParse(hookConfig, input);
	if (!parsed.success) return null;
	const lanes = new Set<string>();
	for (const row of parsed.output.lanes) {
		if (lanes.has(row.bindingId)) return null;
		lanes.add(row.bindingId);
		Object.freeze(row);
	}
	Object.freeze(parsed.output.lanes);
	Object.freeze(parsed.output.admittedStates);
	return Object.freeze(parsed.output) as DevinTrackHookConfig;
}

/** Reads the explicit server-side opt-in; absent or malformed is no configuration. */
export function readDevinTrackHookConfig(setting: string | undefined): DevinTrackHookConfig | null {
	if (!setting || setting.length > 4096) return null;
	try {
		return immutableHookConfig(JSON.parse(setting));
	} catch {
		return null;
	}
}

/**
 * Resolves the exact pins for one dispatcher lane, or nothing. The hook answers only when the
 * configuration is pinned to this exact local workspace and to this exact lane/binding/session
 * triple — a config that names a neighboring lane, a renamed session or another workspace is
 * not a partially valid config: it is no evidence for this lane at all.
 */
export function devinTrackHookLaneFor(
	config: DevinTrackHookConfig | null,
	workspaceId: string,
	lane: DevinDispatcherLane,
): DevinTrackHookLane | null {
	if (!config || config.agentsWorkspaceId !== workspaceId) return null;
	const matches = config.lanes.filter(
		(row) =>
			row.lane === lane.lane &&
			row.bindingId === lane.bindingId &&
			row.sessionHandle === lane.sessionHandle,
	);
	return matches.length === 1 ? (matches[0] as DevinTrackHookLane) : null;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * The registry's Track evidence source: one exact admission read per lane through the approved
 * client. The credential comes from its own dedicated binding and is never written anywhere —
 * it enters this function and leaves only in the single Authorization header of the one POST.
 * Anything but a positive answer — refusal, retry, malformed wire, stale or future evidence —
 * is no evidence, and the dispatch composition's fail-closed pre-pass treats it as unknown.
 */
export async function readDevinTrackHookEvidence(
	hookSetting: string | undefined,
	workspaceId: string,
	lane: DevinDispatcherLane,
	credential: string | undefined,
	clock: () => number = Date.now,
	fetchImplementation?: FetchLike,
): Promise<DevinTrackAdmissionEvidence | null> {
	const positive = await readDevinTrackHookPositive(
		hookSetting,
		workspaceId,
		lane,
		credential,
		clock,
		fetchImplementation,
	);
	return positive?.evidence ?? null;
}

/**
 * The same read, keeping the positive outcome whole: the final evidence recheck carries the
 * strict client's re-read pins across its boundary — the configured workspace/task/revision,
 * the registration generation and the approval exactly as validated — instead of discarding
 * them at the hook. The pins are Track protocol ids, never tokens; they are never logged and
 * never surface in any browser-facing status.
 */
export async function readDevinTrackHookPositive(
	hookSetting: string | undefined,
	workspaceId: string,
	lane: DevinDispatcherLane,
	credential: string | undefined,
	clock: () => number = Date.now,
	fetchImplementation?: FetchLike,
): Promise<{
	evidence: DevinTrackAdmissionEvidence;
	reReadPins: DevinTrackAdmissionReReadPins;
} | null> {
	const config = readDevinTrackHookConfig(hookSetting);
	const pins = devinTrackHookLaneFor(config, workspaceId, lane);
	if (!config || !pins) return null;
	if (!credential || credential !== credential.trim()) return null;
	// The shared admission fields are validated per lane by the approved client's own parser,
	// with this lane's exact task merged in — one source of truth for the wire contract.
	const admission = readTrackAdmissionConfig(
		JSON.stringify({
			enabled: true,
			admissionUrl: config.admissionUrl,
			workspaceSlug: config.workspaceSlug,
			agentsWorkspaceId: config.agentsWorkspaceId,
			trackWorkspaceId: config.trackWorkspaceId,
			taskKey: pins.taskKey,
			admittedStates: config.admittedStates,
		}),
	);
	if (!admission) return null;
	const outcome = await readDevinTrackAdmission(
		{
			lane: pins.lane,
			bindingId: pins.bindingId,
			registrationGeneration: pins.registrationGeneration,
			approvalId: pins.approvalId,
			taskRevision: pins.taskRevision,
		},
		admission,
		credential,
		clock,
		fetchImplementation,
	);
	// Only a positive is evidence. Anything else — refusal, retry, malformed or stale wire —
	// is nothing at all, and the fail-closed composition treats it as unknown.
	return outcome.kind === "positive"
		? { evidence: outcome.evidence, reReadPins: outcome.reReadPins }
		: null;
}

/** The hook's setting, for the test that reads it as zod did. */
export const devinTrackHookSetting = hookConfig;
