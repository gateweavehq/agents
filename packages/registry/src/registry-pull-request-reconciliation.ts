/**
 * The registry's side of pull request reconciliation: an installation's inventory queues the
 * lifecycles it can no longer trust, and the alarm reads them from GitHub. What other areas also
 * use stays on `RegistryDO`, which is handed in.
 */
import { pullRequest, sharedApp } from "@gateweave/agents-github";
import {
	registryRowId as id,
	installationRepositories,
	type RepositoryInput,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { and, eq, isNull } from "drizzle-orm";
import * as v from "valibot";
import * as schema from "./db/schema";
import { positiveWhole, requestId, textAtMost } from "./inline-checks";
import { MOVING_MESSAGE, moveStateNow } from "./move";
import {
	type PullRequestObservation,
	type PullRequestReconciliation,
	pullRequestLifecycle,
	pullRequestObservation,
	pullRequestReconciliation,
} from "./registry-do-checks";
import type { RegistryEvidenceStatus } from "./registry-evidence-status";
import { externalRepositoryId, registryKey } from "./registry-keys";
import {
	mergedEvidenceKey,
	PULL_REQUEST_RECONCILIATION_DUE_PREFIX,
	PULL_REQUEST_RECONCILIATION_PREFIX,
	pullRequestLifecycleKey,
	pullRequestObservationVersionKey,
	pullRequestReconciliationDueAt,
	pullRequestReconciliationKey,
} from "./registry-pull-request-keys";
import { reconcileInstallation } from "./scans";
import type { SourceEnv } from "./sources";
import type { Db } from "./state";

const PULL_REQUEST_RECONCILIATIONS_PER_ALARM = 4;
const PULL_REQUEST_RECONCILIATION_INDEX_SCAN = 16;
const PULL_REQUEST_RECONCILIATION_ATTEMPTS = 5;

function pullRequestReconciliationDelay(attempts: number): number {
	return Math.min(30_000 * 4 ** attempts, 3_600_000);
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
	advanceRepositoryEvidenceEpoch: (externalId: string) => void;
	pullRequestConnectionCurrent: (
		installationId: string,
		externalId: string,
		connection: string,
		lifetime: string,
	) => boolean;
	writePullRequestReconciliation: (key: string, work: PullRequestReconciliation) => void;
	deletePullRequestReconciliation: (key: string) => void;
	recordPullRequest: (
		provider: string,
		externalId: string,
		pullNumber: number,
		state: string,
		observedAt: number,
		observationVersion?: number,
	) => Promise<boolean>;
}

export class RegistryPullRequestReconciliation {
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
	readonly #advanceRepositoryEvidenceEpoch: Host["advanceRepositoryEvidenceEpoch"];
	readonly #pullRequestConnectionCurrent: Host["pullRequestConnectionCurrent"];
	readonly #writePullRequestReconciliation: Host["writePullRequestReconciliation"];
	readonly #deletePullRequestReconciliation: Host["deletePullRequestReconciliation"];
	private readonly recordPullRequest: Host["recordPullRequest"];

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
		this.#advanceRepositoryEvidenceEpoch = host.advanceRepositoryEvidenceEpoch;
		this.#pullRequestConnectionCurrent = host.pullRequestConnectionCurrent;
		this.#writePullRequestReconciliation = host.writePullRequestReconciliation;
		this.#deletePullRequestReconciliation = host.deletePullRequestReconciliation;
		this.recordPullRequest = host.recordPullRequest;
	}

	private get env() {
		return this.#env();
	}

	/** Also queues a scan of the repositories that need one. */
	async reconcileInstallation(
		installationId: string,
		inputs: RepositoryInput[],
		connection?: string,
		generation?: string,
	): Promise<string[]> {
		const installation = zodParse(id, installationId);
		const token = connection === undefined ? undefined : zodParse(textAtMost(100), connection);
		const request = generation === undefined ? undefined : zodParse(requestId, generation);
		const data = zodParse(installationRepositories(installation), inputs);
		if (this.#evidenceDisconnecting.has(installation)) return [];
		const scopeKey = `check-evidence-connection:${installation}`;
		const retiredKey = token && `check-evidence-retired:${installation}:${token}`;
		const scope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(scopeKey);
		if (token && scope && scope.token !== token && !scope.removed) return [];
		if (token && scope?.token === token && scope.removed) return [];
		if (retiredKey && this.ctx.storage.kv.get(retiredKey)) return [];
		const result = this.#write((): string[] | null => {
			if (moveStateNow(this.ctx.storage, Date.now())) throw new Error(MOVING_MESSAGE);
			if (this.workspaceIsDeleted()) throw new Error("This workspace was deleted");
			if (this.#evidenceDisconnecting.has(installation)) return null;
			const currentScope = this.ctx.storage.kv.get<{ token: string; removed: boolean }>(scopeKey);
			if (token && currentScope && currentScope.token !== token && !currentScope.removed)
				return null;
			if (token && currentScope?.token === token && currentScope.removed) return null;
			if (retiredKey && this.ctx.storage.kv.get(retiredKey)) return null;
			if (request) {
				const latest = this.ctx.storage.kv.get<{ token: string; generation: string }>(
					`check-evidence-inventory:${installation}`,
				);
				if (latest?.token !== token || latest?.generation !== request) return null;
			}
			const live = this.#db
				.select({ externalId: schema.repositories.externalId })
				.from(schema.repositories)
				.where(
					and(
						eq(schema.repositories.installationId, installation),
						eq(schema.repositories.provider, "github"),
						isNull(schema.repositories.removedAt),
					),
				)
				.all();
			const liveBefore = new Set(live.map((repository) => repository.externalId));
			const kept = new Set(data.map((repository) => repository.externalId));
			for (const repository of live) {
				if (!kept.has(repository.externalId))
					this.#advanceRepositoryEvidenceEpoch(repository.externalId);
			}
			if (token) this.ctx.storage.kv.put(scopeKey, { token, removed: false });
			// A row can move directly between installations before the old inventory sees its
			// departure. Its evidence must stay stale if the row later returns to the old one.
			const now = Date.now();
			const ids = reconcileInstallation(this.#db, installation, data, now, (externalId) =>
				this.#advanceRepositoryEvidenceEpoch(externalId),
			);
			// Synchronizing a repository back after disconnected time must not trust a lifecycle
			// fence recorded before the gap. Queue its provider reconciliation atomically with the
			// inventory that made the repository live again.
			for (const [index, input] of data.entries()) {
				const repositoryId = input.provider === "github" ? ids[index] : undefined;
				if (!repositoryId || liveBefore.has(input.externalId)) continue;
				const numbers = new Set<number>();
				const prefix = `pull-request-lifecycle:${repositoryId}:`;
				for (const [key] of this.ctx.storage.kv.list({ prefix })) {
					const number = Number(key.slice(prefix.length));
					if (Number.isSafeInteger(number) && number > 0) numbers.add(number);
				}
				const queuedPrefix = `${PULL_REQUEST_RECONCILIATION_PREFIX}${installation}:${input.externalId}:`;
				for (const [key] of this.ctx.storage.kv.list({ prefix: queuedPrefix })) {
					const number = Number(key.slice(queuedPrefix.length));
					if (Number.isSafeInteger(number) && number > 0) numbers.add(number);
				}
				for (const number of numbers) {
					const lifecycle = v.safeParse(
						pullRequestLifecycle,
						this.ctx.storage.kv.get(pullRequestLifecycleKey(repositoryId, number)),
					);
					const reconcileKey = pullRequestReconciliationKey(installation, input.externalId, number);
					const alreadyQueued = this.ctx.storage.kv.get(reconcileKey) !== undefined;
					// A repository that stayed live needs no new work. When it returns after a gap,
					// only an unresolved job or an unmerged closed fence is uncertain enough to read.
					if (!alreadyQueued && (!lifecycle.success || lifecycle.output.state !== "closed"))
						continue;
					if (this.ctx.storage.kv.get(mergedEvidenceKey(repositoryId, number)) === true) continue;
					this.#writePullRequestReconciliation(reconcileKey, {
						installationId: installation,
						externalId: input.externalId,
						number,
						attempts: 0,
						nextAt: now,
						version: crypto.randomUUID(),
						...(token
							? {
									connection: token,
									lifetime: this.#evidenceLifetime(installation, input.externalId),
								}
							: {}),
					});
				}
			}
			if (request) this.ctx.storage.kv.delete(`check-evidence-inventory:${installation}`);
			return ids;
		});
		if (result === null) return [];
		for (const [, work] of this.#evidenceStatus.statusWork()) {
			if (work.installationId !== installation) continue;
			const repositoryId = this.#liveRepositoryOf("github", work.externalId);
			const repository = repositoryId
				? this.#db
						.select()
						.from(schema.repositories)
						.where(eq(schema.repositories.id, repositoryId))
						.get()
				: undefined;
			if (
				repository?.id === work.repositoryId &&
				repository.installationId === installation &&
				(work.lifetime ?? "") === this.#evidenceLifetime(installation, work.externalId) &&
				(work.owner !== repository.owner || work.name !== repository.name)
			)
				this.#evidenceStatus.queue(work.externalId, work.head, undefined, { refresh: true });
		}
		await this.#scheduleAlarm();
		return result;
	}

	/** Queues a durable provider read for a lifecycle event whose ordering is not yet proved. */
	async enqueuePullRequestReconciliation(
		provider: string,
		externalId: string,
		installationId: string,
		pullNumber: number,
		connection?: string,
		observationVersion?: number,
	): Promise<boolean> {
		if (provider !== "github") return false;
		const installation = zodParse(id, installationId);
		const external = zodParse(externalRepositoryId, externalId);
		const number = zodParse(positiveWhole, pullNumber);
		const scopedObservation =
			observationVersion === undefined ? undefined : zodParse(positiveWhole, observationVersion);
		const scopedConnection =
			connection === undefined ? undefined : zodParse(registryKey, connection);
		const queued = this.#write(() => {
			if (moveStateNow(this.ctx.storage, Date.now())) throw new Error(MOVING_MESSAGE);
			const key = pullRequestReconciliationKey(installation, external, number);
			const previous = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
			if (
				scopedObservation !== undefined &&
				(!previous.success ||
					previous.output.observationVersion !== scopedObservation ||
					previous.output.connection !== scopedConnection)
			)
				return false;
			const work: PullRequestReconciliation = previous.success
				? {
						...previous.output,
						attempts: 0,
						nextAt: Date.now(),
						version: crypto.randomUUID(),
					}
				: {
						installationId: installation,
						externalId: external,
						number,
						attempts: 0,
						nextAt: Date.now(),
						version: crypto.randomUUID(),
					};
			delete work.suspendedAt;
			this.#writePullRequestReconciliation(key, work);
			return true;
		});
		if (!queued) return false;
		await this.#scheduleAlarm();
		return true;
	}

	async flushPullRequestReconciliations(now: number): Promise<void> {
		const due: [string, PullRequestReconciliation][] = [];
		for (const [indexKey, key] of [
			...this.ctx.storage.kv.list<string>({
				prefix: PULL_REQUEST_RECONCILIATION_DUE_PREFIX,
				limit: PULL_REQUEST_RECONCILIATION_INDEX_SCAN,
			}),
		]) {
			const work = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
			const at = pullRequestReconciliationDueAt(indexKey);
			if (!work.success || at === null || work.output.nextAt !== at) {
				this.ctx.storage.kv.delete(indexKey);
				continue;
			}
			if (work.output.nextAt > now) break;
			due.push([key, work.output]);
			if (due.length === PULL_REQUEST_RECONCILIATIONS_PER_ALARM) break;
		}
		let failed = 0;
		for (const [key, work] of due) {
			try {
				await this.#flushPullRequestReconciliation(key, work, now);
			} catch (error) {
				// GitHub's own failures put the work off. This left it due, which would bring the alarm
				// straight back.
				failed++;
				console.error("A pull request lifecycle was not reconciled", error);
			}
		}
		if (failed > 0) throw new Error(`${failed} pull request lifecycles were not reconciled`);
	}

	/** Reserves this alarm's provider read, retiring jobs whose connection lifetime is gone. */
	#reservePullRequestReconciliationObservation(
		key: string,
		work: PullRequestReconciliation,
		repositoryId: string,
	): number | null {
		return this.#write(() => {
			const latest = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
			if (!latest.success || latest.output.version !== work.version) return null;
			if (work.connection !== undefined && work.lifetime !== undefined) {
				if (
					!this.#pullRequestConnectionCurrent(
						work.installationId,
						work.externalId,
						work.connection,
						work.lifetime,
					)
				) {
					this.#deletePullRequestReconciliation(key);
					return null;
				}
			}
			const versionKey = pullRequestObservationVersionKey(repositoryId, work.number);
			const previous = v.safeParse(pullRequestObservation, this.ctx.storage.kv.get(versionKey));
			const legacy = this.ctx.storage.kv.get<number>(versionKey);
			const version =
				(previous.success ? previous.output.version : typeof legacy === "number" ? legacy : 0) + 1;
			this.ctx.storage.kv.put(versionKey, {
				repository: repositoryId,
				number: work.number,
				version,
				installationId: work.installationId,
				externalId: work.externalId,
				...(work.connection ? { connection: work.connection } : {}),
				...(work.lifetime !== undefined ? { lifetime: work.lifetime } : {}),
			} satisfies PullRequestObservation);
			this.#writePullRequestReconciliation(key, { ...work, observationVersion: version });
			return version;
		});
	}

	async #flushPullRequestReconciliation(
		key: string,
		work: PullRequestReconciliation,
		now: number,
	): Promise<void> {
		const retry = () => {
			const current = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
			if (!current.success || current.output.version !== work.version) return;
			// Ambiguous lifecycle order is retried durably, but a permanently unreachable route is
			// bounded; reconnection or a fresh signed event can admit a new scoped row.
			if (work.attempts + 1 >= PULL_REQUEST_RECONCILIATION_ATTEMPTS) {
				// Provider retries stop here, but the unresolved lifecycle fact must not be forgotten:
				// a fresh signed event or reconnect can resume this same scoped uncertainty.
				this.#writePullRequestReconciliation(key, {
					...current.output,
					attempts: work.attempts + 1,
					nextAt: now,
					suspendedAt: now,
				});
				return;
			}
			this.#writePullRequestReconciliation(key, {
				...current.output,
				attempts: work.attempts + 1,
				nextAt: now + pullRequestReconciliationDelay(work.attempts),
			});
		};
		const repositoryId = this.#liveRepositoryOf("github", work.externalId);
		const repository = repositoryId
			? this.#db
					.select()
					.from(schema.repositories)
					.where(eq(schema.repositories.id, repositoryId))
					.get()
			: undefined;
		const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: privateKey } = this.env as SourceEnv;
		if (
			!repository?.installationId ||
			repository.installationId !== work.installationId ||
			!appId ||
			!privateKey
		) {
			retry();
			return;
		}
		const observation = this.#reservePullRequestReconciliationObservation(key, work, repository.id);
		if (observation === null) return;
		let current: Awaited<ReturnType<typeof pullRequest>> = null;
		try {
			const app = sharedApp({ appId, privateKey });
			const token = await app.repositoryToken(repository.installationId, work.externalId, {
				pull_requests: "read",
			});
			current = await pullRequest(
				token,
				{ owner: repository.owner, name: repository.name },
				work.number,
			);
		} catch {
			current = null;
		}
		if (!current || current.updatedAt === undefined) {
			retry();
			return;
		}
		await this.recordPullRequest(
			"github",
			work.externalId,
			work.number,
			current.state,
			current.updatedAt,
			observation,
		);
		const latest = v.safeParse(pullRequestReconciliation, this.ctx.storage.kv.get(key));
		if (
			latest.success &&
			latest.output.version === work.version &&
			latest.output.observationVersion === observation
		)
			retry();
	}
}
