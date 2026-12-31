/**
 * The registry's record of pull requests: admitting a read of one, following its state, the signed
 * review receipts, and the evidence kept for each head until a merge or a lapsed close retires it.
 * What other areas also use stays on `RegistryDO`, which is handed in.
 */
import { canonicalGitHubId, reviewTimestamp } from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { and, eq, isNull } from "drizzle-orm";
import * as v from "valibot";
import { recordPullRequest } from "./apply";
import * as schema from "./db/schema";
import {
	applicationState,
	evidencePullNumber,
	flag,
	positiveWhole,
	repositoryProvider,
	reviewedCommit,
} from "./inline-checks";
import { MOVING_MESSAGE, moveStateNow } from "./move";
import {
	type EvidenceRetention,
	evidenceRetention,
	type PullRequestLifecycle,
	type PullRequestObservation,
	type PullRequestReconciliation,
	pullRequestLifecycle,
	pullRequestObservation,
	pullRequestReconciliation,
} from "./registry-do-checks";
import { evidenceKey, type RegistryEvidenceStatus } from "./registry-evidence-status";
import { registryKey } from "./registry-keys";
import {
	mergedEvidenceKey,
	PULL_REQUEST_RECONCILIATION_DUE_PREFIX,
	PULL_REQUEST_RECONCILIATION_PREFIX,
	pullRequestLifecycleKey,
	pullRequestObservationVersionKey,
	pullRequestReconciliationDueAt,
	pullRequestReconciliationDueKey,
	pullRequestReconciliationKey,
} from "./registry-pull-request-keys";
import { recordReviewReceipt } from "./review-continuations";
import { githubSetUp, type SourceEnv } from "./sources";
import type { Db } from "./state";

function lifecycleRank(state: PullRequestLifecycle["state"]): number {
	return state === "merged" ? 3 : state === "closed" ? 2 : 1;
}

/**
 * Orders two provider observations. Merged is final. Otherwise a strictly newer provider
 * observation wins. Equal provider timestamps have no provider ordering, so the serialized local
 * observation version decides; an older in-flight read cannot overwrite a fresher one. Legacy or
 * unversioned equal observations fail closed.
 */
function orderedLifecycle(
	current: PullRequestLifecycle | null,
	incoming: PullRequestLifecycle,
): PullRequestLifecycle {
	if (!current) return incoming;
	if (current.state === "merged") return current;
	if (incoming.state === "merged") return incoming;
	if (incoming.observedAt > current.observedAt) return incoming;
	if (incoming.observedAt < current.observedAt) return current;
	const incomingVersion = incoming.observationVersion ?? 0;
	const currentVersion = current.observationVersion ?? 0;
	if (incomingVersion !== currentVersion) {
		return incomingVersion > currentVersion ? incoming : current;
	}
	return lifecycleRank(incoming.state) > lifecycleRank(current.state) ? incoming : current;
}

const PULL_REQUEST_OBSERVATION_GRACE_MS = 30_000;

const EVIDENCE_RETENTION_PREFIX = "pull-request-evidence-retention:";
const EVIDENCE_RETENTION_EXPIRY_PREFIX = "pull-request-evidence-retention-expiry:";
const UNMERGED_CLOSE_EVIDENCE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const EVIDENCE_RETENTIONS_PER_ALARM = 10;
const EVIDENCE_DELETIONS_PER_ALARM = 100;

function evidenceRetentionKey(repository: string, number: number): string {
	return `${EVIDENCE_RETENTION_PREFIX}${repository}:${zodParse(evidencePullNumber, number)}`;
}

function evidenceRetentionExpiryKey(repository: string, number: number, expiresAt: number): string {
	return `${EVIDENCE_RETENTION_EXPIRY_PREFIX}${String(expiresAt).padStart(16, "0")}:${repository}:${zodParse(evidencePullNumber, number)}`;
}

