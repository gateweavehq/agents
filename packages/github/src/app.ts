import type { RepositoryInput } from "@gateweave/agents-model";
import {
	array,
	boolean,
	integer,
	number,
	object,
	string,
	zodParse,
} from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { appJwt, appKeyImporter } from "./jwt";

export const API_URL = "https://api.github.com";

/**
 * A request to GitHub that failed. `status` is the HTTP status, 0 when none came back.
 * `rateLimited` marks GitHub's rate limits, which answer 403 or 429 like a refusal but pass.
 */
export class GitHubError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly rateLimited = false,
	) {
		super(message);
		this.name = "GitHubError";
	}
}

export interface GitHubAppConfig {
	appId: string;
	/** The PEM GitHub gave out, PKCS#1 or PKCS#8. */
	privateKey: string;
}

export interface Installation {
	id: string;
	account: { login: string; type: string };
	/** When the owner suspended the installation at GitHub, or null while it is live. */
	suspendedAt: string | null;
	/** Whether the provider answered the suspension field at all; an omission is not proof of null. */
	suspendedAtDeclared: boolean;
}

const installationSchema = object({
	id: integer(),
	account: object({ login: string(), type: string() }),
	suspended_at: v.nullish(string()),
});

const repositorySchema = object({
	id: integer(),
	name: string(),
	owner: object({ login: string() }),
	default_branch: string(),
	private: boolean(),
});

const tokenSchema = object({ token: string(), expires_at: string() });

const appSchema = object({ slug: string() });

const botSchema = object({ id: integer(), login: string() });

const repositoryPage = object({ total_count: number(), repositories: array(repositorySchema) });

/** The account a GitHub App's commits are by: GitHub links a commit with this address to it. */
export interface BotIdentity {
	login: string;
	email: string;
}

/** Installation tokens last an hour; one is reused until a few minutes before it runs out. */
const TOKEN_MARGIN_MS = 5 * 60 * 1000;

/**
 * Talks to GitHub as one GitHub App: as the app itself (a JWT) or as one of its installations
 * (an installation token). One instance per isolate caches the key, the tokens and the bots, each
 * once it is there and never its promise: the runtime settles a promise only in the request that
 * made it, so one from a cancelled request would leave every later request waiting. Requests at the
 * same moment each ask for their own.
 */
export class GitHubApp {
	readonly #appId: string;
	readonly #importKey: () => Promise<CryptoKey>;
	#key: CryptoKey | undefined;
	readonly #tokens = new Map<string, { token: string; expiresAt: number }>();
	readonly #bots = new Map<string, BotIdentity>();

	constructor(config: GitHubAppConfig) {
		this.#appId = config.appId;
		this.#importKey = appKeyImporter(config.privateKey);
	}

	/** A token GitHub takes as the app itself. */
	async #jwt(): Promise<string> {
		this.#key ??= await this.#importKey();
		return appJwt(this.#appId, this.#key);
	}

	/** The installation's account. Throws a 404 `GitHubError` if it does not exist. */
	async installation(installationId: string): Promise<Installation> {
		const jwt = await this.#jwt();
		const found = zodParse(
			installationSchema,
			await request(`/app/installations/${encodeURIComponent(installationId)}`, jwt),
		);
		return {
			id: String(found.id),
			account: found.account,
			suspendedAt: found.suspended_at ?? null,
			suspendedAtDeclared: found.suspended_at !== undefined,
		};
	}

	/** Every repository the installation reaches, as the registry takes them. */
	async repositories(installationId: string): Promise<RepositoryInput[]> {
		const token = await this.installationToken(installationId);
		const found: RepositoryInput[] = [];
		for (let number = 1; ; number++) {
			const { total_count, repositories } = zodParse(
				repositoryPage,
				await request(`/installation/repositories?per_page=100&page=${number}`, token),
			);
			for (const repository of repositories) {
				found.push({
					provider: "github",
					externalId: String(repository.id),
					installationId,
					owner: repository.owner.login,
					name: repository.name,
					defaultBranch: repository.default_branch,
					private: repository.private,
				});
			}
			if (repositories.length < 100 || found.length >= total_count) return found;
		}
	}

