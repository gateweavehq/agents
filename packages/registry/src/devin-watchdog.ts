import {
	array,
	length,
	looseObject,
	matching,
	maxLength,
	minLength,
	pipe,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import { and, asc, eq, lte, min } from "drizzle-orm";
import * as v from "valibot";
import { devinWatchdogSessions } from "./db/schema";
import type { Db } from "./state";

export const DEVIN_WATCHDOG_POLL_MS = 60_000;
export const DEVIN_WATCHDOG_MESSAGE_PAGES_PER_POLL = 2;
const DEVIN_WATCHDOG_LEASE_MS = 30_000;
const DEVIN_WATCHDOG_RETRY_MS = 5_000;
const DEVIN_WATCHDOG_MAX_RETRY_MS = 15 * 60_000;
const DEVIN_API = "https://api.devin.ai/v3";

const bindingId = pipe(string(), matching(/^[a-z][a-z0-9-]{0,31}$/));
const sessionId = pipe(string(), matching(/^devin-[A-Za-z0-9][A-Za-z0-9-]{8,127}$/));
const binding = strictObject({ bindingId, sessionId });
const watchdogConfig = strictObject({
	workspaceId: pipe(string(), minLength(1), maxLength(128)),
	orgId: pipe(string(), matching(/^org-[A-Za-z0-9][A-Za-z0-9-]{8,127}$/)),
	sessions: pipe(array(binding), length(2)),
});

export type DevinWatchdogBinding = v.InferOutput<typeof binding>;
export type DevinWatchdogConfig = v.InferOutput<typeof watchdogConfig>;
export type PendingDevinWatchdog = typeof devinWatchdogSessions.$inferSelect;

export interface DevinWatchdogEnv {
	AGENTS_DEMO?: string;
	AGENTS_DEVIN_WATCHDOG?: string;
	AGENTS_DEVIN_WATCHDOG_TOKEN?: string;
}

/**
 * Reads the private two-session pilot configuration. The JSON itself is a deployment secret:
 * session ids stay in memory for the provider read and are never persisted or logged.
 */
export function readDevinWatchdogConfig(setting: string | undefined): DevinWatchdogConfig | null {
	if (!setting || setting.length > 2048) return null;
	try {
		const parsed = v.safeParse(watchdogConfig, JSON.parse(setting));
		if (!parsed.success) return null;
		const bindings = new Set<string>();
		const sessions = new Set<string>();
		for (const row of parsed.output.sessions) {
			if (bindings.has(row.bindingId) || sessions.has(row.sessionId)) return null;
			bindings.add(row.bindingId);
			sessions.add(row.sessionId);
		}
		return parsed.output;
	} catch {
		return null;
	}
}

/** The deployment-wide secret applies only to its pinned workspace registry, never to the public demo. */
export function devinWatchdogConfigFor(
	env: DevinWatchdogEnv,
	workspaceId: string | undefined,
): DevinWatchdogConfig | null {
	if (env.AGENTS_DEMO === "1") return null;
	const config = readDevinWatchdogConfig(env.AGENTS_DEVIN_WATCHDOG);
	return workspaceId && config?.workspaceId === workspaceId ? config : null;
}

/** A pinned configuration without its provider token is inactive: nothing is scheduled or polled. */
export function devinWatchdogActiveConfigFor(
	env: DevinWatchdogEnv,
	workspaceId: string | undefined,
): DevinWatchdogConfig | null {
	if (!env.AGENTS_DEVIN_WATCHDOG_TOKEN) return null;
	return devinWatchdogConfigFor(env, workspaceId);
}

/** Anything, or nothing: Devin's answers are read field by field after this. */
const anything = v.optional(v.unknown());
const message = looseObject({ event_id: anything, message: anything, source: anything });
const sessionDetails = looseObject({ status: anything, status_detail: anything });
const messagePage = looseObject({
	items: pipe(array(message), maxLength(200)),
	end_cursor: anything,
	has_next_page: anything,
});

export interface DevinMessagePage {
	items: v.InferOutput<typeof message>[];
	endCursor: string | null;
	hasNextPage: boolean;
}

export interface DevinWatchdogScanState {
	messageCursor: string | null;
	messageScanComplete: boolean;
	scanHandoffKey: string | null;
	scanEvidenceId: string | null;
	scanRevokedEvidenceId: string | null;
}

export interface DevinWatchdogScanResult extends DevinWatchdogScanState {
	pagesRead: number;
	itemsRead: number;
	error?: string;
}

export interface DevinWatchdogLaneReadback {
	alias: string;
	state: PendingDevinWatchdog["state"];
	lastPollAt: number | null;
	lastOutcome: "pending" | "observed" | "degraded" | "retry_scheduled" | "disabled";
	nextPollAt: number | null;
}

/** The redacted operator readback: lane aliases and scheduling state, never provider ids or cursors. */
export function readDevinWatchdogLanes(
	db: Db,
	config: DevinWatchdogConfig,
	active = true,
): DevinWatchdogLaneReadback[] {
	return config.sessions.map(({ bindingId: alias }) => {
		const row = db
			.select({
				state: devinWatchdogSessions.state,
				nextPollAt: devinWatchdogSessions.nextPollAt,
				lastPollAt: devinWatchdogSessions.lastPollAt,
				lastPollOutcome: devinWatchdogSessions.lastPollOutcome,
			})
			.from(devinWatchdogSessions)
			.where(eq(devinWatchdogSessions.bindingId, alias))
			.get();
		const lastOutcome =
			row?.lastPollOutcome ??
			(!active
				? "disabled"
				: !row || row.state === "pending"
					? "pending"
					: row.state === "unavailable" && row.nextPollAt === null
						? "disabled"
						: "pending");
		return {
			alias,
			state: row?.state ?? "pending",
			lastPollAt: row?.lastPollAt ?? null,
			lastOutcome,
			nextPollAt: row?.nextPollAt ?? null,
		};
	});
}

const ACTIVE_STATUSES = new Set(["new", "claimed", "running", "resuming"]);
const BLOCKED_DETAILS = new Set(["waiting_for_approval", "user_request"]);
const TERMINAL_STATUSES = new Set(["exit", "error"]);
const TERMINAL_DETAILS = new Set([
	"finished",
	"usage_limit_exceeded",
	"out_of_credits",
	"out_of_quota",
	"no_quota_allocation",
	"payment_declined",
	"org_usage_limit_exceeded",
	"user_usage_limit_exceeded",
	"total_session_limit_exceeded",
	"contract_expired",
	"error",
]);
const HANDOFF = /^GW-HANDOFF (READY|BLOCKED) ([a-z0-9][a-z0-9-]{0,79})\s*$/m;
const episodeKeySchema = pipe(string(), minLength(1), maxLength(180));

export type DevinSessionAssessment =
	{ state: "working" | "terminal" | "blocked" | "unknown" } | { state: "waiting-candidate" };

/** Classifies current v3 session details without reading or retaining messages. */
export function classifyDevinSessionDetails(detailsInput: unknown): DevinSessionAssessment {
	const parsed = v.safeParse(sessionDetails, detailsInput);
	if (!parsed.success) return { state: "unknown" };
	const status = parsed.output.status;
	const detail = parsed.output.status_detail;
	if (
		(typeof status === "string" && TERMINAL_STATUSES.has(status)) ||
		(typeof detail === "string" && TERMINAL_DETAILS.has(detail))
	)
		return { state: "terminal" };
	if (detail === "working") return { state: "working" };
	if (typeof detail === "string" && BLOCKED_DETAILS.has(detail)) return { state: "blocked" };
	const waiting =
		(status === "running" && detail === "waiting_for_user") ||
		(status === "suspended" && detail === "inactivity");
	if (waiting) return { state: "waiting-candidate" };
	if (typeof status === "string" && ACTIVE_STATUSES.has(status)) return { state: "working" };
	return { state: "unknown" };
}

function emptyScanState(): DevinWatchdogScanState {
	return {
		messageCursor: null,
		messageScanComplete: false,
		scanHandoffKey: null,
		scanEvidenceId: null,
		scanRevokedEvidenceId: null,
	};
}

export function devinWatchdogScanState(row: PendingDevinWatchdog): DevinWatchdogScanState {
	return {
		messageCursor: row.messageCursor,
		messageScanComplete: row.messageScanComplete,
		scanHandoffKey: row.scanHandoffKey,
		scanEvidenceId: row.scanEvidenceId,
		scanRevokedEvidenceId: row.scanRevokedEvidenceId,
	};
}

function readyEvidence(
	row: v.InferOutput<typeof message>,
	binding: DevinWatchdogBinding,
): { handoffKey: string; evidenceId: string } | null {
	if (typeof row.message !== "string") return null;
	const found = HANDOFF.exec(row.message);
	if (!found) return null;
	const handoffKey = found[2];
	if (
		found[1] !== "READY" ||
		row.source !== "devin" ||
		!handoffKey ||
		typeof row.event_id !== "string" ||
		row.event_id.length > 128
	)
		return null;
	const episodeKey = `${binding.bindingId}:${handoffKey}:${row.event_id}`;
	return v.safeParse(episodeKeySchema, episodeKey).success
		? { handoffKey, evidenceId: row.event_id }
		: null;
}

/**
 * Advances the chronological v3 cursor by a bounded number of pages. Only the latest textual
 * classification is kept; an incomplete catch-up is never enough evidence for READY.
 */
export async function catchUpDevinMessages(
	scanInput: DevinWatchdogScanState | null,
	binding: DevinWatchdogBinding,
	readPage: (after: string | null) => Promise<DevinMessagePage>,
	maxPages = DEVIN_WATCHDOG_MESSAGE_PAGES_PER_POLL,
): Promise<DevinWatchdogScanResult> {
	const scan = scanInput ?? emptyScanState();
	const initialEvidenceId = scan.scanHandoffKey && scan.scanEvidenceId ? scan.scanEvidenceId : null;
	let cursor = scan.messageCursor;
	let latestReady =
		scan.scanHandoffKey && scan.scanEvidenceId
			? { handoffKey: scan.scanHandoffKey, evidenceId: scan.scanEvidenceId }
			: null;
	const revokedEvidenceId = scan.scanRevokedEvidenceId;
	let complete = scan.messageScanComplete;
	let pagesRead = 0;
	let itemsRead = 0;

	const progress = (error?: string): DevinWatchdogScanResult => ({
		messageCursor: cursor,
		messageScanComplete: error ? false : complete,
		scanHandoffKey: latestReady?.handoffKey ?? null,
		scanEvidenceId: latestReady?.evidenceId ?? null,
		scanRevokedEvidenceId:
			initialEvidenceId && latestReady?.evidenceId !== initialEvidenceId
				? initialEvidenceId
				: revokedEvidenceId,
		pagesRead,
		itemsRead,
		...(error ? { error } : {}),
	});

	while (pagesRead < maxPages) {
		let page: DevinMessagePage;
		try {
			page = await readPage(cursor);
		} catch {
			return progress("Devin message scan failed");
		}
		pagesRead += 1;
		itemsRead += page.items.length;
		for (const row of page.items) {
			const evidence = readyEvidence(row, binding);
			latestReady = evidence?.evidenceId === revokedEvidenceId ? null : evidence;
		}

		const previous = cursor;
		if (
			typeof page.endCursor === "string" &&
			page.endCursor.length > 0 &&
			page.endCursor !== cursor
		) {
			cursor = page.endCursor;
		}
		if (!page.hasNextPage) {
			complete = true;
			return progress();
		}
		complete = false;
		if (page.items.length === 0 || cursor === previous) {
			return progress("Devin message scan did not advance");
		}
	}

	return progress();
}

export type DevinWatchdogObservation =
	| { state: "working" | "blocked" | "waiting_no_ready" | "terminal" | "unknown" }
	| { state: "waiting"; handoffKey: string; evidenceId: string; episodeKey: string };

/** Turns a completed scan into the only dispatchable observation; anything unverified is no-ready. */
export function observationForDevinScan(
	assessment: DevinSessionAssessment,
	scan: DevinWatchdogScanState,
	binding: DevinWatchdogBinding,
): DevinWatchdogObservation {
	if (assessment.state !== "waiting-candidate") return { state: assessment.state };
	if (scan.messageScanComplete && scan.scanHandoffKey && scan.scanEvidenceId) {
		const episodeKey = `${binding.bindingId}:${scan.scanHandoffKey}:${scan.scanEvidenceId}`;
		if (v.safeParse(episodeKeySchema, episodeKey).success) {
			return {
				state: "waiting",
				handoffKey: scan.scanHandoffKey,
				evidenceId: scan.scanEvidenceId,
				episodeKey,
			};
		}
	}
	return { state: "waiting_no_ready" };
}

function scanWithoutApproval(scanInput: DevinWatchdogScanState | null): DevinWatchdogScanState {
	const scan = scanInput ?? emptyScanState();
	return {
		messageCursor: scan.messageCursor,
		messageScanComplete: scan.messageScanComplete,
		scanHandoffKey: null,
		scanEvidenceId: null,
		scanRevokedEvidenceId: scan.scanEvidenceId ?? scan.scanRevokedEvidenceId,
	};
}

export interface DevinWatchdogPoll {
	observation: DevinWatchdogObservation;
	scan?: DevinWatchdogScanState;
	error?: string;
}

/** Reads session state first and touches message history only for a waiting candidate. */
export async function observeDevinWorker(
	binding: DevinWatchdogBinding,
	scan: DevinWatchdogScanState | null,
	readDetails: (binding: DevinWatchdogBinding) => Promise<unknown>,
	readMessages: (after: string | null) => Promise<DevinMessagePage>,
): Promise<DevinWatchdogPoll> {
	const assessment = classifyDevinSessionDetails(await readDetails(binding));
	if (assessment.state !== "waiting-candidate") {
		return { observation: { state: assessment.state }, scan: scanWithoutApproval(scan) };
	}
	const caughtUp = await catchUpDevinMessages(scan, binding, readMessages);
	const scanUpdate: DevinWatchdogScanState = {
		messageCursor: caughtUp.messageCursor,
		messageScanComplete: caughtUp.messageScanComplete,
		scanHandoffKey: caughtUp.scanHandoffKey,
		scanEvidenceId: caughtUp.scanEvidenceId,
		scanRevokedEvidenceId: caughtUp.scanRevokedEvidenceId,
	};
	return {
		observation: observationForDevinScan(assessment, scanUpdate, binding),
		scan: scanUpdate,
		...(caughtUp.error ? { error: caughtUp.error } : {}),
	};
}

export type DevinWatchdogOutcome =
	| {
			kind: "observed";
			observation: DevinWatchdogObservation;
			scan?: DevinWatchdogScanState;
			error?: string;
	  }
	| { kind: "failure"; error: string }
	| { kind: "disabled"; error: string };

/** Devin did not take this server's token, or knows no such organization or session. */
export class DevinRefused extends Error {
	override name = "DevinRefused";
}

async function readDevinJson(url: string, token: string): Promise<unknown> {
	const response = await fetch(url, {
		headers: { authorization: `Bearer ${token}`, accept: "application/json" },
		redirect: "manual",
		signal: AbortSignal.timeout(5_000),
	});
	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		if ([401, 403, 404].includes(response.status)) {
			throw new DevinRefused("Devin session read failed");
		}
		throw new Error("Devin session read failed");
	}
	try {
		return await response.json();
	} catch {
		throw new Error("Devin session read failed");
	}
}