function evidenceKeyPrefix(repository: string, number: number): string {
	return `pull-request-evidence:${repository}:${zodParse(evidencePullNumber, number)}:`;
}

/** Every evidence key of one pull request. */
function* evidenceKeys(
	storage: DurableObjectStorage,
	repository: string,
	number: number,
): Generator<string> {
	for (const [key] of storage.kv.list({ prefix: evidenceKeyPrefix(repository, number) })) {
		yield key;
	}
}

/** Deletes at most `limit` evidence keys and reports whether more were waiting. */
function deleteEvidenceKeysUpTo(
	storage: DurableObjectStorage,
	repository: string,
	number: number,
	limit: number,
): { deleted: number; remaining: boolean } {
	let deleted = 0;
	let remaining = false;
	for (const [key] of storage.kv.list({
		prefix: evidenceKeyPrefix(repository, number),
		limit: limit + 1,
	})) {
		if (deleted === limit) {
			remaining = true;
			break;
		}
		storage.kv.delete(key);
		deleted += 1;
	}
	return { deleted, remaining };
}

function evidenceRetentionExpiryAt(key: string): number | null {
	if (!key.startsWith(EVIDENCE_RETENTION_EXPIRY_PREFIX)) return null;
	const at = Number(
		key.slice(
			EVIDENCE_RETENTION_EXPIRY_PREFIX.length,
			EVIDENCE_RETENTION_EXPIRY_PREFIX.length + 16,
		),
	);
	return Number.isSafeInteger(at) && at > 0 ? at : null;
}

interface Host {
	db: Db;
	ctx: DurableObjectState;
	env: () => unknown;
	write: <T>(fn: () => T) => T;
	scheduleAlarm: () => Promise<void>;
	workspaceIsDeleted: () => boolean;
	liveRepositoryOf: (provider: string, externalId: string) => string | null | undefined;
	/** The registry's own map, so there stays one per Durable Object. */
	evidenceDisconnecting: Map<string, { token?: string; promise: Promise<void> }>;
	evidenceStatus: RegistryEvidenceStatus;
	evidenceLifetime: (installationId: string, externalId?: string) => string;
}

export class RegistryPullRequests {
	readonly #db: Db;
	private readonly ctx: DurableObjectState;
	readonly #env: () => unknown;
	readonly #write: Host["write"];
	readonly #scheduleAlarm: Host["scheduleAlarm"];
	private readonly workspaceIsDeleted: Host["workspaceIsDeleted"];
	readonly #liveRepositoryOf: Host["liveRepositoryOf"];
	readonly #evidenceDisconnecting: Host["evidenceDisconnecting"];
	readonly #evidenceStatus: RegistryEvidenceStatus;
	readonly #evidenceLifetime: Host["evidenceLifetime"];

	constructor(host: Host) {
		this.#db = host.db;
		this.ctx = host.ctx;
		this.#env = host.env;
		this.#write = host.write;
		this.#scheduleAlarm = host.scheduleAlarm;
		this.workspaceIsDeleted = host.workspaceIsDeleted;
		this.#liveRepositoryOf = host.liveRepositoryOf;
		this.#evidenceDisconnecting = host.evidenceDisconnecting;
		this.#evidenceStatus = host.evidenceStatus;
		this.#evidenceLifetime = host.evidenceLifetime;
	}

	private get env() {
		return this.#env();
	}

