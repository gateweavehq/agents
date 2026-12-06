import { and, asc, eq, lte, min } from "drizzle-orm";
import { z } from "zod";
import { devinWatchdogSessions } from "./db/schema";
import type { Db } from "./state";

export const DEVIN_WATCHDOG_POLL_MS = 60_000;
const DEVIN_WATCHDOG_LEASE_MS = 30_000;
const DEVIN_WATCHDOG_RETRY_MS = 5_000;
const DEVIN_WATCHDOG_MAX_RETRY_MS = 15 * 60_000;
const DEVIN_API = "https://api.devin.ai/v3";

const bindingId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const sessionId = z.string().regex(/^devin-[A-Za-z0-9][A-Za-z0-9-]{8,127}$/);
const binding = z.strictObject({ bindingId, sessionId });
const watchdogConfig = z.strictObject({
	workspaceId: z.string().min(1).max(128),
	orgId: z.string().regex(/^org-[A-Za-z0-9][A-Za-z0-9-]{8,127}$/),
	sessions: z.array(binding).length(2),
});

export type DevinWatchdogBinding = z.infer<typeof binding>;
export type DevinWatchdogConfig = z.infer<typeof watchdogConfig>;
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
		const parsed = watchdogConfig.safeParse(JSON.parse(setting));
		if (!parsed.success) return null;
		const bindings = new Set<string>();
		const sessions = new Set<string>();
		for (const row of parsed.data.sessions) {
			if (bindings.has(row.bindingId) || sessions.has(row.sessionId)) return null;
			bindings.add(row.bindingId);
			sessions.add(row.sessionId);
		}
		return parsed.data;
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

const message = z.looseObject({
	event_id: z.unknown().optional(),
	message: z.unknown().optional(),
	source: z.unknown().optional(),
});
const sessionDetails = z.looseObject({
	status: z.unknown().optional(),
	status_detail: z.unknown().optional(),
});
const readback = z.looseObject({
	session: sessionDetails,
	messages: z.array(message).optional(),
});
export type DevinSessionReadback = z.infer<typeof readback>;

const ACTIVE_STATUSES = new Set(["new", "claimed", "running", "resuming"]);
const WAITING_DETAILS = new Set(["waiting_for_user", "inactivity"]);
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
const episodeKeySchema = z.string().min(1).max(180);

function latestReady(messages: z.infer<typeof message>[] | undefined) {
	for (const row of [...(messages ?? [])].reverse()) {
		if (typeof row.message !== "string") continue;
		// Only the latest textual state may qualify. A newer ordinary message makes an older READY stale.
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
		return { handoffKey, evidenceId: row.event_id };
	}
	return null;
}

export type DevinWatchdogObservation =
	| { state: "working" | "blocked" | "terminal" | "unknown" }
	| { state: "waiting"; handoffKey: string; evidenceId: string; episodeKey: string };

/** Classifies one v3 readback deterministically; no model and no session transcript is retained. */
export function observeDevinSession(
	readbackInput: unknown,
	binding: DevinWatchdogBinding,
): DevinWatchdogObservation {
	const parsed = readback.safeParse(readbackInput);
	if (!parsed.success) return { state: "unknown" };
	const status = parsed.data.session.status;
	const detail = parsed.data.session.status_detail;
	if (detail === "working") return { state: "working" };
	if (
		(typeof status === "string" && TERMINAL_STATUSES.has(status)) ||
		(typeof detail === "string" && TERMINAL_DETAILS.has(detail))
	)
		return { state: "terminal" };
	if (typeof detail === "string" && BLOCKED_DETAILS.has(detail)) return { state: "blocked" };
	const waiting =
		(typeof detail === "string" && WAITING_DETAILS.has(detail)) || status === "suspended";
	if (waiting) {
		const ready = latestReady(parsed.data.messages);
		if (ready) {
			const episodeKey = `${binding.bindingId}:${ready.handoffKey}:${ready.evidenceId}`;
			if (episodeKeySchema.safeParse(episodeKey).success) {
				return { state: "waiting", ...ready, episodeKey };
			}
		}
		return { state: "blocked" };
	}
	if (typeof status === "string" && ACTIVE_STATUSES.has(status)) return { state: "working" };
	return { state: "unknown" };
}

export type DevinWatchdogOutcome =
	| { kind: "observed"; observation: DevinWatchdogObservation }
	| { kind: "failure"; error: string };

/** Observes exactly the configured pins. Provider failures are outcome data, never thrown ids. */
export async function observeDevinSessions(
	config: DevinWatchdogConfig,
	readSession: (binding: DevinWatchdogBinding) => Promise<unknown>,
): Promise<Map<string, DevinWatchdogOutcome>> {
	const entries: [string, DevinWatchdogOutcome][] = await Promise.all(
		config.sessions.map(async (session) => {
			try {
				return [
					session.bindingId,
					{
						kind: "observed" as const,
						observation: observeDevinSession(await readSession(session), session),
					},
				] as const;
			} catch {
				return [
					session.bindingId,
					{ kind: "failure" as const, error: "provider read failed" },
				] as const;
			}
		}),
	);
	return new Map(entries);
}

/** The server-only v3 provider reader. It deliberately omits ids and response bodies from errors. */
export async function readDevinSession(
	binding: DevinWatchdogBinding,
	token: string,
	orgId: string,
): Promise<unknown> {
	const base = `${DEVIN_API}/organizations/${encodeURIComponent(orgId)}/sessions/${encodeURIComponent(binding.sessionId)}`;
	const readJson = async (url: string): Promise<unknown> => {
		const response = await fetch(url, {
			headers: { authorization: `Bearer ${token}`, accept: "application/json" },
			redirect: "manual",
			signal: AbortSignal.timeout(5_000),
		});
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			throw new Error("Devin session read failed");
		}
		try {
			return await response.json();
		} catch {
			throw new Error("Devin session read failed");
		}
	};
	const session = await readJson(base);
	const messages: unknown[] = [];
	let after: string | null = null;
	for (let page = 0; page < 10; page++) {
		const url = new URL(`${base}/messages`);
		url.searchParams.set("first", "200");
		if (after) url.searchParams.set("after", after);
		const chunk = z
			.looseObject({
				items: z.array(z.unknown()),
				end_cursor: z.unknown().optional(),
				has_next_page: z.unknown().optional(),
			})
			.safeParse(await readJson(url.toString()));
		if (!chunk.success) throw new Error("Devin session read failed");
		messages.push(...chunk.data.items);
		if (chunk.data.has_next_page !== true) return { session, messages };
		if (typeof chunk.data.end_cursor !== "string" || chunk.data.end_cursor.length === 0) {
			throw new Error("Devin session read failed");
		}
		after = chunk.data.end_cursor;
	}
	throw new Error("Devin session read failed");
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
		.select({ bindingId: devinWatchdogSessions.bindingId })
		.from(devinWatchdogSessions)
		.all();
	for (const row of rows) {
		if (configured.has(row.bindingId)) continue;
		db.update(devinWatchdogSessions)
			.set({ nextPollAt: null, leaseId: null, lastError: "unconfigured", updatedAt: now })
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
				lastError: null,
				handoffKey: waiting?.handoffKey ?? null,
				evidenceId: waiting?.evidenceId ?? null,
				episodeKey: waiting?.episodeKey ?? null,
			})
			.where(current)
			.returning({ bindingId: devinWatchdogSessions.bindingId })
			.get() !== undefined
	);
}
