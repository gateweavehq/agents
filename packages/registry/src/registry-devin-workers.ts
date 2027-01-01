/**
 * The registry's Devin workers: the alarm polls each watched session outside any write, settles
 * what it saw, and lets the dispatcher message a waiting worker once every admission gate holds.
 * The evidence reads stay on `RegistryDO`, which is handed in.
 */
import { and, eq } from "drizzle-orm";
import * as schema from "./db/schema";
import {
	type DevinDispatcherEnv,
	type DevinDispatcherLane,
	devinDispatcherConfigFor,
	ingestDevinTrackEvidence,
	parseDevinProviderEvidenceEligibility,
	runDevinDispatch,
} from "./devin-dispatcher";
import {
	DevinRefused,
	type DevinWatchdogBinding,
	type DevinWatchdogEnv,
	type DevinWatchdogObservation,
	type DevinWatchdogScanState,
	devinWatchdogActiveConfigFor,
	devinWatchdogScanState,
	observeDevinWorker,
	type PendingDevinWatchdog,
	readDevinSessionDetails,
	readDevinSessionMessagesPage,
	settleDevinWatchdog,
} from "./devin-watchdog";
import { DispatchClaimStore } from "./dispatch-claim";
import { moveStateNow } from "./move";
import type { Db } from "./state";

const DEVIN_DISPATCH_EVIDENCE_FRESHNESS_MS = 30_000;

/**
 * Evidence freshness window: 30 seconds by default. A deployment may only narrow it —
 * never widen it — so the override cannot weaken any gate; it exists so tests can
 * exercise aging deterministically.
 */
function devinDispatchEvidenceFreshnessMs(env: unknown): number {
	const setting = (env as { AGENTS_DEVIN_DISPATCH_FRESHNESS_MS?: string })
		.AGENTS_DEVIN_DISPATCH_FRESHNESS_MS;
	if (!setting) return DEVIN_DISPATCH_EVIDENCE_FRESHNESS_MS;
	const parsed = Number(setting);
	if (!Number.isFinite(parsed) || parsed < 1) return DEVIN_DISPATCH_EVIDENCE_FRESHNESS_MS;
	return Math.min(parsed, DEVIN_DISPATCH_EVIDENCE_FRESHNESS_MS);
}

interface Host {
	db: Db;
	ctx: DurableObjectState;
	env: () => unknown;
	write: <T>(fn: () => T) => T;
	scheduleAlarm: () => Promise<void>;
	workspaceIsDeleted: () => boolean;
	readDevinDispatcherTrackPositive: (
		lane: DevinDispatcherLane,
		binding: DevinWatchdogBinding,
	) => Promise<{
		evidence: unknown;
		reReadPins?: {
			readonly trackWorkspaceId: string;
			readonly taskKey: string;
			readonly registrationGeneration: string;
			readonly approvalId: string;
			readonly approvalExpiresAt: number;
			readonly taskRevision: number;
			readonly evidenceAt: number;
		};
	} | null>;
	readDevinDispatcherProviderEvidence: (
		lane: DevinDispatcherLane,
		binding: DevinWatchdogBinding,
	) => Promise<unknown>;
}

export class RegistryDevinWorkers {
	readonly #db: Db;
	private readonly ctx: DurableObjectState;
	readonly #env: () => unknown;
	readonly #write: Host["write"];
	readonly #scheduleAlarm: Host["scheduleAlarm"];
	private readonly workspaceIsDeleted: Host["workspaceIsDeleted"];
	private readonly readDevinDispatcherTrackPositive: Host["readDevinDispatcherTrackPositive"];
	private readonly readDevinDispatcherProviderEvidence: Host["readDevinDispatcherProviderEvidence"];

	constructor(host: Host) {
		this.#db = host.db;
		this.ctx = host.ctx;
		this.#env = host.env;
		this.#write = host.write;
		this.#scheduleAlarm = host.scheduleAlarm;
		this.workspaceIsDeleted = host.workspaceIsDeleted;
		this.readDevinDispatcherTrackPositive = host.readDevinDispatcherTrackPositive;
		this.readDevinDispatcherProviderEvidence = host.readDevinDispatcherProviderEvidence;
	}

	private get env() {
		return this.#env();
	}