function devinSessionUrl(binding: DevinWatchdogBinding, orgId: string): string {
	return `${DEVIN_API}/organizations/${encodeURIComponent(orgId)}/sessions/${encodeURIComponent(binding.sessionId)}`;
}

/** The server-only v3 Get Session read. It deliberately omits ids and response bodies from errors. */
export async function readDevinSessionDetails(
	binding: DevinWatchdogBinding,
	token: string,
	orgId: string,
): Promise<unknown> {
	return readDevinJson(devinSessionUrl(binding, orgId), token);
}

/** The server-only v3 List Session Messages read. It deliberately omits ids and response bodies from errors. */
export async function readDevinSessionMessagesPage(
	binding: DevinWatchdogBinding,
	token: string,
	orgId: string,
	after: string | null,
): Promise<DevinMessagePage> {
	const url = new URL(`${devinSessionUrl(binding, orgId)}/messages`);
	url.searchParams.set("first", "200");
	if (after) url.searchParams.set("after", after);
	const parsed = v.safeParse(messagePage, await readDevinJson(url.toString(), token));
	if (!parsed.success || typeof parsed.output.has_next_page !== "boolean") {
		throw new Error("Devin session read failed");
	}
	if (
		parsed.output.end_cursor !== undefined &&
		parsed.output.end_cursor !== null &&
		(typeof parsed.output.end_cursor !== "string" || parsed.output.end_cursor.length > 512)
	) {
		throw new Error("Devin session read failed");
	}
	return {
		items: parsed.output.items,
		endCursor: typeof parsed.output.end_cursor === "string" ? parsed.output.end_cursor : null,
		hasNextPage: parsed.output.has_next_page,
	};
}