	/** The close retention record of one pull request, when it is still keeping evidence. */
	#pullRequestEvidenceRetention(repository: string, number: number): EvidenceRetention | null {
		const parsed = v.safeParse(
			evidenceRetention,
			this.ctx.storage.kv.get(evidenceRetentionKey(repository, number)),
		);
		if (!parsed.success) return null;
		if (parsed.output.repository !== repository || parsed.output.number !== number) return null;
		return parsed.output;
	}

	/**
	 * Deletes a bounded share of evidence whose unmerged close retention has lapsed, while keeping
	 * the lapsed close as a durable fence. True when the retention had lapsed, so a late comparison
	 * cannot revive evidence for a pull request that stayed closed. The caller holds this object's
	 * synchronous write transaction.
	 */
	#expirePullRequestEvidenceRetention(repository: string, number: number, now: number): boolean {
		const retention = this.#pullRequestEvidenceRetention(repository, number);
		if (!retention || retention.expiresAt > now) return false;
		if (retention.sweptAt !== undefined) return true;
		const deleted = deleteEvidenceKeysUpTo(
			this.ctx.storage,
			repository,
			number,
			EVIDENCE_DELETIONS_PER_ALARM,
		);
		if (!deleted.remaining) this.#completePullRequestEvidenceSweep(retention, now);
		return true;
	}

	/**
	 * Finishes a bounded expired-close deletion. An authoritative open lifts the fence once the old
	 * evidence is gone; anything else keeps the swept close as a fence against late writes.
	 */
	#completePullRequestEvidenceSweep(retention: EvidenceRetention, now: number): void {
		const key = evidenceRetentionKey(retention.repository, retention.number);
		this.ctx.storage.kv.delete(
			evidenceRetentionExpiryKey(retention.repository, retention.number, retention.expiresAt),
		);
		const lifecycle = v.safeParse(
			pullRequestLifecycle,
			this.ctx.storage.kv.get(pullRequestLifecycleKey(retention.repository, retention.number)),
		);
		if (lifecycle.success && lifecycle.output.state === "open") {
			this.ctx.storage.kv.delete(key);
			return;
		}
		this.ctx.storage.kv.put(key, { ...retention, sweptAt: now });
	}

	/** Sweeps lapsed unmerged-close retentions with bounded key enumeration and deletion. */
	sweepPullRequestEvidenceRetentions(now: number): void {
		this.#write(() => {
			let deletionsLeft = EVIDENCE_DELETIONS_PER_ALARM;
			for (const [indexKey, retentionKey] of [
				...this.ctx.storage.kv.list<string>({
					prefix: EVIDENCE_RETENTION_EXPIRY_PREFIX,
					limit: EVIDENCE_RETENTIONS_PER_ALARM,
				}),
			]) {
				const expiresAt = evidenceRetentionExpiryAt(indexKey);
				if (expiresAt === null) {
					this.ctx.storage.kv.delete(indexKey);
					continue;
				}
				if (expiresAt > now) break;
				const retention = v.safeParse(evidenceRetention, this.ctx.storage.kv.get(retentionKey));
				if (!retention.success || retention.output.sweptAt !== undefined) {
					this.ctx.storage.kv.delete(indexKey);
					continue;
				}
				const deleted = deleteEvidenceKeysUpTo(
					this.ctx.storage,
					retention.output.repository,
					retention.output.number,
					deletionsLeft,
				);
				deletionsLeft -= deleted.deleted;
				if (!deleted.remaining) this.#completePullRequestEvidenceSweep(retention.output, now);
				if (deletionsLeft <= 0) break;
			}
		});
	}

	/** The next due lifecycle reconciliation, or null when none is waiting. */
	nextPullRequestReconciliationAt(): number | null {
		for (const [key] of this.ctx.storage.kv.list({
			prefix: PULL_REQUEST_RECONCILIATION_DUE_PREFIX,
			limit: 1,
		})) {
			return pullRequestReconciliationDueAt(key);
		}
		return null;
	}

	/** The next unswept close-retention expiry, or null when none is waiting. */
	nextPullRequestEvidenceRetentionAt(): number | null {
		for (const [key] of this.ctx.storage.kv.list({
			prefix: EVIDENCE_RETENTION_EXPIRY_PREFIX,
			limit: 1,
		})) {
			return evidenceRetentionExpiryAt(key);
		}
		return null;
	}

	/** Records that a particular head still lacks trusted oracle evidence after the tool compared it. */
	recordPullRequestEvidence(
		externalId: string,
		number: number,
		head: string,
		missingWhy: boolean,
	): Promise<void> {
		const repository = this.#liveRepositoryOf("github", externalId);
		if (!repository) throw new Error("The pull request's repository is no longer connected");
		const repositoryRow = this.#db
			.select({ installationId: schema.repositories.installationId })
			.from(schema.repositories)
			.where(eq(schema.repositories.id, repository))
			.get();
		const key = evidenceKey(repository, number, head);
		const missing = zodParse(flag, missingWhy);
		let draining = false;
		this.#write(() => {
			const now = Date.now();
			if (moveStateNow(this.ctx.storage, now)) throw new Error(MOVING_MESSAGE);
			if (this.#expirePullRequestEvidenceRetention(repository, number, now)) {
				const retention = this.#pullRequestEvidenceRetention(repository, number);
				if (retention) {
					const lifecycle = v.safeParse(
						pullRequestLifecycle,
						this.ctx.storage.kv.get(pullRequestLifecycleKey(repository, number)),
					);
					// A reopened pull request whose expired tail is still draining must not have its
					// first fresh comparison acknowledged and dropped: the runtime outbox retries this.
					// The deletions above must still commit, so the retry signal is raised only after
					// this synchronous transaction finishes.
					if (lifecycle.success && lifecycle.output.state === "open") draining = true;
					if (
						repositoryRow?.installationId &&
						this.ctx.storage.kv.get(
							pullRequestReconciliationKey(repositoryRow.installationId, externalId, number),
						) !== undefined
					)
						draining = true;
					return;
				}
			}
			if (this.ctx.storage.kv.get(mergedEvidenceKey(repository, number)) === true) return;
			// False is evidence too: it separates a head Gateweave compared and cleared from one
			// whose evidence has not reached the registry yet.
			this.ctx.storage.kv.put(key, missing);
			if (githubSetUp(this.env as SourceEnv)) this.#evidenceStatus.queue(externalId, head, number);
		});
		if (draining) throw new Error("Pull request evidence retention is still draining; retry");
		if (!githubSetUp(this.env as SourceEnv)) return Promise.resolve();
		return this.#scheduleAlarm();
	}

	/** Test-hook: makes one close retention due now. Real deployments never set the harness flag. */
	testExpirePullRequestEvidenceRetention(externalId: string, pullNumber: number): boolean {
		if (!(this.env as { AGENTS_TEST_HARNESS?: string }).AGENTS_TEST_HARNESS) return false;
		const repository = this.#liveRepositoryOf("github", externalId);
		if (!repository) return false;
		const number = zodParse(positiveWhole, pullNumber);
		return this.#write(() => {
			const retention = this.#pullRequestEvidenceRetention(repository, number);
			if (!retention) return false;
			const expiresAt = Date.now() - 1;
			this.ctx.storage.kv.delete(
				evidenceRetentionExpiryKey(repository, number, retention.expiresAt),
			);
			this.ctx.storage.kv.put(evidenceRetentionKey(repository, number), {
				...retention,
				expiresAt,
			});
			this.ctx.storage.kv.put(
				evidenceRetentionExpiryKey(repository, number, expiresAt),
				evidenceRetentionKey(repository, number),
			);
			return true;
		});
	}

	/**
	 * The trusted evidence state of one exact pull request head: true when its why is missing,
	 * false when Gateweave compared and cleared it, and null when no record has arrived.
	 */
	pullRequestEvidence(
		externalId: string,
		number: number,
		head: string,
	): { owner: string; name: string; missingWhy: boolean | null } | null {
		const repository = this.#liveRepositoryOf("github", externalId);
		if (!repository) return null;
		const found = this.#db
			.select({ owner: schema.repositories.owner, name: schema.repositories.name })
			.from(schema.repositories)
			.where(eq(schema.repositories.id, repository))
			.get();
		if (!found) return null;
		const retention = this.#pullRequestEvidenceRetention(repository, number);
		const missingWhy =
			retention && retention.expiresAt <= Date.now()
				? null
				: (this.ctx.storage.kv.get<boolean>(evidenceKey(repository, number, head)) ?? null);
		return { ...found, missingWhy };
	}

	/** The linked repository only when this pull request's head lacks evidence required by the tool. */
	pullRequestNeedingEvidence(
		externalId: string,
		number: number,
		head: string,
	): { owner: string; name: string } | null {
		const found = this.pullRequestEvidence(externalId, number, head);
		return found?.missingWhy === true ? { owner: found.owner, name: found.name } : null;
	}

	/** Whether a provider observation still belongs to the connection lifetime that admitted it. */
	pullRequestConnectionCurrent(
		installationId: string,
		externalId: string,
		connection: string,
		lifetime: string,
	): boolean {
		if (this.ctx.storage.kv.get(`check-evidence-retired:${installationId}:${connection}`))
			return false;
		const scope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(
			`check-evidence-connection:${installationId}`,
		);
		if (!scope || scope.removed || scope.token !== connection) return false;
		return this.#evidenceLifetime(installationId, externalId) === lifetime;
	}

	/** Serializes admission of a provider read for one pull request lifecycle. */
	async beginPullRequestObservation(
		provider: string,
		externalId: string,
		pullNumber: number,
		connection?: string,
	): Promise<number | null> {
		const repository = this.#liveRepositoryOf(provider, externalId);
		if (!repository) return null;
		const repositoryRow = this.#db
			.select({ installationId: schema.repositories.installationId })
			.from(schema.repositories)
			.where(eq(schema.repositories.id, repository))
			.get();
		const number = zodParse(positiveWhole, pullNumber);
		const token = connection === undefined ? undefined : zodParse(registryKey, connection);
		const admitted = this.#write(() => {
			if (moveStateNow(this.ctx.storage, Date.now())) throw new Error(MOVING_MESSAGE);
			const key = pullRequestObservationVersionKey(repository, number);
			const previous = v.safeParse(pullRequestObservation, this.ctx.storage.kv.get(key));
			const legacy = this.ctx.storage.kv.get<number>(key);
			const version =
				(previous.success ? previous.output.version : typeof legacy === "number" ? legacy : 0) + 1;
			const observation: PullRequestObservation = { repository, number, version };
			let work: PullRequestReconciliation | null = null;
			if (token !== undefined) {
				const installationId = repositoryRow?.installationId;
				if (!installationId) return null;
				const lifetime = this.#evidenceLifetime(installationId, externalId);
				if (!this.pullRequestConnectionCurrent(installationId, externalId, token, lifetime))
					return null;
				Object.assign(observation, {
					installationId,
					externalId,
					connection: token,
					lifetime,
				});
				work = {
					installationId,
					externalId,
					number,
					attempts: 0,
					nextAt: Date.now() + PULL_REQUEST_OBSERVATION_GRACE_MS,
					version: crypto.randomUUID(),
					connection: token,
					lifetime,
					observationVersion: version,
				};
			}
			this.ctx.storage.kv.put(key, observation);
			if (work) {
				this.writePullRequestReconciliation(
					pullRequestReconciliationKey(work.installationId, work.externalId, work.number),
					work,
				);
			}
			return version;
		});
		if (admitted !== null && token !== undefined) await this.#scheduleAlarm();
		return admitted;
	}

	pullRequestReconciliations() {
		return this.ctx.storage.kv.list<PullRequestReconciliation>({
			prefix: PULL_REQUEST_RECONCILIATION_PREFIX,
		});
	}

	writePullRequestReconciliation(key: string, work: PullRequestReconciliation): void {
		const previous = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
		if (previous.success) {
			this.ctx.storage.kv.delete(
				pullRequestReconciliationDueKey(
					previous.output.nextAt,
					previous.output.installationId,
					previous.output.externalId,
					previous.output.number,
				),
			);
		}
		this.ctx.storage.kv.put(key, work);
		if (work.suspendedAt === undefined) {
			this.ctx.storage.kv.put(
				pullRequestReconciliationDueKey(
					work.nextAt,
					work.installationId,
					work.externalId,
					work.number,
				),
				key,
			);
		}
	}

	deletePullRequestReconciliation(key: string): void {
		const current = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
		if (current.success) {
			this.ctx.storage.kv.delete(
				pullRequestReconciliationDueKey(
					current.output.nextAt,
					current.output.installationId,
					current.output.externalId,
					current.output.number,
				),
			);
		}
		this.ctx.storage.kv.delete(key);
	}

	/**
	 * The version a reported state is recorded under: the admitted read's, once it is still the
	 * newest and its connection is still current, or else a new one. Null refuses a stale read. The
	 * caller holds this object's synchronous write transaction.
	 */
	#admitPullRequestRead(
		repository: string,
		repositoryInstallationId: string | null | undefined,
		externalId: string,
		number: number,
		admittedVersion: number | undefined,
	): {
		version: number;
		admitted: PullRequestObservation | null;
		reconciliationKey: string | null;
	} | null {
		const versionKey = pullRequestObservationVersionKey(repository, number);
		let version = admittedVersion;
		let admitted: PullRequestObservation | null = null;
		let reconciliationKey: string | null = null;
		if (version !== undefined) {
			const parsedAdmission = v.safeParse(
				pullRequestObservation,
				this.ctx.storage.kv.get(versionKey),
			);
			if (
				!parsedAdmission.success ||
				parsedAdmission.output.repository !== repository ||
				parsedAdmission.output.number !== number ||
				parsedAdmission.output.version !== version
			) {
				return null;
			}
			admitted = parsedAdmission.output;
			if (admitted.connection !== undefined) {
				const installationId = admitted.installationId;
				const observedExternal = admitted.externalId;
				const lifetime = admitted.lifetime;
				if (
					!installationId ||
					!observedExternal ||
					lifetime === undefined ||
					observedExternal !== externalId ||
					repositoryInstallationId !== installationId
				) {
					return null;
				}
				reconciliationKey = pullRequestReconciliationKey(installationId, externalId, number);
				const work = v.safeParse(
					pullRequestReconciliation,
					this.ctx.storage.kv.get(reconciliationKey),
				);
				if (
					!work.success ||
					work.output.observationVersion !== version ||
					work.output.connection !== admitted.connection ||
					work.output.lifetime !== lifetime
				) {
					return null;
				}
				if (
					!this.pullRequestConnectionCurrent(
						installationId,
						externalId,
						admitted.connection,
						lifetime,
					)
				) {
					this.deletePullRequestReconciliation(reconciliationKey);
					return null;
				}
			}
		} else {
			const parsedAdmission = v.safeParse(
				pullRequestObservation,
				this.ctx.storage.kv.get(versionKey),
			);
			const legacy = this.ctx.storage.kv.get<number>(versionKey);
			version =
				(parsedAdmission.success
					? parsedAdmission.output.version
					: typeof legacy === "number"
						? legacy
						: 0) + 1;
			this.ctx.storage.kv.put(versionKey, { repository, number, version });
		}
		return { version, admitted, reconciliationKey };
	}

	/**
	 * Retires or keeps a pull request's evidence for the state it now has. The caller holds this
	 * object's synchronous write transaction.
	 */
	#settleEvidenceRetention(
		repository: string,
		number: number,
		effective: PullRequestLifecycle["state"],
		now: number,
	): void {
		const retentionKey = evidenceRetentionKey(repository, number);
		if (effective === "merged") {
			// Only a merge retires the evidence at once: a closed pull request can reopen, and its
			// head is then current again with no event to rebuild what a plain close would drop.
			const retention = this.#pullRequestEvidenceRetention(repository, number);
			this.ctx.storage.kv.put(mergedEvidenceKey(repository, number), true);
			this.ctx.storage.kv.delete(retentionKey);
			if (retention)
				this.ctx.storage.kv.delete(
					evidenceRetentionExpiryKey(repository, number, retention.expiresAt),
				);
			for (const stale of evidenceKeys(this.ctx.storage, repository, number))
				this.ctx.storage.kv.delete(stale);
		} else if (effective === "closed") {
			if (this.ctx.storage.kv.get(mergedEvidenceKey(repository, number)) === true) {
				const retention = this.#pullRequestEvidenceRetention(repository, number);
				this.ctx.storage.kv.delete(retentionKey);
				if (retention)
					this.ctx.storage.kv.delete(
						evidenceRetentionExpiryKey(repository, number, retention.expiresAt),
					);
			} else if (!this.#pullRequestEvidenceRetention(repository, number)) {
				const retention = {
					repository,
					number,
					expiresAt: now + UNMERGED_CLOSE_EVIDENCE_RETENTION_MS,
				};
				this.ctx.storage.kv.put(retentionKey, retention);
				this.ctx.storage.kv.put(
					evidenceRetentionExpiryKey(repository, number, retention.expiresAt),
					retentionKey,
				);
			}
		} else if (effective === "open") {
			// A provider-ordered open lifts an unexpired close retention at once. After expiry the
			// old evidence is still deleted first; only when that bounded deletion has finished does
			// the open lift the fence, so a reopen never resurrects evidence whose retention lapsed.
			const retention = this.#pullRequestEvidenceRetention(repository, number);
			if (!retention || retention.expiresAt > now || retention.sweptAt !== undefined) {
				this.ctx.storage.kv.delete(retentionKey);
				if (retention) {
					this.ctx.storage.kv.delete(
						evidenceRetentionExpiryKey(repository, number, retention.expiresAt),
					);
				}
			} else {
				this.#expirePullRequestEvidenceRetention(repository, number, now);
			}
		}
	}

	/**
	 * Follows the state of a pull request in the repository with this provider id, as a
	 * `pull_request` webhook reports it. False when it is not one that applies a setup.
	 */
	async recordPullRequest(
		provider: string,
		externalId: string,
		pullNumber: number,
		state: string,
		observedAt: number,
		observationVersion?: number,
	): Promise<boolean> {
		const repository = this.#liveRepositoryOf(provider, externalId);
		if (!repository) return false;
		const repositoryRow = this.#db
			.select({ installationId: schema.repositories.installationId })
			.from(schema.repositories)
			.where(eq(schema.repositories.id, repository))
			.get();
		const number = zodParse(positiveWhole, pullNumber);
		const to = zodParse(applicationState, state);
		const observed = zodParse(positiveWhole, observedAt);
		const admittedVersion =
			observationVersion === undefined
				? undefined
				: zodParse(evidencePullNumber, observationVersion);
		const known = this.#write(() => {
			const now = Date.now();
			if (moveStateNow(this.ctx.storage, now)) throw new Error(MOVING_MESSAGE);
			const read = this.#admitPullRequestRead(
				repository,
				repositoryRow?.installationId,
				externalId,
				number,
				admittedVersion,
			);
			if (!read) return false;
			const { version, admitted, reconciliationKey } = read;
			const lifecycleKey = pullRequestLifecycleKey(repository, number);
			const current = v.safeParse(pullRequestLifecycle, this.ctx.storage.kv.get(lifecycleKey));
			const lifecycle = orderedLifecycle(current.success ? current.output : null, {
				repository,
				number,
				state: to,
				observedAt: observed,
				observationVersion: version,
			});
			this.ctx.storage.kv.put(lifecycleKey, lifecycle);
			const effective = lifecycle.state;
			this.#settleEvidenceRetention(repository, number, effective, now);
			if (
				admitted?.connection !== undefined &&
				reconciliationKey &&
				lifecycle.observationVersion === version &&
				lifecycle.state === to &&
				lifecycle.observedAt === observed
			) {
				const work = v.safeParse(
					pullRequestReconciliation,
					this.ctx.storage.kv.get(reconciliationKey),
				);
				if (work.success && work.output.observationVersion === version)
					this.deletePullRequestReconciliation(reconciliationKey);
			}
			return recordPullRequest(this.#db, repository, number, effective, now);
		});
		// A merge queues a scan of the repository, for drift.
		await this.#scheduleAlarm();
		return known;
	}

	/**
	 * Records the normalized receipt of a signed pull_request_review delivery for a repository
	 * of this workspace. Extraction evidence only: it admits and starts nothing. False when the
	 * repository is not the workspace's own, or the exact delivery is already recorded.
	 */
	/**
	 * Records the immutable intake evidence of a signed review delivery: the workspace's own
	 * repository, the installation connection lifetime and the signed submission time, once.
	 * A binding that no longer matches the current connection lifetime, a repository the
	 * connection no longer reaches, a move or a deletion is refused; earlier rows are never
	 * updated, and what they do not know stays unknown. Extraction evidence only: it admits
	 * and starts nothing.
	 */
	async recordPullRequestReview(
		provider: string,
		externalId: string,
		installationId: string,
		pullNumber: number,
		reviewCommit: string,
		reviewId: string,
		reviewerId: string,
		connection: string,
		submittedAt: number | null,
	): Promise<boolean> {
		const installation = zodParse(registryKey, installationId);
		const external = zodParse(registryKey, externalId);
		const which = zodParse(repositoryProvider, provider);
		const number = zodParse(positiveWhole, pullNumber);
		const commit = zodParse(reviewedCommit, reviewCommit);
		// No canonical id, no receipt: refuse before insertion rather than throw downstream.
		const review = v.safeParse(canonicalGitHubId, reviewId);
		const reviewer = v.safeParse(canonicalGitHubId, reviewerId);
		if (!review.success || !reviewer.success) return false;
		const token = zodParse(registryKey, connection);
		const submitted = zodParse(v.nullable(reviewTimestamp), submittedAt);
		return this.#write(() => {
			if (moveStateNow(this.ctx.storage, Date.now()) || this.workspaceIsDeleted()) return false;
			const repository = this.#db
				.select({ id: schema.repositories.id })
				.from(schema.repositories)
				.where(
					and(
						eq(schema.repositories.provider, which),
						eq(schema.repositories.externalId, external),
						eq(schema.repositories.installationId, installation),
						isNull(schema.repositories.removedAt),
					),
				)
				.get()?.id;
			if (!repository) return false;
			// A stale binding is refused outright: a retired token, a removed one, a live scope
			// held by a newer token, or the wait of a removal that has not recorded its retirement
			// yet. What the registry simply cannot confirm — no scope yet, or only another token's
			// removal — is still recorded for the deduplication it is, but its provenance stays
			// unknown rather than trusted from the caller.
			if (this.ctx.storage.kv.get(`check-evidence-retired:${installation}:${token}`)) return false;
			if (this.#evidenceDisconnecting.has(installation)) return false;
			const scope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(
				`check-evidence-connection:${installation}`,
			);
			if (scope && !scope.removed && scope.token !== token) return false;
			if (scope?.token === token && scope.removed) return false;
			const confirmed = scope !== undefined && !scope.removed && scope.token === token;
			return recordReviewReceipt(this.#db, {
				id: crypto.randomUUID(),
				provider,
				repositoryExternalId: external,
				pullNumber: number,
				reviewCommit: commit,
				reviewId: review.output,
				reviewerId: reviewer.output,
				now: Date.now(),
				installationConnection: confirmed ? token : null,
				repositoryId: confirmed ? repository : null,
				submittedAt: submitted,
				evidenceEpoch: confirmed ? this.#evidenceLifetime(installation, external) : null,
			});
		});
	}
}