	/** "failed" when every session read was refused to this server's token or settings. */
	async observeDevinWatchdogs(claims: PendingDevinWatchdog[]): Promise<"failed" | undefined> {
		// Lease recovery depends on an alarm surviving a fetch or isolate failure.
		await this.#scheduleAlarm();
		const config = devinWatchdogActiveConfigFor(this.env as DevinWatchdogEnv, this.ctx.id.name);
		const token = (this.env as DevinWatchdogEnv).AGENTS_DEVIN_WATCHDOG_TOKEN;
		const bindings = new Map(config?.sessions.map((binding) => [binding.bindingId, binding]));
		const observed: {
			binding: DevinWatchdogBinding;
			observation: DevinWatchdogObservation | null;
			observedAt: number;
			scan: DevinWatchdogScanState | null;
		}[] = [];
		let read = 0;
		let refused = 0;
		await Promise.all(
			claims.map(async (claim) => {
				const binding = bindings.get(claim.bindingId);
				let outcome: Parameters<typeof settleDevinWatchdog>[2];
				const orgId = config?.orgId;
				if (!binding || !token || !orgId) {
					outcome = { kind: "disabled", error: "watchdog unconfigured" };
				} else {
					try {
						const poll = await observeDevinWorker(
							binding,
							devinWatchdogScanState(claim),
							(row) => readDevinSessionDetails(row, token, orgId),
							(after) => readDevinSessionMessagesPage(binding, token, orgId, after),
						);
						outcome = { kind: "observed", ...poll };
						read++;
					} catch (error) {
						if (error instanceof DevinRefused) refused++;
						else read++;
						outcome = { kind: "failure", error: "provider read failed" };
					}
				}
				if (moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) return;
				const settled = this.#write(() =>
					settleDevinWatchdog(this.#db, claim, outcome, Date.now()),
				);
				if (binding && settled) {
					observed.push({
						binding,
						observation: outcome.kind === "observed" ? outcome.observation : null,
						observedAt: Date.now(),
						scan: outcome.kind === "observed" ? (outcome.scan ?? null) : null,
					});
				}
			}),
		);
		try {
			await this.#dispatchDevinWorkers(observed);
		} catch {
			// A provider or Track that refuses is an answer, not this. The cause may quote what it read.
			throw new Error("A Devin dispatch attempt failed");
		}
		return refused > 0 && read === 0 ? "failed" : undefined;
	}

