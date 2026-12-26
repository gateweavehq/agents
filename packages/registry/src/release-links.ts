import { type ReleasePilotScope, releasePilotScope } from "@gateweave/agents-model";
import {
	matching,
	maxLength,
	picklist,
	pipe,
	strictObject,
	string,
	zodParse,
} from "@gateweave/agents-model/schema";
import { and, eq, gt, isNotNull, lte } from "drizzle-orm";
import * as v from "valibot";
import { releaseLinks, type releaseReceipts } from "./db/schema";
import type { Db } from "./state";
import { releaseFixtureTag, releaseReservation, triggerRow } from "./triggers";

export const AGENTS_STAGING = "https://agents-staging.gateweave.com";
const TRACK_INGEST = "https://track-staging.gateweave.com/api/flows-pilot/ingest";
const LEASE_MS = 30_000;
const RECHECK_MS = 5 * 60_000;
const MAX_RETRY_MS = 60 * 60_000;
const RECEIPT_BYTES = 256;
const BODY_BYTES = 2048;

const opaque = (most: number) =>
	pipe(string(), matching(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/), maxLength(most));
const fixture = strictObject({
	tag: releaseFixtureTag,
	sourceId: opaque(64),
	secretSlot: picklist(["a", "b"]),
});
const mapping = v.strictTuple([fixture, fixture]);
const payload = strictObject({
	kind: v.literal("release_link"),
	releaseKey: pipe(string(), maxLength(200), matching(/^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/)),
	agentsWorkspaceId: opaque(128),
	agentsRunId: opaque(128),
	flowRevision: opaque(128),
	signedSourceDigest: pipe(string(), matching(/^[0-9a-f]{64}$/)),
});
const receipt = strictObject({ ok: v.literal(true) });

/** What release links read, for the test that reads it as zod did. */
export const releaseLinkReaders = { opaque: opaque(128), mapping, payload, receipt };

export interface ReleaseLinkEnv {
	BETTER_AUTH_URL?: string;
	AGENTS_DEMO?: string;
	AGENTS_RELEASE_PILOT?: string;
	AGENTS_RELEASE_PILOT_SCRIPTED?: string;
	AGENTS_RELEASE_LINKS?: string;
	AGENTS_RELEASE_LINK_KEY_A?: string;
	AGENTS_RELEASE_LINK_KEY_B?: string;
}

type Fixture = v.InferOutput<typeof fixture>;
type Settings = { scope: ReleasePilotScope; fixtures: Fixture[] };
type Receipt = typeof releaseReceipts.$inferSelect;
export type PendingReleaseLink = typeof releaseLinks.$inferSelect;

export function readReleaseScope(setting: string | undefined): ReleasePilotScope | null {
	try {
		return v.parse(releasePilotScope, JSON.parse(setting ?? "null"));
	} catch {
		return null;
	}
}

export function sameReleaseScope(a: ReleasePilotScope, b: ReleasePilotScope): boolean {
	return (
		a.workspaceId === b.workspaceId &&
		a.triggerId === b.triggerId &&
		a.repository === b.repository &&
		a.flowRevision === b.flowRevision
	);
}

export function releaseStagingConfigured(env: ReleaseLinkEnv): boolean {
	const raw = env.BETTER_AUTH_URL;
	// Check the raw URL before parsing can erase a path, delimiter, or empty credentials.
	if (!raw || raw.trim() !== raw || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(raw)) return false;
	try {
		return new URL(raw).origin === AGENTS_STAGING;
	} catch {
		return false;
	}
}

/** The private flag can restrict its named target or the ordinary pilot's pinned target. */
export function scriptedReleaseMode(
	env: ReleaseLinkEnv,
	pilot: ReleasePilotScope | null,
	workspaceId: string | undefined,
	triggerId: string,
): "ordinary" | "scripted" | "refused" {
	if (env.AGENTS_RELEASE_PILOT_SCRIPTED === undefined) return "ordinary";
	const scripted = readReleaseScope(env.AGENTS_RELEASE_PILOT_SCRIPTED);
	const targets = (scope: ReleasePilotScope | null) =>
		scope?.workspaceId === workspaceId && scope?.triggerId === triggerId;
	if (!targets(pilot) && !targets(scripted)) return "ordinary";
	return pilot &&
		scripted &&
		sameReleaseScope(pilot, scripted) &&
		releaseStagingConfigured(env) &&
		env.AGENTS_DEMO !== "1"
		? "scripted"
		: "refused";
}

