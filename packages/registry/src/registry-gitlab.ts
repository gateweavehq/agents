import type { PullRequest } from "@gateweave/agents-github";
import {
	type GitLabConnection,
	type GitLabConnectionInput,
	gitlabConnectionInput,
	gitlabPush,
	registryRowId as id,
	keyAddedBy,
	type ProviderRefusal,
} from "@gateweave/agents-model";
import { number, object, string, zodParse } from "@gateweave/agents-model/schema";
import { eq } from "drizzle-orm";
import * as v from "valibot";
import type { RepositoryWriter } from "./apply";
import * as schema from "./db/schema";
import {
	type GitLabAccess,
	GitLabError,
	type GitLabMergeRequest,
	gitlabBranchCommit,
	gitlabBranchHead,
	gitlabCommit,
	gitlabMergeRequest,
	gitlabOpenMergeRequest,
	gitlabOpenMergeRequestFrom,
	gitlabProjects,
	gitlabTexts,
	gitlabTree,
	gitlabUpdateMergeRequest,
	gitlabUser,
} from "./gitlab/client";
import {
	connectionCount,
	connectionRow,
	forgetConnection,
	gitlabExternalId,
	gitlabPlace,
	listConnections,
	MAX_GITLAB_CONNECTIONS,
	projectInputs,
	recordDelivery,
	recordSync,
} from "./gitlab/connections";
import { registryKey } from "./registry-keys";
import type { RepositorySource } from "./scanner";
import { reconcileInstallation, removeInstallation } from "./scans";
import type { Sealer } from "./secrets";
import { type SourceEnv, writerFor } from "./sources";
import type { Db } from "./state";
import { refused } from "./turn-refusals";

const TOO_MANY = `A workspace connects at most ${MAX_GITLAB_CONNECTIONS} GitLabs`;

type Write = <T>(fn: () => T) => T;
/** What a webhook delivery asks of the registry itself. */
type Deliveries = {
	requestScanOf(provider: string, externalId: string): Promise<boolean>;
	recordPullRequest(
		provider: string,
		externalId: string,
		pullNumber: number,
		state: string,
		observedAt: number,
	): Promise<boolean>;
};
type SealerOf = () => Promise<Sealer | { unavailable: string }>;
type OpenSealed = (
	sealer: Sealer,
	place: string,
	sealed: string,
) => Promise<{ plaintext: string; sealed: string }>;

/** The GitLab RPC area of one registry: connections, sync, webhook deliveries and scan sources. */
export class RegistryGitLab {
	readonly #db: Db;
	readonly #write: Write;
	readonly #sealerOf: SealerOf;
	readonly #open: OpenSealed;
	readonly #scheduleAlarm: () => Promise<void>;
	readonly #registry: Deliveries;

	constructor({
		db,
		write,
		sealerOf,
		open,
		scheduleAlarm,
		registry,
	}: {
		db: Db;
		write: Write;
		sealerOf: SealerOf;
		open: OpenSealed;
		scheduleAlarm: () => Promise<void>;
		registry: Deliveries;
	}) {
		this.#db = db;
		this.#write = write;
		this.#sealerOf = sealerOf;
		this.#open = open;
		this.#scheduleAlarm = scheduleAlarm;
		this.#registry = registry;
	}