	async #dispatchDevinWorkers(
		observed: {
			binding: DevinWatchdogBinding;
			observation: DevinWatchdogObservation | null;
			observedAt: number;
			scan: DevinWatchdogScanState | null;
		}[],
	): Promise<void> {
		if (observed.length === 0) return;
		const workspaceId = this.ctx.id.name;
		if (!workspaceId || moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) {
			return;
		}
		const env = this.env as DevinDispatcherEnv;
		const config = devinDispatcherConfigFor(env, workspaceId);
		if (!config) return;
		const watchdogConfig = devinWatchdogActiveConfigFor(this.env as DevinWatchdogEnv, workspaceId);
		const rows = config.lanes.flatMap((lane) => {
			const binding = watchdogConfig?.sessions.find((row) => row.bindingId === lane.bindingId);
			if (!binding) return [];
			const observation = observed.find((row) => row.binding.bindingId === binding.bindingId);
			return [
				{
					binding,
					lane,
					observation: observation?.observation ?? null,
					observedAt: observation?.observedAt ?? Number.NaN,
					scan: observation?.scan ?? null,
				},
			];
		});
		if (!watchdogConfig || rows.length !== config.lanes.length) return;
		const withEvidence = await Promise.all(
			rows.map(async (row) => {
				// One typed Track hook across both phases: the positive read carries the
				// evidence and the complete validated re-read pins of the original
				// authenticated read. Only the evidence half ever enters the ingest or the
				// claim store — the pins stay in memory for the boundary's supersession
				// comparison and are never projected anywhere durable or browser-facing.
				const trackPositive = await this.readDevinDispatcherTrackPositive(row.lane, row.binding);
				return {
					...row,
					trackInput: trackPositive?.evidence ?? null,
					trackPins: trackPositive?.reReadPins ?? null,
					providerInput: await this.readDevinDispatcherProviderEvidence(row.lane, row.binding),
				};
			}),
		);
		if (moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) return;
		const store = new DispatchClaimStore(
			this.ctx.storage,
			devinDispatchEvidenceFreshnessMs(this.env),
		);
		const now = Date.now();
		// Every lane's admission evidence lands before any waiting lane may send, so a
		// revocation or hold observed on a working lane is never raced by another lane's claim.
		// The ingest must succeed for every lane in this very cycle: evidence that is
		// missing, invalid or refused by the durable ordering means the current hold and
		// admission state is unknown for that lane, and unknown fails every claim closed.
		// A refusal because the identical evidence is already durably recorded
		// (`evidence-not-newer`) is the one success case that writes nothing.
		const ingestResults = withEvidence.map((row) =>
			ingestDevinTrackEvidence({
				store,
				workspaceId,
				lane: row.lane,
				trackInput: row.trackInput,
				now,
				freshnessMs: devinDispatchEvidenceFreshnessMs(this.env),
			}),
		);
		const everyLaneIngested = ingestResults.every(
			(result) =>
				result.kind === "ingested" &&
				(result.authorityWritten || result.writeReason === "evidence-not-newer"),
		);
		if (!everyLaneIngested) return;
		if (moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) return;
		const observerCredential = (this.env as DevinWatchdogEnv).AGENTS_DEVIN_WATCHDOG_TOKEN;
		const requiredLanes = config.lanes.map((lane) => ({
			lane: lane.lane,
			bindingId: lane.bindingId,
		}));
		// This tick's pre-pass evidence is the comparison baseline of every candidate's final
		// boundary — every configured lane, sibling and candidate alike. It is never reused as
		// the final evidence itself: the boundary re-reads everything fresh after the episode
		// await, and a missing, refused or changed answer anywhere stops the dispatch.
		const laneTrackBaselines = withEvidence.map((row) => ({
			lane: row.lane.lane,
			bindingId: row.lane.bindingId,
			evidence: row.trackInput,
			reReadPins: row.trackPins,
		}));
		const reverifyFor =
			(row: (typeof withEvidence)[number]) =>
			async (): Promise<DevinWatchdogObservation | null> => {
				if (!observerCredential) return null;
				try {
					// Resume from the watchdog's completed scan: starting at a null
					// cursor would re-read history from the beginning, and sessions
					// with more history than one poll's page budget could never
					// re-verify their current episode at all.
					const poll = await observeDevinWorker(
						row.binding,
						row.scan,
						(session) => readDevinSessionDetails(session, observerCredential, watchdogConfig.orgId),
						(after) =>
							readDevinSessionMessagesPage(
								row.binding,
								observerCredential,
								watchdogConfig.orgId,
								after,
							),
					);
					// A re-verification that no longer sees the episode revokes it
					// durably before returning: without this, the discarded scan
					// would leave the old READY reusable if the session waits again
					// before the next alarm without posting a new one. The write is
					// fenced to the exact current episode — a scan that has already
					// moved to a newer episode is never touched.
					const revoked = poll.scan?.scanRevokedEvidenceId ?? null;
					const attempted = row.observation?.state === "waiting" ? row.observation : null;
					const stillReady =
						attempted !== null &&
						poll.observation.state === "waiting" &&
						poll.observation.episodeKey === attempted.episodeKey;
					// The revocation is a write like any other: the provider
					// re-read above awaited the network, and a move or deletion
					// beginning in that window freezes this workspace, so the
					// same write-permission check the dispatcher writes use
					// guards the mutation.
					if (
						!stillReady &&
						revoked &&
						attempted &&
						!moveStateNow(this.ctx.storage, Date.now()) &&
						!this.workspaceIsDeleted()
					) {
						this.#write(() => {
							const updated = this.#db
								.update(schema.devinWatchdogSessions)
								.set({
									scanHandoffKey: null,
									scanEvidenceId: null,
									scanRevokedEvidenceId: revoked,
								})
								.where(
									and(
										eq(schema.devinWatchdogSessions.bindingId, row.binding.bindingId),
										eq(schema.devinWatchdogSessions.scanEvidenceId, revoked),
									),
								)
								.returning({ bindingId: schema.devinWatchdogSessions.bindingId })
								.get();
							return updated !== undefined;
						});
					}
					return poll.observation;
				} catch {
					return null;
				}
			};

		const waitingRows = withEvidence.filter((row) => row.observation?.state === "waiting");
		// The cheap provider eligibility gate runs before ANY network is spent: a candidate
		// whose billing evidence is missing, malformed, paid, unknown, unconfirmed, stale or
		// missing its token can never dispatch, so it never pays for an episode preparation
		// or a final read at all. The dispatch re-evaluates the same discipline on the
		// final read before claiming; this filter only saves the network.
		// The parsed initial baseline rides along: the survivor check compares the final
		// read's stamp against it, so a regressing provider clock is rejected before the
		// shared Track network is ever spent — not merely inside the dispatch boundary.
		const initialProviderBaseline = new Map<string, number>();
		const preEligibleRows = waitingRows.filter((row) => {
			const parsed = parseDevinProviderEvidenceEligibility(
				row.providerInput,
				now,
				devinDispatchEvidenceFreshnessMs(this.env),
			);
			if (!parsed) return false;
			initialProviderBaseline.set(row.lane.bindingId, parsed.providerEvidenceAt);
			return true;
		});
		// Phase A — the initial episode preparation of every candidate, in parallel. Each one
		// re-polls its provider session exactly once here; no provider read is duplicated.
		const preparations = new Map<string, DevinWatchdogObservation | null>();
		await Promise.all(
			preEligibleRows.map(async (row) => {
				preparations.set(row.lane.bindingId, await reverifyFor(row)());
			}),
		);
		// Candidates already known ineligible — the preparation lost the episode, or the
		// provider evidence is missing — never cost an extra final read: they are skipped
		// here, before any further network is spent on them, and none of the phases below
		// runs at all when no eligible candidate remains.
		const candidateRows = preEligibleRows.filter((row) => {
			const preparation = preparations.get(row.lane.bindingId);
			const attempted = row.observation as DevinWatchdogObservation;
			return (
				preparation !== null &&
				preparation !== undefined &&
				preparation.state === "waiting" &&
				attempted.state === "waiting" &&
				preparation.episodeKey === attempted.episodeKey &&
				row.providerInput !== null &&
				row.providerInput !== undefined
			);
		});
		// Phase B — every eligible candidate's final provider authorization and episode
		// confirmation, in parallel and strictly before the shared Track read. The Track
		// read is the last authorization evidence the tick observes, so a hold appearing
		// while these slower provider reads are still in flight is always seen.
		const finalReads = new Map<
			string,
			{ providerInput: unknown; episode: DevinWatchdogObservation | null }
		>();
		// All-settled at both levels: an early provider rejection must never strand a
		// still-running episode read into the shared Track phase, and the shared read
		// starts only once every started authorization call has settled.
		await Promise.all(
			candidateRows.map(async (row) => {
				const [providerResult, episodeResult] = await Promise.allSettled([
					this.readDevinDispatcherProviderEvidence(row.lane, row.binding),
					reverifyFor(row)(),
				]);
				if (providerResult.status === "fulfilled" && episodeResult.status === "fulfilled") {
					finalReads.set(row.lane.bindingId, {
						providerInput: providerResult.value,
						episode: episodeResult.value,
					});
				}
			}),
		);
		// Phase C — the single shared final read of every lane's admission, once per tick,
		// started only after every candidate's final provider and episode reads have
		// settled. Two simultaneous candidates can never disagree: there is exactly one
		// snapshot, so a sibling hold that appears mid-tick either stops all of them or
		// none — never one while another proceeds from an older positive.
		const survivingRows = candidateRows.filter((row) => {
			const final = finalReads.get(row.lane.bindingId);
			const attempted = row.observation as DevinWatchdogObservation;
			if (
				final?.episode?.state !== "waiting" ||
				attempted.state !== "waiting" ||
				final.episode.episodeKey !== attempted.episodeKey
			) {
				return false;
			}
			const finalProvider = parseDevinProviderEvidenceEligibility(
				final.providerInput,
				Date.now(),
				devinDispatchEvidenceFreshnessMs(this.env),
			);
			if (!finalProvider) return false;
			// Regression against the lane's own initial baseline is a stop before any
			// shared Track read: even a one-millisecond backwards step means the final
			// answer is not a strictly non-regressing continuation of what the pre-pass
			// authorized, and the boundary would deny it anyway — at the cost of the
			// all-lane read this check exists to save.
			const baselineAt = initialProviderBaseline.get(row.lane.bindingId);
			return baselineAt !== undefined && finalProvider.providerEvidenceAt >= baselineAt;
		});
		const sharedTracks =
			survivingRows.length > 0
				? await Promise.all(
						withEvidence.map(async (laneRow) => ({
							lane: laneRow.lane.lane,
							bindingId: laneRow.lane.bindingId,
							positive: await this.readDevinDispatcherTrackPositive(laneRow.lane, laneRow.binding),
						})),
					)
				: null;
		// Phase D — the candidates dispatch in parallel against the one shared snapshot.
		// Every authorization read is already complete: the boundary assembles only what
		// the phases above fetched, so no further authorization I/O happens between the
		// shared read and the synchronous expiry, durable, freeze, ingest and claim
		// checks. There is no callback barrier: sequencing lives here in the composition,
		// so an ineligible candidate never blocks another's reads.
		await Promise.all(
			survivingRows.map((row) =>
				runDevinDispatch({
					store,
					workspaceId,
					orgId: watchdogConfig.orgId,
					expectedSessions: watchdogConfig.sessions,
					lane: row.lane,
					binding: row.binding,
					observation: row.observation as DevinWatchdogObservation,
					observedAt: row.observedAt,
					trackInput: row.trackInput,
					providerInput: row.providerInput,
					senderSetting: env.AGENTS_DEVIN_MESSAGE_SENDER,
					sendToken: env.AGENTS_DEVIN_MESSAGE_SENDER_TOKEN,
					observerCredential,
					requiredLanes,
					reverifyEpisode: async () => finalReads.get(row.lane.bindingId)?.episode ?? null,
					laneTrackBaselines,
					finalEvidenceRecheck: async () => {
						// Pure assembly of what the composition already fetched: the shared
						// all-lane snapshot plus this candidate's own final provider
						// authorization and episode confirmation. No authorization I/O happens
						// in here — any missing piece is unknown, and unknown is a stop, never
						// a fallback to the pre-await copy.
						if (!sharedTracks) return null;
						const final = finalReads.get(row.lane.bindingId);
						if (!final) return null;
						const tracks = [];
						for (const read of sharedTracks) {
							if (!read.positive) return null;
							tracks.push({
								lane: read.lane,
								bindingId: read.bindingId,
								evidence: read.positive.evidence,
								reReadPins: read.positive.reReadPins,
							});
						}
						return { tracks, provider: final.providerInput, episode: final.episode };
					},
					now,
					freshnessMs: devinDispatchEvidenceFreshnessMs(this.env),
					mayWrite: () => !moveStateNow(this.ctx.storage, Date.now()) && !this.workspaceIsDeleted(),
					episodeStillDurable: () => {
						// The episode's ground truth is the durable scan state, read
						// synchronously at the instant of the claim and again of the
						// send: an in-memory observation or re-verification from
						// before a freeze is stale the moment the freeze retires
						// every live episode. Exact evidence and handoff key must
						// still be there, and never as the revoked marker.
						const expectedEvidence = row.scan?.scanEvidenceId ?? null;
						const expectedHandoff = row.scan?.scanHandoffKey ?? null;
						if (!expectedEvidence || !expectedHandoff) return false;
						const durable = this.#db
							.select({
								scanEvidenceId: schema.devinWatchdogSessions.scanEvidenceId,
								scanHandoffKey: schema.devinWatchdogSessions.scanHandoffKey,
								scanRevokedEvidenceId: schema.devinWatchdogSessions.scanRevokedEvidenceId,
							})
							.from(schema.devinWatchdogSessions)
							.where(eq(schema.devinWatchdogSessions.bindingId, row.binding.bindingId))
							.get();
						return (
							durable !== undefined &&
							durable.scanEvidenceId === expectedEvidence &&
							durable.scanHandoffKey === expectedHandoff &&
							durable.scanRevokedEvidenceId !== expectedEvidence
						);
					},
				}),
			),
		);
	}
}