/** Reconciles configured pins without persisting their session ids. */
export function reconcileDevinWatchdogBindings(
	db: Db,
	config: DevinWatchdogConfig | null,
	now: number,
): void {
	const configured = new Set(config?.sessions.map(({ bindingId: id }) => id) ?? []);
	for (const session of config?.sessions ?? []) {
		const existing = db
			.select({
				bindingId: devinWatchdogSessions.bindingId,
				nextPollAt: devinWatchdogSessions.nextPollAt,
			})
			.from(devinWatchdogSessions)
			.where(eq(devinWatchdogSessions.bindingId, session.bindingId))
			.get();
		if (existing) {
			if (existing.nextPollAt === null) {
				db.update(devinWatchdogSessions)
					.set({ nextPollAt: now, leaseId: null, lastError: null, updatedAt: now })
					.where(eq(devinWatchdogSessions.bindingId, session.bindingId))
					.run();
			}
			continue;
		}
		db.insert(devinWatchdogSessions)
			.values({
				bindingId: session.bindingId,
				state: "pending",
				nextPollAt: now,
				attempts: 0,
				createdAt: now,
				updatedAt: now,
			})
			.run();
	}
	const rows = db
		.select({
			bindingId: devinWatchdogSessions.bindingId,
			scanEvidenceId: devinWatchdogSessions.scanEvidenceId,
			scanRevokedEvidenceId: devinWatchdogSessions.scanRevokedEvidenceId,
		})
		.from(devinWatchdogSessions)
		.all();
	for (const row of rows) {
		if (configured.has(row.bindingId)) continue;
		db.update(devinWatchdogSessions)
			.set({
				state: "unavailable",
				nextPollAt: null,
				leaseId: null,
				lastError: "unconfigured",
				handoffKey: null,
				evidenceId: null,
				episodeKey: null,
				scanHandoffKey: null,
				scanEvidenceId: null,
				scanRevokedEvidenceId: row.scanEvidenceId ?? row.scanRevokedEvidenceId,
				updatedAt: now,
			})
			.where(eq(devinWatchdogSessions.bindingId, row.bindingId))
			.run();
	}
}