export function releaseLinkSettings(
	env: ReleaseLinkEnv,
	scope: ReleasePilotScope | null,
): Settings | null {
	const raw = env.AGENTS_RELEASE_LINKS;
	if (
		!releaseStagingConfigured(env) ||
		env.AGENTS_DEMO === "1" ||
		!scope ||
		!v.is(opaque(128), scope.workspaceId) ||
		!v.is(opaque(128), scope.flowRevision) ||
		!raw ||
		raw.length > 2048
	)
		return null;
	try {
		const [a, b] = zodParse(mapping, JSON.parse(raw));
		if (a.tag === b.tag || a.sourceId === b.sourceId || a.secretSlot === b.secretSlot) return null;
		return { scope, fixtures: [a, b] };
	} catch {
		return null;
	}
}

function releaseLinkKey(repository: string, tag: string): string {
	return `release:${repository}@${tag}:linkedin`;
}

export function mappedRelease(settings: Settings, workspaceId: string, releaseKey: string) {
	if (settings.scope.workspaceId !== workspaceId) return undefined;
	return settings.fixtures.find(
		({ tag }) => releaseLinkKey(settings.scope.repository, tag) === releaseKey,
	);
}

function linkBody(workspaceId: string, release: Receipt, runId: string) {
	const parsed = v.safeParse(payload, {
		kind: "release_link",
		releaseKey: releaseLinkKey(release.repository, release.version),
		agentsWorkspaceId: workspaceId,
		agentsRunId: runId,
		flowRevision: release.flowRevision,
		signedSourceDigest: release.sourceDigest,
	});
	if (!parsed.success) return null;
	const body = JSON.stringify(parsed.output);
	return new TextEncoder().encode(body).length <= BODY_BYTES ? body : null;
}

export function queueReleaseLink(
	db: Db,
	settings: Settings,
	workspaceId: string,
	release: Receipt,
	runId: string,
	now: number,
): void {
	const releaseKey = releaseLinkKey(release.repository, release.version);
	const target = mappedRelease(settings, workspaceId, releaseKey);
	if (!target || !matchesScope(settings, release)) return;
	const body = linkBody(workspaceId, release, runId);
	if (!body) return;
	db.insert(releaseLinks)
		.values({
			releaseKey,
			workspaceId,
			triggerId: release.triggerId,
			deliveryId: release.deliveryId,
			version: release.version,
			sourceId: target.sourceId,
			secretSlot: target.secretSlot,
			body,
			nextAt: now,
		})
		.run();
}

function matchesScope({ scope }: Settings, release: Receipt): boolean {
	return (
		scope.triggerId === release.triggerId &&
		scope.repository === release.repository &&
		scope.flowRevision === release.flowRevision
	);
}

/** The permanent receipt owns this exact payload, even after the run ends. */
export function ownsReleaseLink(
	db: Db,
	settings: Settings | null,
	workspaceId: string,
	link: PendingReleaseLink,
): boolean {
	if (!settings || link.workspaceId !== workspaceId) return false;
	const target = mappedRelease(settings, workspaceId, link.releaseKey);
	if (
		target?.tag !== link.version ||
		target.sourceId !== link.sourceId ||
		target.secretSlot !== link.secretSlot
	)
		return false;
	const release = releaseReservation(db, link.triggerId, link.deliveryId);
	return (
		!!release?.runId &&
		matchesScope(settings, release) &&
		release.version === link.version &&
		!!triggerRow(db, link.triggerId) &&
		linkBody(workspaceId, release, release.runId) === link.body
	);
}

export function releaseLinkOf(db: Db, releaseKey: string) {
	return db.select().from(releaseLinks).where(eq(releaseLinks.releaseKey, releaseKey)).get();
}

export function nextReleaseLinkAt(db: Db): number | null {
	return (
		db
			.select({ at: releaseLinks.nextAt })
			.from(releaseLinks)
			.where(isNotNull(releaseLinks.nextAt))
			.orderBy(releaseLinks.nextAt)
			.limit(1)
			.get()?.at ?? null
	);
}

