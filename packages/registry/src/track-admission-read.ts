/**
 * The client half of exact Track admission reads for the cloud dispatcher: one pinned,
 * authenticated POST to the deployment's canonical `/api/dispatch-admission` endpoint,
 * answering whether one pinned task is admitted for one exact lane/binding right now.
 *
 * The request is exactly the strict JSON Track accepts:
 *
 *     { workspace: <workspace slug string>, taskKey: <canonical task key> }
 *
 * Nothing else goes in the body: the lane, binding, generation, approval and revision are
 * server-read pins the answer must carry, never client assertions the server could echo.
 *
 * The wire is Track's verified discriminated shape. A positive answer:
 *
 *     { ok: true, authenticated: true, workspaceId, taskKey, taskRevision, lane, bindingId,
 *       registrationGeneration, approvalId, approvalExpiresAt, trackTaskState, holds,
 *       evidenceAt }
 *
 * and a refusal:
 *
 *     { ok: false, authenticated: true, reason, evidenceAt }
 *
 * The `ok` discriminator selects the strict envelope before any field is read; nothing ever
 * crosses over, so a refusal can never be substituted into a positive or a positive into a
 * refusal. `authenticated` is a schema literal only: evidence exists solely because it
 * arrives here, over this module's single authenticated fetch to the exact pinned URL, in a
 * document whose identity, task, lane/binding, generation, approval, revision, state, holds
 * and clock all validate. Nothing stored, forwarded or caller-supplied can be evidence.
 *
 * Two workspace identities are kept strictly apart in their own contexts: the wire's
 * `workspaceId` is Track's own and is exact-matched against the pinned Track workspace id;
 * the ingest projection's `workspaceId` is the trusted local Agents workspace id from the
 * configuration. Neither is ever read for the other's job — and equal text across the two
 * namespaces is legal, because each is only ever compared inside its own.
 *
 * Positive answers are projected onto exactly the shape `devin-dispatcher.ts` ingests. The
 * ingest's owner lane/binding are derived from the authenticated returned lane and binding —
 * after those have been exact-matched against the per-call pins — never from the pins alone.
 * The validated generation and approval pins stay available in the result for future
 * re-read checks even though the strict ingest type drops them.
 *
 * Every clock decision is made after the I/O, against the injected clock read at that
 * moment: evidence that expires while the answer is in flight is expired. Future evidence
 * is rejected outright, exactly as the durable claim store rejects it — there is no skew
 * tolerance anywhere in the chain.
 *
 * Reads are idempotent: transport failure is a retry outcome, never an ambiguity the caller
 * must reconcile. Reasons are fixed machine strings: they never echo response text, server
 * detail, or any part of the credential.
 */