export function nextDevinWatchdogAt(db: Db): number | null {
	return (
		db
			.select({ at: min(devinWatchdogSessions.nextPollAt) })
			.from(devinWatchdogSessions)
			.get()?.at ?? null
	);
}

/** Reserves due observations before I/O; an expired lease becomes due again after a restart. */
export function claimDueDevinWatchdogs(db: Db, now: number): PendingDevinWatchdog[] {
	const due = db
		.select()
		.from(devinWatchdogSessions)
		.where(lte(devinWatchdogSessions.nextPollAt, now))
		.orderBy(asc(devinWatchdogSessions.nextPollAt))
		.limit(2)
		.all();
	return due.map((row) => {
		const claim = { leaseId: crypto.randomUUID(), nextPollAt: now + DEVIN_WATCHDOG_LEASE_MS };
		db.update(devinWatchdogSessions)
			.set(claim)
			.where(eq(devinWatchdogSessions.bindingId, row.bindingId))
			.run();
		return { ...row, ...claim };
	});
}

/** Settles only the same lease. Failure never clears a prior episode; it makes the row ineligible. */
export function settleDevinWatchdog(
	db: Db,
	claim: PendingDevinWatchdog,
	outcome: DevinWatchdogOutcome,
	now: number,
): boolean {
	const current = and(
		eq(devinWatchdogSessions.bindingId, claim.bindingId),
		eq(devinWatchdogSessions.leaseId, claim.leaseId ?? ""),
	);
	const base = { leaseId: null, updatedAt: now };
	if (outcome.kind === "disabled") {
		return (
			db
				.update(devinWatchdogSessions)
				.set({
					...base,
					state: "unavailable",
					nextPollAt: null,
					lastError: outcome.error,
					handoffKey: null,
					evidenceId: null,
					episodeKey: null,
					scanHandoffKey: null,
					scanEvidenceId: null,
					scanRevokedEvidenceId: claim.scanEvidenceId ?? claim.scanRevokedEvidenceId,
				})
				.where(current)
				.returning({ bindingId: devinWatchdogSessions.bindingId })
				.get() !== undefined
		);
	}
	if (outcome.kind === "failure") {
		const attempts = claim.attempts + 1;
		const delay = Math.min(
			DEVIN_WATCHDOG_MAX_RETRY_MS,
			DEVIN_WATCHDOG_RETRY_MS * 2 ** Math.min(claim.attempts, 8),
		);
		return (
			db
				.update(devinWatchdogSessions)
				.set({
					...base,
					state: "unavailable",
					attempts,
					nextPollAt: now + delay,
					lastPollAt: now,
					lastPollOutcome: "retry_scheduled",
					lastError: outcome.error,
				})
				.where(current)
				.returning({ bindingId: devinWatchdogSessions.bindingId })
				.get() !== undefined
		);
	}
	const { observation } = outcome;
	const waiting = observation.state === "waiting" ? observation : null;
	return (
		db
			.update(devinWatchdogSessions)
			.set({
				...base,
				state: observation.state,
				attempts: 0,
				nextPollAt: now + DEVIN_WATCHDOG_POLL_MS,
				lastObservedAt: now,
				lastPollAt: now,
				lastPollOutcome: outcome.error ? "degraded" : "observed",
				lastError: outcome.error ?? null,
				handoffKey: waiting?.handoffKey ?? null,
				evidenceId: waiting?.evidenceId ?? null,
				episodeKey: waiting?.episodeKey ?? null,
				...(outcome.scan ?? {}),
			})
			.where(current)
			.returning({ bindingId: devinWatchdogSessions.bindingId })
			.get() !== undefined
	);
}

/** The schemas this file reads with, for the test that reads them as zod did. */
export const devinWatchdogSchemas = {
	watchdogConfig,
	messagePage,
	sessionDetails,
	episodeKey: episodeKeySchema,
};