	connections(): GitLabConnection[] {
		return listConnections(this.#db);
	}

	/**
	 * Connects a GitLab: the token is tried, and its projects become repositories, queued for a
	 * scan. Returns the secret token for the push webhook, which is shown this once.
	 */
	async connect(
		input: GitLabConnectionInput,
		by: string,
	): Promise<{ connection: GitLabConnection; webhookSecret: string } | ProviderRefusal> {
		const { baseUrl, token } = zodParse(gitlabConnectionInput, input);
		const creator = zodParse(keyAddedBy, by);
		if (connectionCount(this.#db) >= MAX_GITLAB_CONNECTIONS) {
			return refused(TOO_MANY);
		}
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return refused(sealer.unavailable);
		const access: GitLabAccess = { baseUrl, token };
		let account: string;
		let projects: Awaited<ReturnType<typeof gitlabProjects>>["projects"];
		try {
			account = await gitlabUser(access);
			projects = (await gitlabProjects(access)).projects;
		} catch (error) {
			return refused(gitlabMessage(error));
		}
		const connectionId = crypto.randomUUID();
		const webhookSecret = randomSecret();
		const sealedToken = await sealer.seal(gitlabPlace(connectionId, "token"), token);
		const sealedWebhookSecret = await sealer.seal(
			gitlabPlace(connectionId, "webhook"),
			webhookSecret,
		);
		const now = Date.now();
		// Both decided here, after the awaits, so that of two presses at once one connects.
		const tokenHint = token.slice(-4);
		const kept = this.#write((): ProviderRefusal | null => {
			if (connectionCount(this.#db) >= MAX_GITLAB_CONNECTIONS) return refused(TOO_MANY);
			const twin = listConnections(this.#db).some(
				(other) =>
					other.baseUrl === baseUrl &&
					other.account === account.slice(0, 255) &&
					other.tokenHint === tokenHint,
			);
			if (twin) {
				return refused(
					"This GitLab is already connected with this token. If its webhook secret was lost, make a new one on the connection.",
				);
			}
			this.#db
				.insert(schema.gitlabConnections)
				.values({
					id: connectionId,
					baseUrl,
					account: account.slice(0, 255),
					sealedToken,
					tokenHint,
					sealedWebhookSecret,
					createdBy: creator,
					createdAt: now,
					syncedAt: now,
				})
				.run();
			reconcileInstallation(
				this.#db,
				connectionId,
				projectInputs(connectionId, baseUrl, projects),
				now,
			);
			return null;
		});
		if (kept) return kept;
		await this.#scheduleAlarm();
		const connection = listConnections(this.#db).find((found) => found.id === connectionId);
		if (!connection) return refused("The connection was not kept");
		return { connection, webhookSecret };
	}

	/** Lists the connection's projects again: new ones are scanned, gone ones removed. */
	async sync(connectionId: string): Promise<GitLabConnection | ProviderRefusal> {
		const connection = zodParse(id, connectionId);
		const opened = await this.#access(connection);
		if ("status" in opened) return opened;
		const now = Date.now();
		try {
			const { projects } = await gitlabProjects(opened);
			this.#write(() => {
				reconcileInstallation(
					this.#db,
					connection,
					projectInputs(connection, opened.baseUrl, projects),
					now,
				);
				recordSync(this.#db, connection, { at: now, error: null });
			});
		} catch (error) {
			const message = gitlabMessage(error);
			this.#write(() => recordSync(this.#db, connection, { at: now, error: message }));
			return refused(message);
		}
		await this.#scheduleAlarm();
		return (
			listConnections(this.#db).find((found) => found.id === connection) ??
			refused("That GitLab is not connected")
		);
	}

	/** A new secret token for the push webhook, shown this once; the old one stops working. */
	async newWebhookSecret(connectionId: string): Promise<string | ProviderRefusal> {
		const connection = zodParse(id, connectionId);
		if (!connectionRow(this.#db, connection)) return refused("That GitLab is not connected");
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return refused(sealer.unavailable);
		const secret = randomSecret();
		const sealed = await sealer.seal(gitlabPlace(connection, "webhook"), secret);
		this.#write(() =>
			this.#db
				.update(schema.gitlabConnections)
				.set({ sealedWebhookSecret: sealed })
				.where(eq(schema.gitlabConnections.id, connection))
				.run(),
		);
		return secret;
	}

	/** Forgets the token. Its repositories are removed; what scans found stays for their return. */
	disconnect(connectionId: string): boolean {
		const connection = zodParse(id, connectionId);
		return this.#write(() => {
			removeInstallation(this.#db, connection, Date.now());
			return forgetConnection(this.#db, connection);
		});
	}

	/**
	 * A delivery from GitLab's webhook. The secret token must match before anything is read. A push
	 * to a project's default branch then queues its scan, and a merge request event follows the
	 * state of the merge request that applies a setup. "unknown" and "unauthorized" answer the same
	 * to the sender.
	 */
	async delivery(
		connectionId: string,
		secretToken: string,
		event: unknown,
	): Promise<"unknown" | "unauthorized" | "ignored" | "queued"> {
		const connection = v.safeParse(registryKey, connectionId);
		const row = connection.success ? connectionRow(this.#db, connection.output) : null;
		if (!row) return "unknown";
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return "unauthorized";
		let expected: string;
		try {
			expected = (await this.#open(sealer, gitlabPlace(row.id, "webhook"), row.sealedWebhookSecret))
				.plaintext;
		} catch {
			return "unauthorized";
		}
		if (!(await sameSecret(expected, String(secretToken)))) return "unauthorized";
		this.#write(() => recordDelivery(this.#db, row.id, Date.now()));
		const merge = v.safeParse(gitlabMergeRequestEvent, event);
		if (merge.success) {
			const { object_attributes: request, project } = merge.output;
			const updated = Date.parse(request.updated_at ?? "");
			const known = await this.#registry.recordPullRequest(
				"gitlab",
				gitlabExternalId(row.baseUrl, String(project.id)),
				request.iid,
				// "locked" is a merge under way: the request stays open until it ends.
				request.state === "merged" ? "merged" : request.state === "closed" ? "closed" : "open",
				Number.isFinite(updated) && updated > 0 ? updated : Date.now(),
			);
			return known ? "queued" : "ignored";
		}
		const push = v.safeParse(gitlabPush, event);
		if (!push.success) return "ignored";
		const { ref, after, project } = push.output;
		// Only the default branch is scanned. A push that deletes the branch has nothing to read.
		if (ref !== `refs/heads/${project.default_branch}` || /^0+$/.test(after)) return "ignored";
		const queued = await this.#registry.requestScanOf(
			"gitlab",
			gitlabExternalId(row.baseUrl, String(project.id)),
		);
		return queued ? "queued" : "ignored";
	}

	/** Where a scan reads a GitLab repository from, or why it cannot. */
	async source(
		repository: schema.RepositoryRow,
	): Promise<RepositorySource | { unavailable: string }> {
		if (repository.installationId === null) {
			return { unavailable: "No GitLab connection reaches this repository" };
		}
		const access = await this.#access(repository.installationId);
		if ("status" in access) return { unavailable: access.message };
		const projectId = projectOf(repository);
		const wrap = async <T>(read: () => Promise<T>) => {
			try {
				return await read();
			} catch (error) {
				throw new Error(gitlabMessage(error));
			}
		};
		return {
			head: () => wrap(() => gitlabBranchHead(access, projectId, repository.defaultBranch)),
			files: (tree) => wrap(() => gitlabTree(access, projectId, tree)),
			texts: (blobIds) => wrap(() => gitlabTexts(access, projectId, blobIds)),
		};
	}

	/** Where a setup is written into the repository, on whichever host has it. */
	async writerFor(
		repository: schema.RepositoryRow,
		env: SourceEnv,
	): Promise<RepositoryWriter | { unavailable: string }> {
		return repository.provider === "gitlab" ? this.#writer(repository) : writerFor(env, repository);
	}

	/**
	 * Where a setup is written into a GitLab repository: commits made straight onto the branch,
	 * and merge requests in place of pull requests, numbered by their iid. The connection's token
	 * needs the api scope for this, which scanning does not. Errors stay `GitLabError`s, which
	 * an apply puts into words.
	 */
	async #writer(
		repository: schema.RepositoryRow,
	): Promise<RepositoryWriter | { unavailable: string }> {
		if (repository.installationId === null) {
			return { unavailable: "No GitLab connection reaches this repository" };
		}
		const access = await this.#access(repository.installationId);
		if ("status" in access) return { unavailable: access.message };
		const projectId = projectOf(repository);
		const { defaultBranch } = repository;
		const noLooseCommits = async (): Promise<never> => {
			throw new Error("GitLab commits are made onto a branch");
		};
		return {
			head: () => gitlabBranchHead(access, projectId, defaultBranch),
			files: (tree) => gitlabTree(access, projectId, tree),
			texts: (blobIds) => gitlabTexts(access, projectId, blobIds),
			commit: noLooseCommits,
			createBranch: noLooseCommits,
			moveBranch: noLooseCommits,
			onBranch: {
				commit: (input) => gitlabCommit(access, projectId, input),
				openRequest: async (branch) => {
					const found = await gitlabOpenMergeRequestFrom(access, projectId, branch, defaultBranch);
					return found ? asPullRequest(found) : null;
				},
			},
			branchCommit: (branch) => gitlabBranchCommit(access, projectId, branch),
			openPullRequest: async ({ title, body, head }) =>
				asPullRequest(
					await gitlabOpenMergeRequest(access, projectId, {
						sourceBranch: head,
						targetBranch: defaultBranch,
						title,
						description: body,
					}),
				),
			pullRequest: async (number) => {
				const found = await gitlabMergeRequest(access, projectId, number);
				return found ? asPullRequest(found) : null;
			},
			updatePullRequest: async (number, { title, body }) =>
				asPullRequest(
					await gitlabUpdateMergeRequest(access, projectId, number, { title, description: body }),
				),
		};
	}

	/** The connection's address and opened token, for this request's memory only. */
	async #access(connectionId: string): Promise<GitLabAccess | ProviderRefusal> {
		const row = connectionRow(this.#db, connectionId);
		if (!row) return refused("That GitLab is not connected");
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return refused(sealer.unavailable);
		try {
			const opened = await this.#open(sealer, gitlabPlace(row.id, "token"), row.sealedToken);
			return { baseUrl: row.baseUrl, token: opened.plaintext };
		} catch {
			return refused("The GitLab token can no longer be opened; connect the GitLab again");
		}
	}
}

/** A GitLab repository's project id: its external id is the host, a colon, then the id. */
function projectOf(repository: schema.RepositoryRow): string {
	return repository.externalId.slice(repository.externalId.lastIndexOf(":") + 1);
}

/** A merge request in the shape a setup's application keeps for a pull request. */
function asPullRequest(found: GitLabMergeRequest): PullRequest {
	return {
		number: found.iid,
		url: found.url,
		title: found.title,
		state: found.state,
		head: found.head,
		headRef: found.headRef,
	};
}

/** The part of GitLab's merge request event that follows an application's state. */
const gitlabMergeRequestEvent = object({
	object_kind: v.literal("merge_request"),
	object_attributes: object({
		iid: v.pipe(number(), v.integer(), v.minValue(1)),
		state: string(),
		updated_at: v.nullish(string()),
	}),
	project: object({ id: number() }),
});

/** GitLab's own words where they help a person, and a plain failure otherwise. */
function gitlabMessage(error: unknown): string {
	if (error instanceof GitLabError) return error.message;
	console.error("registry: GitLab answered unexpectedly", error);
	return "GitLab answered with something the registry could not read";
}

/** A webhook's secret token: 32 random bytes, base64url. */
function randomSecret(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

/**
 * Compares two secrets in constant time, whatever their lengths: WebCrypto's HMAC `verify`
 * compares the given secret's MAC with the expected one's under a key made for this call.
 */
async function sameSecret(expected: string, given: string): Promise<boolean> {
	const encoder = new TextEncoder();
	const key = (await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, [
		"sign",
		"verify",
	])) as CryptoKey;
	const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(expected));
	return crypto.subtle.verify("HMAC", key, mac, encoder.encode(given));
}