import {
	array,
	booleanLiteral,
	check,
	gtValue,
	integer,
	matching,
	maxLength,
	minLength,
	number,
	pipe,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
import type { DevinTrackAdmissionEvidence } from "./devin-dispatcher";

const ADMISSION_READ_TIMEOUT_MS = 5_000;
/** Admission evidence is small; anything larger is not evidence. */
const ADMISSION_EVIDENCE_BYTES = 16 * 1024;
/** Evidence older than this at read time no longer describes the present. */
const EVIDENCE_MAX_AGE_MS = 30_000;
/**
 * The largest Retry-After the client honors, matching the report path's own ceiling
 * (`MAX_RETRY_DELAY` in track-report-outbox.ts): a server asking for longer is not wrong
 * enough to refuse, but the wait is not trusted either.
 */
const RETRY_AFTER_MAX_MS = 15 * 60_000;

const ADMISSION_PATH = "/api/dispatch-admission";

/**
 * Track's eligible task states, as a hard upper bound: the server's read admits literally
 * `todo` or `in_progress` and nothing else, so a configuration may narrow this set but can
 * never widen it.
 */
const ELIGIBLE_TRACK_STATES: readonly string[] = Object.freeze(["todo", "in_progress"]);

const opaqueUpTo128 = pipe(string(), matching(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/), maxLength(128));
const laneName = pipe(string(), matching(/^[a-z][a-z0-9-]{0,63}$/));
const bindingId = pipe(string(), matching(/^[a-z][a-z0-9-]{0,31}$/));
const textUpTo = (most: number) => pipe(string(), minLength(1), maxLength(most));
const stateName = textUpTo(64);
const revision = pipe(integer(), gtValue(0));

/**
 * Track protocol ids verbatim (`const id = z.string().min(1).max(64)` in
 * packages/protocol/src/mutations.ts): registration generations and approval ids are
 * arbitrary 1-64 character strings — punctuation such as `rotation/2` is legal and stored
 * verbatim. Equality is exact, never normalized.
 */
const trackId = textUpTo(64);

const configSchema = strictObject({
	enabled: booleanLiteral(true),
	admissionUrl: textUpTo(2048),
	workspaceSlug: pipe(
		textUpTo(100),
		check((slug) => slug.isWellFormed(), "Invalid input"),
	),
	/** The trusted local Agents workspace identity the ingest projection carries. */
	agentsWorkspaceId: opaqueUpTo128,
	/** The pinned Track workspace identity the wire must exact-match. */
	trackWorkspaceId: opaqueUpTo128,
	taskKey: opaqueUpTo128,
	admittedStates: pipe(array(stateName), minLength(1), maxLength(16)),
});

const readInput = strictObject({
	lane: laneName,
	bindingId,
	/** The lane registration's generation: a Track id verbatim — any 1-64 characters. */
	registrationGeneration: trackId,
	approvalId: trackId,
	taskRevision: revision,
});

/** Holds must be strictly sorted: an unordered answer is not the genuine evidence format. */
const holdsSchema = pipe(
	array(opaqueUpTo128),
	maxLength(16),
	check(
		(holds) =>
			holds.every((hold, index) => {
				if (index === 0) return true;
				const previous = holds[index - 1];
				return previous !== undefined && previous < hold;
			}),
		"Invalid input",
	),
);

const positiveEnvelope = strictObject({
	ok: booleanLiteral(true),
	authenticated: booleanLiteral(true),
	workspaceId: opaqueUpTo128,
	taskKey: opaqueUpTo128,
	taskRevision: revision,
	lane: laneName,
	bindingId,
	registrationGeneration: trackId,
	approvalId: trackId,
	approvalExpiresAt: number(),
	trackTaskState: stateName,
	holds: holdsSchema,
	evidenceAt: number(),
});

const refusalEnvelope = strictObject({
	ok: booleanLiteral(false),
	authenticated: booleanLiteral(true),
	reason: textUpTo(128),
	evidenceAt: number(),
});

/**
 * The eight canonical Track refusal codes, in the server's dependency order — from the
 * approved Track admission slice: key lookup, eligibility, ownership, approval, holds
 * (unknown, then overflow), status category, and the transport's move-state guard. Anything
 * else maps to the fixed `refused` marker rather than echoing free text.
 */
export const TRACK_ADMISSION_REFUSALS = Object.freeze([
	"task-not-found",
	"task-ineligible",
	"owner-unresolved",
	"approval-missing",
	"holds-unknown",
	"holds-overflow",
	"status-category-mismatch",
	"workspace-moving",
] as const);
export type TrackAdmissionRefusal = (typeof TRACK_ADMISSION_REFUSALS)[number];

export type DevinTrackAdmissionConfig = Readonly<
	Omit<v.InferOutput<typeof configSchema>, "admittedStates"> & { admittedStates: readonly string[] }
>;
export type DevinTrackAdmissionReadInput = v.InferOutput<typeof readInput>;

/** The validated pins a future re-read must compare again, even where the ingest drops them. */
export interface DevinTrackAdmissionReReadPins {
	readonly trackWorkspaceId: string;
	readonly taskKey: string;
	readonly registrationGeneration: string;
	readonly approvalId: string;
	readonly approvalExpiresAt: number;
	readonly taskRevision: number;
	readonly evidenceAt: number;
}

export type DevinTrackAdmissionReadOutcome =
	| {
			kind: "positive";
			evidence: DevinTrackAdmissionEvidence;
			reReadPins: DevinTrackAdmissionReReadPins;
	  }
	| {
			kind: "refused";
			reason:
				| "disabled"
				| "missing_credential"
				| "invalid_read"
				| "redirected"
				| "unexpected_status"
				| "oversize_evidence"
				| "malformed_evidence"
				| "identity_mismatch"
				| "lane_mismatch"
				| "binding_mismatch"
				| "generation_mismatch"
				| "approval_mismatch"
				| "revision_mismatch"
				| "stale_evidence"
				| "future_evidence"
				| "approval_expired"
				| "state_not_admitted"
				| "held";
			holds?: readonly string[];
	  }
	| {
			kind: "track_refused";
			/** A canonical Track refusal code, or the fixed `refused` marker for anything else. */
			reason: TrackAdmissionRefusal | "refused";
			evidenceAt: number;
	  }
	| { kind: "retry"; reason: "transport" | "retryable_status"; retryAfterMs: number | null };

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function immutableAdmissionConfig(input: unknown): DevinTrackAdmissionConfig | null {
	const parsed = v.safeParse(configSchema, input);
	if (!parsed.success) return null;
	const url = URL.parse(parsed.output.admissionUrl);
	if (
		url?.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.pathname !== ADMISSION_PATH ||
		url.href !== parsed.output.admissionUrl
	) {
		return null;
	}
	// Equal text across the two namespaces is legal: each identity is validated in its own
	// context — the wire against the pinned Track id, the projection from the Agents id.
	if (new Set(parsed.output.admittedStates).size !== parsed.output.admittedStates.length)
		return null;
	if (!parsed.output.admittedStates.every((state) => ELIGIBLE_TRACK_STATES.includes(state))) {
		return null;
	}
	Object.freeze(parsed.output.admittedStates);
	return Object.freeze(parsed.output) as DevinTrackAdmissionConfig;
}

/**
 * Reads the explicitly opted-in admission configuration. The JSON names the canonical
 * endpoint and the pins only; the credential is never part of it and is never persisted,
 * minted, exchanged or stored by this module — the caller injects it per read.
 */
export function readTrackAdmissionConfig(
	setting: string | undefined,
): DevinTrackAdmissionConfig | null {
	if (!setting || setting.length > 4096) return null;
	try {
		return immutableAdmissionConfig(JSON.parse(setting));
	} catch {
		return null;
	}
}

/**
 * Track sends Retry-After in seconds on 429 and while a workspace move holds its source.
 * Only a finite value within the safe runtime bound is honored; anything larger or malformed
 * reads as no guidance at all rather than as a license to wait forever.
 */
function retryAfterMs(response: Response): number | null {
	const header = response.headers.get("retry-after");
	if (!header || !/^\d+$/.test(header)) return null;
	const ms = Number(header) * 1000;
	return Number.isFinite(ms) && ms <= RETRY_AFTER_MAX_MS ? ms : null;
}

function retryableStatus(status: number): boolean {
	return status === 408 || status === 429 || status >= 500;
}

/** Reads the body with a hard cap; oversize or truncated bodies are not evidence. */
async function readBoundedText(
	response: Response,
): Promise<{ kind: "ok"; text: string } | { kind: "oversize" } | { kind: "incomplete" }> {
	if (!response.body) return { kind: "incomplete" };
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	let complete = false;
	let oversize = false;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) {
				complete = true;
				break;
			}
			total += value.byteLength;
			if (total > ADMISSION_EVIDENCE_BYTES) {
				oversize = true;
				break;
			}
			chunks.push(value);
		}
		if (!complete) {
			await reader.cancel().catch(() => {});
			return oversize ? { kind: "oversize" } : { kind: "incomplete" };
		}
		const bytes = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return { kind: "ok", text: new TextDecoder().decode(bytes) };
	} catch {
		await reader.cancel().catch(() => {});
		return { kind: "incomplete" };
	}
}

