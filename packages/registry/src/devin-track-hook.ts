import { z } from "zod";
import type { DevinDispatcherLane, DevinTrackAdmissionEvidence } from "./devin-dispatcher";
import {
	type DevinTrackAdmissionReReadPins,
	readDevinTrackAdmission,
	readTrackAdmissionConfig,
} from "./track-admission-read";

const opaque = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const laneName = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const bindingId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
/** Track protocol ids verbatim (`z.string().min(1).max(64)`): punctuation is legal. */
const trackId = z.string().min(1).max(64);
const stateName = z.string().min(1).max(64);

/**
 * One dispatcher lane's exact pins: the lane/binding/session it must be the same triple as,
 * the exact Track task and revision it may ever read, and the lane registration's generation
 * and approval exactly as Track issued them. Anything read for a lane that is not pinned here
 * is no evidence at all.
 */
const hookLane = z.strictObject({
	lane: laneName,
	bindingId,
	sessionHandle: opaque.max(128),
	taskKey: opaque.max(128),
	taskRevision: z.number().int().positive(),
	registrationGeneration: trackId,
	approvalId: trackId,
});

/**
 * The hook's explicit opt-in. There is no default: the setting absent, malformed or pinned to
 * anything but this exact workspace and lane triple means the read never happens and the
 * composition fails closed. The credential is a separate binding, never part of this config.
 */
const hookConfig = z.strictObject({
	enabled: z.literal(true),
	admissionUrl: z.string().max(512),
	workspaceSlug: opaque.max(128),
	agentsWorkspaceId: opaque.max(128),
	trackWorkspaceId: opaque.max(128),
	admittedStates: z.array(stateName).min(1).max(8),
	lanes: z.array(hookLane).min(1).max(8),
});

export type DevinTrackHookLane = Readonly<z.infer<typeof hookLane>>;
export type DevinTrackHookConfig = Readonly<
	Omit<z.infer<typeof hookConfig>, "lanes"> & { lanes: readonly DevinTrackHookLane[] }
>;

export interface DevinTrackHookEnv {
	AGENTS_DEVIN_TRACK_HOOK?: string;
	AGENTS_DEVIN_TRACK_READ_TOKEN?: string;
}

function immutableHookConfig(input: unknown): DevinTrackHookConfig | null {
	const parsed = hookConfig.safeParse(input);
	if (!parsed.success) return null;
	const lanes = new Set<string>();
	for (const row of parsed.data.lanes) {
		if (lanes.has(row.bindingId)) return null;
		lanes.add(row.bindingId);
		Object.freeze(row);
	}
	Object.freeze(parsed.data.lanes);
	Object.freeze(parsed.data.admittedStates);
	return Object.freeze(parsed.data) as DevinTrackHookConfig;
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