	/**
	 * The bot account of the app, which commits made for it are by. Asked of GitHub once per
	 * installation and kept; a failed lookup is not kept, so the next call asks again.
	 */
	async botIdentity(installationId: string): Promise<BotIdentity> {
		const kept = this.#bots.get(installationId);
		if (kept) return kept;
		const bot = await this.#lookupBot(installationId);
		this.#bots.set(installationId, bot);
		return bot;
	}

	async #lookupBot(installationId: string): Promise<BotIdentity> {
		const jwt = await this.#jwt();
		const app = zodParse(appSchema, await request("/app", jwt));
		const token = await this.installationToken(installationId);
		const bot = zodParse(
			botSchema,
			await request(`/users/${encodeURIComponent(`${app.slug}[bot]`)}`, token),
		);
		return { login: bot.login, email: `${bot.id}+${app.slug}[bot]@users.noreply.github.com` };
	}

	async installationToken(installationId: string): Promise<string> {
		return this.#token(installationId, installationId, undefined);
	}

	/**
	 * A token of the installation that reaches only one repository, by GitHub's id for it, and
	 * only with `permissions`: what a sandbox's requests to GitHub go out with.
	 */
	async repositoryToken(
		installationId: string,
		repositoryId: string,
		permissions: Partial<Record<RepositoryPermission, "read" | "write">>,
	): Promise<string> {
		const granted = Object.entries(permissions).sort(([a], [b]) => a.localeCompare(b));
		const cacheKey = `${installationId}:${repositoryId}:${JSON.stringify(granted)}`;
		return this.#token(installationId, cacheKey, {
			repository_ids: [Number(repositoryId)],
			permissions: Object.fromEntries(granted),
		});
	}

	async #token(installationId: string, cacheKey: string, scope: object | undefined) {
		const cached = this.#tokens.get(cacheKey);
		if (cached && cached.expiresAt - TOKEN_MARGIN_MS > Date.now()) return cached.token;
		const jwt = await this.#jwt();
		const { token, expires_at } = zodParse(
			tokenSchema,
			await request(`/app/installations/${encodeURIComponent(installationId)}/access_tokens`, jwt, {
				method: "POST",
				...(scope === undefined ? {} : { body: JSON.stringify(scope) }),
			}),
		);
		this.#tokens.set(cacheKey, { token, expiresAt: Date.parse(expires_at) });
		return token;
	}
}

/** What a repository-scoped token may be granted; the app must hold each permission itself. */
export type RepositoryPermission = "checks" | "contents" | "pull_requests" | "statuses";

// One client per isolate and app, so the key is imported once and tokens are reused.
let shared: { appId: string; privateKey: string; app: GitHubApp } | undefined;

/** The isolate's client for the app, made on first use and again only when the settings change. */
export function sharedApp(config: GitHubAppConfig): GitHubApp {
	if (shared?.appId !== config.appId || shared.privateKey !== config.privateKey) {
		shared = { ...config, app: new GitHubApp(config) };
	}
	return shared.app;
}

/** An installation as a user's token lists it, with the account it is installed on. */
export interface UserInstallation {
	id: string;
	account: { id: string; login: string; type: string };
}

// An account GitHub describes some other way (an enterprise's has no login) is kept as null, so
// one odd entry does not fail the whole list.
const userInstallationSchema = object({
	id: integer(),
	account: v.fallback(v.nullable(object({ id: integer(), login: string(), type: string() })), null),
});

const userInstallationPage = object({
	total_count: number(),
	installations: array(userInstallationSchema),
});

/**
 * Every installation GitHub lists for the user behind a user access token. GitHub lists one
 * when the person has any explicit permission on any repository it reaches, read access
 * included, so being listed shows only that they can see the installation, not that it is
 * theirs to link: see `controlsInstallation`.
 */