function clockRefusal(
	evidenceAt: number,
	now: number,
): "stale_evidence" | "future_evidence" | null {
	// Future evidence is rejected outright, exactly as the durable claim store rejects it:
	// there is no skew tolerance anywhere in the chain.
	if (evidenceAt > now) return "future_evidence";
	if (now - evidenceAt > EVIDENCE_MAX_AGE_MS) return "stale_evidence";
	return null;
}

function projectPositive(
	wire: v.InferOutput<typeof positiveEnvelope>,
	config: DevinTrackAdmissionConfig,
): { evidence: DevinTrackAdmissionEvidence; reReadPins: DevinTrackAdmissionReReadPins } {
	// The ingest's owner fields are derived from the authenticated returned lane and binding —
	// already exact-matched against the per-call pins by the caller — never from the pins alone.
	// Its workspaceId is the trusted local Agents identity; the wire's Track identity was
	// exact-matched against the pinned Track workspace id and goes no further.
	const evidence: DevinTrackAdmissionEvidence = {
		authenticated: true,
		workspaceId: config.agentsWorkspaceId,
		lane: wire.lane,
		bindingId: wire.bindingId,
		ownerLane: wire.lane,
		ownerBindingId: wire.bindingId,
		taskKey: wire.taskKey,
		taskRevision: wire.taskRevision,
		trackTaskState: wire.trackTaskState,
		// The wire carries no approval boolean: admission being positive is what `ok: true`,
		// validated end to end here, means.
		trackApprovalPositive: true,
		evidenceAt: wire.evidenceAt,
		approvalExpiresAt: wire.approvalExpiresAt,
		holds: wire.holds,
	};
	const reReadPins: DevinTrackAdmissionReReadPins = {
		trackWorkspaceId: config.trackWorkspaceId,
		taskKey: wire.taskKey,
		registrationGeneration: wire.registrationGeneration,
		approvalId: wire.approvalId,
		approvalExpiresAt: wire.approvalExpiresAt,
		taskRevision: wire.taskRevision,
		evidenceAt: wire.evidenceAt,
	};
	return { evidence: Object.freeze(evidence), reReadPins: Object.freeze(reReadPins) };
}

