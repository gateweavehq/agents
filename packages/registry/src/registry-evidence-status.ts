import {
	CHECK_EVIDENCE_STATUS_CONTEXT,
	createCommitStatus,
	GitHubError,
	observedPullRequest,
	openPullRequestsForHead,
	sharedApp,
} from "@gateweave/agents-github";
import { zodParse } from "@gateweave/agents-model/schema";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema";
import { evidenceHead, evidencePullNumber } from "./inline-checks";
import { GITHUB_NOT_SET_UP, githubSetUp, type SourceEnv } from "./sources";
import type { Db } from "./state";

export function evidenceKey(repository: string, number: number, head: string): string {
	return `pull-request-evidence:${repository}:${zodParse(evidencePullNumber, number)}:${zodParse(evidenceHead, head)}`;
}

/** A job is given up a day after it was queued, whatever GitHub answered meanwhile. */
const EVIDENCE_STATUS_LIFETIME_MS = 86_400_000;
/** How long a refused installation takes no new jobs, and so how often its refusal is logged. */
const EVIDENCE_STATUS_REFUSAL_MS = 86_400_000;
/**
 * Answers that do not heal by retrying: the app lacks a permission (403, or 422 on the token
 * request), the installation or repository is gone (404), or the app's key is refused (401).
 */
const REFUSED = new Set([401, 403, 404, 422]);

export type EvidenceStatusRefusal = { status: number; message: string; at: number };

export type EvidenceStatusWork = {
	externalId: string;
	head: string;
	repositoryId: string;
	installationId: string;
	lifetime?: string;
	owner: string;
	name: string;
	attempts: number;
	nextAt: number;
	version: string;
	hints: number[];
	overflow: boolean;
	overflowAt?: number;
	/** When this job was queued. Jobs queued before it was recorded get it at their next send. */
	queuedAt?: number;
};

type EvidenceStatusDeps = {
	storage: DurableObjectStorage;
	db: Db;
	env: () => SourceEnv;
	moving: () => boolean;
	workspaceIsDeleted: () => boolean;
	liveRepositoryOf: (externalId: string) => string | null;
	scheduleAlarm: () => Promise<void>;
	evidenceLifetimeOf: (installationId: string, externalId?: string) => string;
	disconnecting: Map<string, { token?: string; promise: Promise<void> }>;
	publishing: Map<string, Promise<boolean>>;
	posts: Map<string, Set<Promise<void>>>;
};

/** The trusted GitHub check-evidence status queue of one registry. */
export class RegistryEvidenceStatus {
	readonly #storage: DurableObjectStorage;
	readonly #db: Db;
	readonly #env: () => SourceEnv;
	readonly #moving: () => boolean;
	readonly #workspaceIsDeleted: () => boolean;
	readonly #liveRepositoryOf: (externalId: string) => string | null;
	readonly #scheduleAlarm: () => Promise<void>;
	readonly #evidenceLifetimeOf: (installationId: string, externalId?: string) => string;
	readonly #disconnecting: Map<string, { token?: string; promise: Promise<void> }>;
	readonly #publishing: Map<string, Promise<boolean>>;
	readonly #posts: Map<string, Set<Promise<void>>>;
	readonly #evidenceStatusPrefix = "check-evidence-status-work:";
	readonly #evidenceAckPrefix = "check-evidence-status-ack:";
	readonly #refusalPrefix = "check-evidence-status-refused:";

	constructor(deps: EvidenceStatusDeps) {
		this.#storage = deps.storage;
		this.#db = deps.db;
		this.#env = deps.env;
		this.#moving = deps.moving;
		this.#workspaceIsDeleted = deps.workspaceIsDeleted;
		this.#liveRepositoryOf = deps.liveRepositoryOf;
		this.#scheduleAlarm = deps.scheduleAlarm;
		this.#evidenceLifetimeOf = deps.evidenceLifetimeOf;
		this.#disconnecting = deps.disconnecting;
		this.#publishing = deps.publishing;
		this.#posts = deps.posts;
	}