export function claimReleaseLinks(db: Db, now: number): PendingReleaseLink[] {
	const due = db
		.select()
		.from(releaseLinks)
		.where(lte(releaseLinks.nextAt, now))
		.orderBy(releaseLinks.nextAt)
		.limit(2)
		.all();
	return due.map((link) => {
		const claim = { attemptId: crypto.randomUUID(), nextAt: now + LEASE_MS };
		db.update(releaseLinks).set(claim).where(eq(releaseLinks.releaseKey, link.releaseKey)).run();
		if (link.attemptId) {
			console.warn("registry: recovering an expired release link lease", {
				releaseKey: link.releaseKey,
			});
		}
		return { ...link, ...claim };
	});
}

export function releaseLinkSecret(env: ReleaseLinkEnv, link: PendingReleaseLink): string | null {
	const key =
		link.secretSlot === "a" ? env.AGENTS_RELEASE_LINK_KEY_A : env.AGENTS_RELEASE_LINK_KEY_B;
	return key &&
		/^gws_[A-Za-z0-9_-]{43}$/.test(key) &&
		env.AGENTS_RELEASE_LINK_KEY_A !== env.AGENTS_RELEASE_LINK_KEY_B
		? key
		: null;
}

type Outcome =
	| { kind: "acknowledged" | "blocked" }
	| { kind: "retry" | "rejected"; reason: string; after?: number };

export function settleReleaseLink(
	db: Db,
	link: PendingReleaseLink,
	outcome: Outcome,
	now: number,
): boolean {
	if (!link.attemptId) return false;
	const attempts = outcome.kind === "blocked" ? link.attempts : Math.min(16, link.attempts + 1);
	const lastOutcome = "reason" in outcome ? outcome.reason : outcome.kind;
	const nextAt =
		outcome.kind === "blocked"
			? now + RECHECK_MS
			: outcome.kind === "retry"
				? now + Math.min(MAX_RETRY_MS, Math.max(outcome.after ?? 0, 5_000 * 2 ** link.attempts))
				: null;
	const settled = db
		.update(releaseLinks)
		.set({
			attemptId: null,
			attempts,
			lastOutcome,
			nextAt,
			acknowledgedAt: outcome.kind === "acknowledged" ? now : null,
		})
		.where(
			and(
				eq(releaseLinks.releaseKey, link.releaseKey),
				eq(releaseLinks.attemptId, link.attemptId),
				gt(releaseLinks.nextAt, now),
			),
		)
		.returning({ releaseKey: releaseLinks.releaseKey })
		.get();
	if (settled && (lastOutcome !== link.lastOutcome || outcome.kind === "retry")) {
		console.info("registry: release link delivery", {
			releaseKey: link.releaseKey,
			outcome: lastOutcome,
			attempts,
		});
	}
	return settled !== undefined;
}

async function validReceipt(response: Response): Promise<boolean> {
	if (!response.body) return false;
	const reader = response.body.getReader();
	try {
		const bytes = new Uint8Array(RECEIPT_BYTES);
		let length = 0;
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			if (length + value.length > bytes.length) return false;
			bytes.set(value, length);
			length += value.length;
		}
		const body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			bytes.subarray(0, length),
		);
		return v.is(receipt, JSON.parse(body));
	} finally {
		await reader.cancel().catch(() => {});
	}
}

export async function sendReleaseLink(body: string, key: string): Promise<Outcome> {
	try {
		const response = await fetch(TRACK_INGEST, {
			method: "POST",
			headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
			body,
			redirect: "manual",
			signal: AbortSignal.timeout(5_000),
		});
		if (response.status === 200) {
			return (await validReceipt(response).catch(() => false))
				? { kind: "acknowledged" }
				: { kind: "retry", reason: "invalid receipt" };
		}
		await response.body?.cancel().catch(() => {});
		const reason = `HTTP ${response.status}`;
		if ([404, 408, 429].includes(response.status) || response.status >= 500) {
			const header = response.headers.get("retry-after") ?? "";
			const after = /^\d{1,8}$/.test(header) ? Number(header) * 1_000 : undefined;
			return { kind: "retry", reason, after };
		}
		return { kind: "rejected", reason };
	} catch {
		return { kind: "retry", reason: "request failed" };
	}
}