/**
 * Reads the exact admission evidence once. The caller owns the decision of what to do with a
 * refusal or a retry; this adapter never retries, never follows a redirect and never treats
 * anything but the full validation chain as evidence. The clock is injected — production
 * passes `Date.now` — and read only after the I/O, so evidence aging in flight is measured
 * at the moment the answer exists, not when the request left.
 */
export async function readDevinTrackAdmission(
	input: unknown,
	config: DevinTrackAdmissionConfig | null,
	credential: string | undefined,
	clock: () => number,
	fetchImplementation: FetchLike = fetch,
): Promise<DevinTrackAdmissionReadOutcome> {
	const admission = immutableAdmissionConfig(config);
	if (!admission) return { kind: "refused", reason: "disabled" };
	if (!credential || credential !== credential.trim()) {
		return { kind: "refused", reason: "missing_credential" };
	}
	const parsed = v.safeParse(readInput, input);
	if (!parsed.success) return { kind: "refused", reason: "invalid_read" };
	const expected = parsed.output;

	let response: Response;
	try {
		response = await fetchImplementation(admission.admissionUrl, {
			method: "POST",
			headers: {
				accept: "application/json",
				authorization: `Bearer ${credential}`,
				"content-type": "application/json",
			},
			// Exactly the strict request JSON Track accepts: the workspace slug as a plain
			// string and the canonical task key. Nothing else — the server reads its own
			// lane, binding, generation, approval and revision; the client never asserts them.
			body: JSON.stringify({ workspace: admission.workspaceSlug, taskKey: admission.taskKey }),
			redirect: "manual",
			signal: AbortSignal.timeout(ADMISSION_READ_TIMEOUT_MS),
		});
	} catch {
		// A read consumes nothing, so a transport failure is simply worth another try later.
		return { kind: "retry", reason: "transport", retryAfterMs: null };
	}

	if (response.status >= 300 && response.status < 400) {
		await response.body?.cancel().catch(() => {});
		// The pinned URL is the contract: a redirect is never followed, even to the same host.
		return { kind: "refused", reason: "redirected" };
	}
	if (response.status !== 200) {
		const retryAfter = retryAfterMs(response);
		await response.body?.cancel().catch(() => {});
		return retryableStatus(response.status)
			? { kind: "retry", reason: "retryable_status", retryAfterMs: retryAfter }
			: { kind: "refused", reason: "unexpected_status" };
	}

	const type = response.headers.get("content-type") ?? "";
	if (!type.toLowerCase().startsWith("application/json")) {
		await response.body?.cancel().catch(() => {});
		return { kind: "refused", reason: "malformed_evidence" };
	}
	const body = await readBoundedText(response);
	await response.body?.cancel().catch(() => {});
	if (body.kind === "oversize") return { kind: "refused", reason: "oversize_evidence" };
	if (body.kind === "incomplete") {
		// The answer never finished arriving; nothing was consumed, so a later read is safe.
		return { kind: "retry", reason: "transport", retryAfterMs: null };
	}

	let document: unknown;
	try {
		document = JSON.parse(body.text);
	} catch {
		return { kind: "refused", reason: "malformed_evidence" };
	}
	if (typeof document !== "object" || document === null || Array.isArray(document)) {
		return { kind: "refused", reason: "malformed_evidence" };
	}

	// Every clock decision happens here, after the I/O, against the injected clock read now.
	const now = clock();
	if (!Number.isFinite(now)) return { kind: "refused", reason: "invalid_read" };

	// The `ok` discriminator selects the strict envelope before any field is trusted; neither
	// envelope is ever substituted for the other.
	const discriminator = (document as { ok?: unknown }).ok;
	if (discriminator === false) {
		const refusal = v.safeParse(refusalEnvelope, document);
		if (!refusal.success) return { kind: "refused", reason: "malformed_evidence" };
		const clockFailure = clockRefusal(refusal.output.evidenceAt, now);
		if (clockFailure) return { kind: "refused", reason: clockFailure };
		// The eight canonical codes pass verbatim; anything else becomes the fixed marker
		// rather than echoing free text or inventing a code the server never wrote.
		const reason = (TRACK_ADMISSION_REFUSALS as readonly string[]).includes(refusal.output.reason)
			? (refusal.output.reason as TrackAdmissionRefusal)
			: "refused";
		return { kind: "track_refused", reason, evidenceAt: refusal.output.evidenceAt };
	}
	if (discriminator !== true) return { kind: "refused", reason: "malformed_evidence" };

	const parsedWire = v.safeParse(positiveEnvelope, document);
	if (!parsedWire.success) return { kind: "refused", reason: "malformed_evidence" };
	const wire = parsedWire.output;

	if (wire.workspaceId !== admission.trackWorkspaceId || wire.taskKey !== admission.taskKey) {
		return { kind: "refused", reason: "identity_mismatch" };
	}
	if (wire.lane !== expected.lane) return { kind: "refused", reason: "lane_mismatch" };
	if (wire.bindingId !== expected.bindingId) return { kind: "refused", reason: "binding_mismatch" };
	if (wire.registrationGeneration !== expected.registrationGeneration) {
		return { kind: "refused", reason: "generation_mismatch" };
	}
	if (wire.approvalId !== expected.approvalId)
		return { kind: "refused", reason: "approval_mismatch" };
	if (wire.taskRevision !== expected.taskRevision)
		return { kind: "refused", reason: "revision_mismatch" };

	const clockFailure = clockRefusal(wire.evidenceAt, now);
	if (clockFailure) return { kind: "refused", reason: clockFailure };
	// Expiry is strict against both clocks: an approval already expired when the evidence was
	// made is as refused as one that expires before the answer arrives.
	if (wire.approvalExpiresAt <= now || wire.approvalExpiresAt <= wire.evidenceAt) {
		return { kind: "refused", reason: "approval_expired" };
	}
	if (wire.holds.length > 0) return { kind: "refused", reason: "held", holds: wire.holds };
	if (!admission.admittedStates.includes(wire.trackTaskState)) {
		return { kind: "refused", reason: "state_not_admitted" };
	}

	const { evidence, reReadPins } = projectPositive(wire, admission);
	return { kind: "positive", evidence, reReadPins };
}

/** The schemas this file reads with, for the test that reads them as zod did. */
export const trackAdmissionSchemas = {
	config: configSchema,
	readInput,
	positiveEnvelope,
	refusalEnvelope,
};