export async function userInstallations(userToken: string): Promise<UserInstallation[]> {
	const found = new Map<string, UserInstallation>();
	for (let number = 1; ; number++) {
		const { total_count, installations } = zodParse(
			userInstallationPage,
			await request(`/user/installations?per_page=100&page=${number}`, userToken),
		);
		for (const { id, account } of installations) {
			if (!account) continue;
			found.set(String(id), {
				id: String(id),
				account: { id: String(account.id), login: account.login, type: account.type },
			});
		}
		if (installations.length < 100 || found.size >= total_count) return [...found.values()];
	}
}

const userSchema = object({ id: integer() });

const membershipSchema = object({ state: string(), role: string() });

/**
 * Whether the user behind a user access token controls the installation's account: they are
 * that account, for one on a personal account, or an active admin of the organization. Anyone
 * else, collaborators and plain members included, does not. Reading an organization membership
 * needs the app's "Members: read" organization permission; without it GitHub answers 403, and
 * the answer is no.
 */
export async function controlsInstallation(
	userToken: string,
	installation: UserInstallation,
): Promise<boolean> {
	const { account } = installation;
	if (account.type === "User") {
		const user = zodParse(userSchema, await request("/user", userToken));
		return String(user.id) === account.id;
	}
	if (account.type !== "Organization") return false;
	let membership: v.InferOutput<typeof membershipSchema>;
	try {
		membership = zodParse(
			membershipSchema,
			await request(`/user/memberships/orgs/${encodeURIComponent(account.login)}`, userToken),
		);
	} catch (error) {
		// 404: not a member. 403: the app may not read memberships, or the organization blocks it.
		if (error instanceof GitHubError && (error.status === 404 || error.status === 403)) {
			if (error.status === 403) {
				console.warn(
					`github: GitHub refused to show a membership of ${account.login}; does the app have the "Members: read" organization permission?`,
				);
			}
			return false;
		}
		throw error;
	}
	return membership.state === "active" && membership.role === "admin";
}

/**
 * Background jobs share these calls with pages and read whole trees and fifty files at once, so
 * the limit is longer than a page alone would get.
 */
const TIMEOUT_MS = 30_000;

/** A REST call to the GitHub API. */
export async function request(path: string, token: string, init: RequestInit = {}) {
	// A body that breaks off throws as it is: a writer then looks at what GitHub holds.
	return (await send(path, token, init)).json();
}

/**
 * The same call, for a caller that reads the answer's body itself. `accept` asks for another of
 * GitHub's media types; every other header is the same for every call.
 */
export async function send(
	path: string,
	token: string,
	init: RequestInit = {},
	accept = "application/vnd.github+json",
): Promise<Response> {
	let response: Response;
	try {
		response = await fetch(`${API_URL}${path}`, {
			signal: AbortSignal.timeout(TIMEOUT_MS),
			...init,
			headers: {
				accept,
				authorization: `Bearer ${token}`,
				"user-agent": "gateweave-agents",
				"x-github-api-version": "2022-11-28",
				...(init.body === undefined ? {} : { "content-type": "application/json" }),
			},
		});
	} catch (error) {
		throw new GitHubError(0, `GitHub could not be reached: ${String(error)}`);
	}
	if (!response.ok) {
		const body = await response.text().catch(() => "");
		// GitHub's documented signs of a primary or secondary rate limit: no requests left, a
		// retry-after header, or, for a secondary limit sent without either, its own wording.
		const rateLimited =
			(response.status === 403 || response.status === 429) &&
			(response.headers.get("x-ratelimit-remaining") === "0" ||
				response.headers.has("retry-after") ||
				/rate limit/i.test(body));
		throw new GitHubError(
			response.status,
			`GitHub answered ${response.status}: ${body.slice(0, 200)}`,
			rateLimited,
		);
	}
	return response;
}

/** GitHub's answers this file reads, for the test that reads them as zod did. */
export const appSchemas = {
	installationSchema,
	repositoryPage,
	tokenSchema,
	appSchema,
	botSchema,
	userInstallationPage,
	userSchema,
	membershipSchema,
};