	#nonGreenEvidenceAck(
		externalId: string,
		head: string,
		route: { id: string; installationId: string | null; owner: string; name: string },
	): boolean {
		const ack = this.#storage.kv.get<{
			state: string;
			context: string;
			repositoryId: string;
			installationId: string;
			owner: string;
			name: string;
			lifetime?: string;
		}>(`${this.#evidenceAckPrefix}${externalId}:${head}`);
		return (
			(ack?.state === "pending" || ack?.state === "failure") &&
			ack.context === CHECK_EVIDENCE_STATUS_CONTEXT &&
			ack.repositoryId === route.id &&
			ack.installationId === route.installationId &&
			ack.owner === route.owner &&
			ack.name === route.name &&
			(ack.lifetime ?? "") === this.#evidenceLifetimeOf(route.installationId ?? "", externalId)
		);
	}
	/** The installation's recent refusal, if GitHub refused it within the last day. */
	refusal(installationId: string): EvidenceStatusRefusal | null {
		const refusal = this.#storage.kv.get<EvidenceStatusRefusal>(
			`${this.#refusalPrefix}${installationId}`,
		);
		return refusal && Date.now() - refusal.at < EVIDENCE_STATUS_REFUSAL_MS ? refusal : null;
	}
	/** Records a refusal once a day per installation, and logs it with GitHub's answer then. */
	#refused(installationId: string, error: GitHubError): void {
		if (this.refusal(installationId)) return;
		this.#storage.kv.put(`${this.#refusalPrefix}${installationId}`, {
			status: error.status,
			message: error.message,
			at: Date.now(),
		} satisfies EvidenceStatusRefusal);
		console.error(
			`GitHub refused the check evidence status for installation ${installationId} (${error.status}): ${error.message}. No new status jobs for this installation for 24 hours; does the app have "Commit statuses: read and write"?`,
		);
	}
	statusWork() {
		return this.#storage.kv.list<{
			externalId: string;
			head: string;
			repositoryId: string;
			installationId: string;
			lifetime?: string;
			owner: string;
			name: string;
			attempts: number;
			nextAt: number;
			version: string;
			hints: number[];
			overflow: boolean;
			overflowAt?: number;
		}>({ prefix: this.#evidenceStatusPrefix });
	}
	/**
	 * Queues the status of a head. A route refresh (`refresh`) keeps the job's age, so renaming a
	 * repository does not give a waiting job another day; anything else starts a new day.
	 */
	queue(
		externalId: string,
		head: string,
		number?: number,
		{ refresh = false }: { refresh?: boolean } = {},
	): string | null {
		const key = `${this.#evidenceStatusPrefix}${externalId}:${head}`;
		const repositoryId = this.#liveRepositoryOf(externalId);
		const repository = repositoryId
			? this.#db
					.select()
					.from(schema.repositories)
					.where(eq(schema.repositories.id, repositoryId))
					.get()
			: undefined;
		if (!repository?.installationId || this.#disconnecting.has(repository.installationId))
			return null;
		if (this.refusal(repository.installationId)) return null;
		const previous = this.#storage.kv.get<{
			hints: number[];
			overflow: boolean;
			overflowAt?: number;
			repositoryId: string;
			installationId: string;
			lifetime?: string;
			owner?: string;
			name?: string;
			queuedAt?: number;
		}>(key);
		const same =
			previous?.repositoryId === repository.id &&
			previous.installationId === repository.installationId &&
			(previous.lifetime ?? "") === this.#evidenceLifetimeOf(repository.installationId, externalId);
		const routeSame =
			same && previous.owner === repository.owner && previous.name === repository.name;
		const retiredOverflow =
			routeSame &&
			previous.overflowAt !== undefined &&
			Date.now() - previous.overflowAt >= 86_400_000 &&
			this.#nonGreenEvidenceAck(externalId, head, repository);
		const hints = same && !retiredOverflow ? [...previous.hints] : [];
		let overflow = same && !retiredOverflow ? previous.overflow : false;
		let overflowAt = overflow ? (previous?.overflowAt ?? Date.now()) : undefined;
		if (number !== undefined && !hints.includes(number)) {
			if (hints.length < 32) hints.push(number);
			else {
				overflow = true;
				overflowAt ??= Date.now();
			}
		}
		this.#storage.kv.put(key, {
			externalId,
			head,
			repositoryId: repository.id,
			installationId: repository.installationId,
			lifetime: this.#evidenceLifetimeOf(repository.installationId, externalId),
			owner: repository.owner,
			name: repository.name,
			attempts: 0,
			nextAt: Date.now(),
			version: crypto.randomUUID(),
			hints,
			overflow,
			overflowAt,
			queuedAt: (refresh ? previous?.queuedAt : undefined) ?? Date.now(),
		});
		return key;
	}

	/** Persist the intent before any GitHub I/O. */
	async enqueueEvidenceStatus(
		externalId: string,
		head: string,
		number?: number,
	): Promise<"accepted" | "skipped" | "moving"> {
		if (
			!/^[0-9a-f]{40}$/.test(head) ||
			(number !== undefined && (!Number.isSafeInteger(number) || number < 1))
		)
			return "skipped";
		if (!githubSetUp(this.#env())) return "skipped";
		if (this.#moving()) return "moving";
		const liveId = this.#liveRepositoryOf(externalId);
		const live = liveId
			? this.#db.select().from(schema.repositories).where(eq(schema.repositories.id, liveId)).get()
			: undefined;
		if (live?.installationId && this.#disconnecting.has(live.installationId)) return "moving";
		if (!this.#liveRepositoryOf(externalId) || this.#workspaceIsDeleted()) return "skipped";
		if (!this.queue(externalId, head, number)) return "skipped";
		await this.#scheduleAlarm();
		return "accepted";
	}

	/** The webhook and runtime submit only a repository and exact SHA; evidence is read at send time. */
	async publishEvidenceStatus(
		externalId: string,
		head: string,
		number?: number,
	): Promise<"accepted" | "skipped" | "moving"> {
		return this.enqueueEvidenceStatus(externalId, head, number);
	}

	/** Whether GitHub was asked and answered. False for a job that had nothing to send. */
	async flush(key: string): Promise<boolean> {
		const before = this.#publishing.get(key) ?? Promise.resolve();
		const sending = before.catch(() => {}).then(() => this.#sendEvidenceStatus(key));
		this.#publishing.set(key, sending);
		try {
			return await sending;
		} finally {
			if (this.#publishing.get(key) === sending) this.#publishing.delete(key);
		}
	}

	async #sendEvidenceStatus(key: string): Promise<boolean> {
		const work = this.#storage.kv.get<{
			externalId: string;
			head: string;
			repositoryId: string;
			installationId: string;
			lifetime?: string;
			attempts: number;
			nextAt: number;
			version: string;
			hints: number[];
			overflow: boolean;
			overflowAt?: number;
			queuedAt?: number;
			owner: string;
			name: string;
		}>(key);
		if (!work || this.#moving() || this.#workspaceIsDeleted()) return false;
		if (work.nextAt > Date.now()) return false;
		// Before the route is read, so a stale route can neither renew an old job nor outlive a
		// refusal. A job queued before queuedAt was recorded gets its day from now, and keeps it.
		work.queuedAt ??= Date.now();
		if (
			Date.now() - work.queuedAt >= EVIDENCE_STATUS_LIFETIME_MS ||
			this.refusal(work.installationId)
		) {
			this.#dropEvidenceStatus(key, work.version);
			return false;
		}
		const repositoryId = this.#liveRepositoryOf(work.externalId);
		const repository = repositoryId
			? this.#db
					.select()
					.from(schema.repositories)
					.where(eq(schema.repositories.id, repositoryId))
					.get()
			: undefined;
		if (
			!repository ||
			repository.id !== work.repositoryId ||
			repository.installationId !== work.installationId ||
			(work.lifetime ?? "") !== this.#evidenceLifetimeOf(work.installationId, work.externalId) ||
			repository.owner !== work.owner ||
			repository.name !== work.name
		) {
			if (
				repository?.id === work.repositoryId &&
				repository.installationId === work.installationId &&
				(work.lifetime ?? "") === this.#evidenceLifetimeOf(work.installationId, work.externalId) &&
				!this.#disconnecting.has(work.installationId) &&
				this.#storage.kv.get<{ version: string }>(key)?.version === work.version
			) {
				this.#storage.kv.put(key, work);
				// A replacement refused here would leave the stale job due on every alarm.
				if (!this.queue(work.externalId, work.head, undefined, { refresh: true }))
					this.#dropEvidenceStatus(key, work.version);
				await this.#scheduleAlarm();
				return false;
			}
			this.#dropEvidenceStatus(key, work.version);
			return false;
		}
		try {
			if (work.overflow && work.overflowAt === undefined) {
				work.overflowAt = Date.now();
				this.#storage.kv.put(key, work);
			}
			if (
				work.overflowAt !== undefined &&
				Date.now() - work.overflowAt >= 86_400_000 &&
				this.#nonGreenEvidenceAck(work.externalId, work.head, repository)
			) {
				this.#finishEvidenceStatus(key, work.version);
				return false;
			}
			const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: privateKey } = this.#env();
			if (!appId || !privateKey) throw new Error(GITHUB_NOT_SET_UP);
			const app = sharedApp({ appId, privateKey });
			const token = await app.repositoryToken(repository.installationId, work.externalId, {
				pull_requests: "read",
				statuses: "write",
			});
			const name = { owner: repository.owner, name: repository.name };
			const listed = await openPullRequestsForHead(token, name, work.head);
			let observed = listed.complete && !work.overflow;
			const retired: number[] = [];
			if (listed.complete && !work.overflow)
				for (const number of work.hints) {
					if (listed.pulls.some((pull) => pull.number === number)) continue;
					const direct = await observedPullRequest(token, name, number);
					if (!direct || (direct.state === "open" && direct.head === work.head)) {
						observed = false;
						continue;
					}
					retired.push(number);
				}
			if (retired.length && this.#evidenceCurrent(key, work)) {
				work.hints = work.hints.filter((number) => !retired.includes(number));
				this.#storage.kv.put(key, work);
			}
			let state: "success" | "pending" | "failure" = "pending";
			let description = "Gateweave could not verify all open pull requests for this head";
			if (
				listed.complete &&
				listed.pulls.some(
					(pull) =>
						pull.headRepoId === work.externalId &&
						/^gateweave\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
							pull.headRef,
						) &&
						this.#storage.kv.get<boolean>(evidenceKey(repository.id, pull.number, work.head)) ===
							true,
				)
			) {
				state = "failure";
				description = "Gateweave is missing the check-edit evidence's why";
			} else if (
				observed &&
				listed.complete &&
				listed.pulls.length === 0 &&
				work.hints.length === 0
			) {
				state = "failure";
				description = "No open pull request was found for this head";
			} else if (
				observed &&
				listed.complete &&
				listed.pulls.length > 0 &&
				listed.pulls.every((pull) => pull.headRepoId !== null)
			) {
				const gated = listed.pulls.filter(
					(pull) =>
						pull.headRepoId === work.externalId &&
						/^gateweave\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
							pull.headRef,
						),
				);
				const evidence = gated.map(
					(pull) =>
						this.#storage.kv.get<boolean>(evidenceKey(repository.id, pull.number, work.head)) ??
						null,
				);
				if (evidence.includes(true)) {
					state = "failure";
					description = "Gateweave is missing the check-edit evidence's why";
				} else if (evidence.every((value) => value === false)) {
					state = "success";
					description = gated.length
						? "Gateweave recorded the check-edit evidence"
						: "No Gateweave check-edit evidence is required";
				} else {
					description = "Gateweave is still recording check-edit evidence";
				}
			}
			if (!this.#evidenceCurrent(key, work)) return false;
			const ackKey = `${this.#evidenceAckPrefix}${work.externalId}:${work.head}`;
			const intent = {
				state,
				description,
				context: CHECK_EVIDENCE_STATUS_CONTEXT,
				repositoryId: work.repositoryId,
				installationId: work.installationId,
				owner: work.owner,
				name: work.name,
				lifetime: work.lifetime ?? "",
			};
			const acknowledged = this.#storage.kv.get<typeof intent>(ackKey);
			if (
				!acknowledged ||
				Object.entries(intent).some(
					([field, value]) => acknowledged[field as keyof typeof intent] !== value,
				)
			) {
				// A superseded POST may still reach GitHub. The old acknowledgement cannot suppress its correction.
				this.#storage.kv.delete(ackKey);
				const posting = createCommitStatus(token, name, work.head, {
					state,
					description,
					context: CHECK_EVIDENCE_STATUS_CONTEXT,
				});
				let posts = this.#posts.get(work.installationId);
				if (!posts) {
					posts = new Set();
					this.#posts.set(work.installationId, posts);
				}
				posts.add(posting);
				try {
					await posting;
				} finally {
					posts.delete(posting);
					if (posts.size === 0) this.#posts.delete(work.installationId);
				}
				if (this.#evidenceCurrent(key, work)) this.#storage.kv.put(ackKey, intent);
			}
			if (state === "pending") await this.#retryEvidenceStatus(key, work);
			else this.#finishEvidenceStatus(key, work.version);
			return true;
		} catch (error) {
			if (error instanceof GitHubError && REFUSED.has(error.status) && !error.rateLimited) {
				this.#refused(work.installationId, error);
				this.#dropEvidenceStatus(key, work.version);
				// A token of ours that GitHub does not take is this server's fault, and is told of.
				if (error.status === 401) throw error;
				return true;
			}
			await this.#retryEvidenceStatus(key, work);
			throw error;
		}
	}
	#evidenceCurrent(
		key: string,
		work: {
			version: string;
			externalId: string;
			repositoryId: string;
			installationId: string;
			lifetime?: string;
			owner: string;
			name: string;
		},
	): boolean {
		if (this.#moving() || this.#workspaceIsDeleted()) return false;
		if (this.#storage.kv.get<{ version: string }>(key)?.version !== work.version) return false;
		if (this.#liveRepositoryOf(work.externalId) !== work.repositoryId) return false;
		const repository = this.#db
			.select()
			.from(schema.repositories)
			.where(eq(schema.repositories.id, work.repositoryId))
			.get();
		return (
			repository?.installationId === work.installationId &&
			(work.lifetime ?? "") === this.#evidenceLifetimeOf(work.installationId, work.externalId) &&
			!this.#disconnecting.has(work.installationId) &&
			repository.owner === work.owner &&
			repository.name === work.name
		);
	}
	async #retryEvidenceStatus(
		key: string,
		work: {
			externalId: string;
			head: string;
			repositoryId: string;
			installationId: string;
			lifetime?: string;
			attempts: number;
			nextAt: number;
			version: string;
			hints: number[];
			overflow: boolean;
			overflowAt?: number;
			queuedAt?: number;
			owner: string;
			name: string;
		},
	): Promise<void> {
		if (!this.#evidenceCurrent(key, work)) return;
		this.#storage.kv.put(key, {
			...work,
			attempts: Math.min(work.attempts + 1, 4),
			nextAt: Date.now() + Math.min(30_000 * 4 ** work.attempts, 3_600_000),
		});
		await this.#scheduleAlarm();
	}
	/** Deletes this exact version of a job, whatever its route, unless newer work replaced it. */
	#dropEvidenceStatus(key: string, version: string): void {
		if (this.#moving() || this.#storage.kv.get<{ version: string }>(key)?.version !== version)
			return;
		this.#storage.kv.delete(key);
	}
	#finishEvidenceStatus(key: string, version: string): void {
		const work = this.#storage.kv.get<{
			version: string;
			externalId: string;
			repositoryId: string;
			installationId: string;
			lifetime?: string;
			owner: string;
			name: string;
		}>(key);
		if (!work || !this.#evidenceCurrent(key, work) || work.version !== version) return;
		this.#storage.kv.delete(key);
	}
}
