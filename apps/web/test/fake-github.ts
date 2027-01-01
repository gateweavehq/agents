import {
	createHash,
	createHmac,
	createVerify,
	generateKeyPairSync,
	randomBytes,
} from "node:crypto";

/** A file's text, or `{ symlink }` for a symlink to that path. */
export type FakeFile = string | { symlink: string };

export interface FakeRepository {
	id: number;
	name: string;
	owner: string;
	defaultBranch?: string;
	private?: boolean;
	/** The default branch's files. */
	files?: Record<string, FakeFile>;
}

export interface FakePull {
	number: number;
	title: string;
	body: string;
	head: string;
	base: string;
	state: "open" | "closed";
	merged: boolean;
	draft?: boolean;
	/** The login a list names as the author; none when left out. */
	author?: string;
	headSha?: string;
	headRepoId?: number | null;
	/** The `updated_at` GitHub would report, mutable so redelivery tests control ordering. */
	updatedAt?: string | null;
	/** The base branch's commit; the default branch's head when left out. */
	baseSha?: string;
	/** The files `pulls/{n}/files` lists, with their patches; two made-up ones when left out. */
	files?: {
		filename: string;
		status: string;
		additions: number;
		deletions: number;
		patch?: string;
	}[];
}

/** `git hash-object` of this text. */
export function gitBlobId(text: string): string {
	const bytes = Buffer.from(text, "utf8");
	return createHash("sha1")
		.update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]))
		.digest("hex");
}

function fakeCommit(repository: FakeRepository, kind: "commit" | "tree"): string {
	return createHash("sha1")
		.update(`${kind}\0${JSON.stringify(Object.entries(repository.files ?? {}).sort())}`)
		.digest("hex");
}

/** The id a fake repository's default branch is at: it changes whenever its files do. */
export function headOf(repository: FakeRepository): string {
	return fakeCommit(repository, "commit");
}

function keyOf(repository: FakeRepository): string {
	return `${repository.owner}/${repository.name}`;
}

function blobsOf(repository: FakeRepository) {
	return Object.entries(repository.files ?? {}).map(([path, file]) => {
		const text = typeof file === "string" ? file : file.symlink;
		return { path, text, symlink: typeof file !== "string", sha: gitBlobId(text) };
	});
}

/** A token's reach, as the request that minted it asked: none given means the installation's. */
export interface TokenScope {
	repositoryIds?: number[];
	permissions?: Record<string, string>;
}

interface FakeInstallation {
	account: { login: string; type: "User" | "Organization" };
	repositories: FakeRepository[];
}

/** A person's membership of an organization, as `/user/memberships/orgs/{org}` reports it. */
export interface FakeMembership {
	role: "admin" | "member" | "billing_manager";
	state?: "active" | "pending";
}

/**
 * Stands in for github.com and api.github.com behind the Worker's outbound requests. It checks
 * what GitHub checks: the app's JWT against its public key, installation tokens, the OAuth
 * client, PKCE, which installations each person can see and whose accounts they control.
 */
export class FakeGitHub {
	readonly appId = "4242";
	readonly slug = "gateweave-agents-test";
	readonly clientId = "Iv1.testclient";
	readonly clientSecret = randomBytes(16).toString("hex");
	readonly webhookSecret = randomBytes(16).toString("hex");
	readonly installations = new Map<string, FakeInstallation>();
	/**
	 * The installations `/user/installations` lists for each GitHub login. GitHub lists one for
	 * any explicit permission on any of its repositories, read access included.
	 */
	readonly people = new Map<string, Set<string>>();
	/** Organization memberships, by organization login, then by person's login. */
	readonly memberships = new Map<string, Map<string, FakeMembership>>();
	/** GitHub's id for each account login, given out on first use. */
	readonly #accountIds = new Map<string, number>();

	readonly #keys = generateKeyPairSync("rsa", {
		modulusLength: 2048,
		privateKeyEncoding: { type: "pkcs1", format: "pem" },
		publicKeyEncoding: { type: "spki", format: "pem" },
	});
	readonly #codes = new Map<string, { login: string; challenge: string; redirectUri: string }>();
	readonly #tokens = new Map<string, string>();
	/** What each token was minted for: the repositories and permissions asked, if any. */
	readonly #scopes = new Map<string, TokenScope>();
	/** Every installation token minted, in order, with the scope it was asked for. */
	readonly tokenRequests: (TokenScope & { installationId: string })[] = [];
	/** Lightweight tags, by `owner/name`, then name: the commit each points to. */
	readonly tags = new Map<string, Map<string, string>>();
	/** Every blob id a GraphQL request asked for, in order. */
	readonly blobRequests: string[] = [];
	/** Every pull request node id a GraphQL mutation made a draft, in order. */
	readonly draftConversions: string[] = [];
	/** Every commit status written through the API, in order. */
	/** Every direct pull request read, in order. */
	readonly pullReads: string[] = [];

	/** Direct pull reads whose first answer omits `updated_at`, as a transient malformed answer. */
	readonly missingPullUpdateOnce = new Set<string>();
	/** Test hook for holding or observing one direct pull read after its state is captured. */
	onPullRead?: (key: string) => void | Promise<void>;
	readonly statuses: {
		repository: string;
		commit: string;
		state: string;
		description: string;
		targetUrl?: string;
		context: string;
	}[] = [];
	/** Repositories whose reads fail, by `owner/name`, with the status GitHub answers. */
	readonly failing = new Map<string, number>();
	/** The next `left` requests whose path holds `path` answer 503, as a passing fault does. */
	fault: { path: string; left: number } | undefined;
	/** The next write named so, as `POST pulls`, is made and then answers 503: its answer is lost. */
	loseAnswer: string | undefined;
	/** Installations whose app may only read, as one without write permissions. */
	readonly readOnly = new Set<string>();
	/** Branches other than the default one, by `owner/name`, then name: the commit each is at. */
	readonly branches = new Map<string, Map<string, string>>();
	/** Pull requests, by `owner/name`, numbered from 1. */
	readonly pulls = new Map<string, FakePull[]>();
	/** Deliberately incomplete open-list responses for census tests; direct reads still find the PR. */
	readonly omittedOpenPulls = new Set<string>();
	onOpenPullList?: (repository: string) => Promise<void>;
	/** Test hook before a status is kept; what it returns is answered in place of keeping it. */
	onStatusPost?: (repository: string, commit: string) => Promise<Response | undefined>;
	onStatusAccepted?: (repository: string, commit: string) => Promise<void>;
	onInstallationRepositories?: () => Promise<void>;
	onRepositoryRead?: (
		request: Request,
		repository: FakeRepository,
	) => Promise<Response | undefined>;
	/** Trees and commits made through the API, by id: every file each holds. */
	readonly #trees = new Map<string, Record<string, FakeFile>>();
	readonly #commits = new Map<
		string,
		{ files: Record<string, FakeFile>; parents: string[]; message?: string }
	>();
	/** Folders of a commit's files, by a made-up tree id, served one level at a time. */
	readonly #folders = new Map<string, { files: Record<string, FakeFile>; dir: string }>();

	/** The made-up id of `dir` (no slashes at either end; "" is the root) among `files`. */
	#folder(files: Record<string, FakeFile>, dir: string): string {
		const inside = Object.entries(files)
			.filter(([path]) => dir === "" || path.startsWith(`${dir}/`))
			.sort(([a], [b]) => a.localeCompare(b));
		const sha = createHash("sha1")
			.update(`folder\0${dir}\0${JSON.stringify(inside)}`)
			.digest("hex");
		this.#folders.set(sha, { files, dir });
		return sha;
	}

	/** One level of a made-up folder, as GitHub lists a tree without `recursive`. */
	#folderEntries(sha: string) {
		const folder = this.#folders.get(sha);
		if (!folder) return undefined;
		const prefix = folder.dir === "" ? "" : `${folder.dir}/`;
		const entries = new Map<
			string,
			{ path: string; mode: string; type: string; sha: string; size?: number }
		>();
		for (const [path, file] of Object.entries(folder.files)) {
			if (!path.startsWith(prefix)) continue;
			const [name = "", ...deeper] = path.slice(prefix.length).split("/");
			if (deeper.length > 0) {
				if (!entries.has(name)) {
					const id = this.#folder(folder.files, `${prefix}${name}`);
					entries.set(name, { path: name, mode: "040000", type: "tree", sha: id });
				}
				continue;
			}
			const text = typeof file === "string" ? file : file.symlink;
			entries.set(name, {
				path: name,
				mode: typeof file === "string" ? "100644" : "120000",
				type: "blob",
				sha: gitBlobId(text),
				size: Buffer.byteLength(text),
			});
		}
		return { sha, truncated: false, tree: [...entries.values()] };
	}

	/** Every entry under a made-up folder by its path from there, as GitHub lists with `recursive`. */
	#folderAll(sha: string) {
		const folder = this.#folders.get(sha);
		if (!folder) return undefined;
		const tree: { path: string; mode: string; type: string; sha: string; size?: number }[] = [];
		const walk = (id: string, prefix: string) => {
			for (const entry of this.#folderEntries(id)?.tree ?? []) {
				tree.push({ ...entry, path: `${prefix}${entry.path}` });
				if (entry.type === "tree") walk(entry.sha, `${prefix}${entry.path}/`);
			}
		};
		walk(sha, "");
		return { sha, truncated: false, tree };
	}

	commitMessage(sha: string): string | undefined {
		return this.#commits.get(sha)?.message;
	}

	/** Adds a commit directly, for webhook fixtures that need a shape the API cannot make. */
	makeCommit(files: Record<string, FakeFile>, parents: string[], message?: string): string {
		return this.#commit(files, parents, message);
	}
	#objects = 0;

	/** The Worker's settings for this app. */
	bindings(): Record<string, string> {
		return {
			GITHUB_APP_ID: this.appId,
			GITHUB_APP_SLUG: this.slug,
			GITHUB_APP_CLIENT_ID: this.clientId,
			GITHUB_APP_CLIENT_SECRET: this.clientSecret,
			GITHUB_APP_PRIVATE_KEY: this.#keys.privateKey,
			GITHUB_APP_WEBHOOK_SECRET: this.webhookSecret,
		};
	}

	/** `login` approves the app at the authorize URL; returns where GitHub sends them back. */
	authorize(authorizeUrl: string, login: string): string {
		const url = new URL(authorizeUrl);
		if (url.origin + url.pathname !== "https://github.com/login/oauth/authorize") {
			throw new Error(`Not an authorize URL: ${authorizeUrl}`);
		}
		if (url.searchParams.get("client_id") !== this.clientId) throw new Error("Wrong client");
		if (url.searchParams.get("code_challenge_method") !== "S256") throw new Error("No PKCE");
		const redirectUri = url.searchParams.get("redirect_uri") ?? "";
		const code = randomBytes(8).toString("hex");
		this.#codes.set(code, {
			login,
			challenge: url.searchParams.get("code_challenge") ?? "",
			redirectUri,
		});
		const callback = new URL(redirectUri);
		callback.searchParams.set("code", code);
		callback.searchParams.set("state", url.searchParams.get("state") ?? "");
		return callback.href;
	}

	/** Makes `login` a member of the organization `org`, active unless `state` says otherwise. */
	join(org: string, login: string, role: FakeMembership["role"], state?: FakeMembership["state"]) {
		const members = this.memberships.get(org) ?? new Map<string, FakeMembership>();
		members.set(login, { role, state });
		this.memberships.set(org, members);
	}

	/** GitHub's numeric id for a user or organization login. */
	accountId(login: string): number {
		let id = this.#accountIds.get(login);
		if (id === undefined) {
			id = 9000 + this.#accountIds.size;
			this.#accountIds.set(login, id);
		}
		return id;
	}

	/** The signature header GitHub would send with this body. */
	sign(body: string): string {
		return `sha256=${createHmac("sha256", this.webhookSecret).update(body).digest("hex")}`;
	}

	async handle(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (this.fault && this.fault.left > 0 && url.pathname.includes(this.fault.path)) {
			this.fault.left -= 1;
			return Response.json({ message: "Server Error" }, { status: 503 });
		}
		const route = `${request.method} ${url.host}${url.pathname}`;
		const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
		const gitObject = url.pathname.match(
			/^\/repos\/([^/]+)\/([^/]+)\/(?:git\/(?:commits|trees|blobs)\/[0-9a-f]{40}|git\/ref\/.+|pulls\/\d+(?:\/files)?)$/,
		);
		if (
			this.onRepositoryRead &&
			url.host === "api.github.com" &&
			request.method === "GET" &&
			gitObject
		) {
			const [, owner = "", name = ""] = gitObject;
			const repository = this.#reachable(bearer, owner, name);
			if (repository) {
				const response = await this.onRepositoryRead(request, repository);
				if (response) return response;
			}
		}

		// What reading code over MCP walks: a commit's tree, one folder at a time, and raw blobs.
		const codeObject = url.pathname.match(
			/^\/repos\/([^/]+)\/([^/]+)\/git\/(commits|trees|blobs)\/([0-9a-f]{40})$/,
		);
		if (url.host === "api.github.com" && request.method === "GET" && codeObject) {
			const [, owner = "", name = "", kind, sha = ""] = codeObject;
			const repository = this.#reachable(bearer, owner, name);
			if (repository && kind === "trees") {
				const recursive = url.searchParams.get("recursive") === "1";
				const listed = recursive ? this.#folderAll(sha) : this.#folderEntries(sha);
				if (listed) return Response.json(listed);
			}
			if (repository && kind === "commits" && sha === headOf(repository)) {
				return Response.json({
					sha,
					tree: { sha: this.#folder(repository.files ?? {}, "") },
					parents: [],
				});
			}
			if (repository && kind === "blobs") {
				const all = [repository.files ?? {}, ...[...this.#commits.values()].map((c) => c.files)];
				for (const files of all) {
					for (const file of Object.values(files)) {
						const text = typeof file === "string" ? file : file.symlink;
						if (gitBlobId(text) === sha) {
							const bytes = Buffer.from(text, "utf8");
							// Raw bytes only when asked for; otherwise GitHub's JSON with base64 content.
							if (request.headers.get("accept")?.includes("application/vnd.github.raw")) {
								return new Response(bytes, {
									headers: { "content-length": String(bytes.length) },
								});
							}
							return Response.json({
								sha,
								size: bytes.length,
								encoding: "base64",
								content: bytes.toString("base64"),
							});
						}
					}
				}
				return Response.json({ message: "Not Found" }, { status: 404 });
			}
		}

		const installationPath = url.pathname.match(/^\/app\/installations\/(\d+)(\/access_tokens)?$/);
		if (url.host === "api.github.com" && installationPath) {
			if (!this.#validJwt(bearer)) return Response.json({ message: "Bad JWT" }, { status: 401 });
			const [, id = "", tokens] = installationPath;
			const installation = this.installations.get(id);
			if (!installation) return Response.json({ message: "Not Found" }, { status: 404 });
			if (!tokens) {
				return Response.json({ id: Number(id), account: this.#account(installation) });
			}
			if (request.method !== "POST") return new Response(null, { status: 405 });
			const token = `ghs_${randomBytes(12).toString("hex")}`;
			this.#tokens.set(token, id);
			const asked = (await request.text()) || "{}";
			const { repository_ids, permissions } = JSON.parse(asked) as {
				repository_ids?: number[];
				permissions?: Record<string, string>;
			};
			const scope: TokenScope = {
				...(repository_ids ? { repositoryIds: repository_ids } : {}),
				...(permissions ? { permissions } : {}),
			};
			this.#scopes.set(token, scope);
			this.tokenRequests.push({ installationId: id, ...scope });
			const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
			return Response.json({ token, expires_at: expiresAt }, { status: 201 });
		}

		const contents = url.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/(branches|git\/trees)\/(.+)$/);
		if (url.host === "api.github.com" && request.method === "GET" && contents) {
			const [, owner = "", name = "", kind, rest = ""] = contents;
			const repository = this.#reachable(bearer, owner, name);
			if (!repository) return Response.json({ message: "Not Found" }, { status: 404 });
			const failing = this.failing.get(`${owner}/${name}`);
			if (failing) return Response.json({ message: "Something broke" }, { status: failing });
			if (kind === "branches") {
				const branch = decodeURIComponent(rest);
				const defaultBranch = repository.defaultBranch ?? "main";
				const commit =
					branch === defaultBranch
						? headOf(repository)
						: this.branches.get(keyOf(repository))?.get(branch);
				if (!commit) return Response.json({ message: "Branch not found" }, { status: 404 });
				const tree = fakeCommit(repository, "tree");
				return Response.json({
					commit: { sha: commit, commit: { tree: { sha: tree } } },
				});
			}
			// GitHub also takes a commit's id where a tree's is asked for.
			const held = this.#commits.get(rest)?.files;
			if (held && url.searchParams.get("recursive") === "1") {
				return Response.json(this.#folderAll(this.#folder(held, "")));
			}
			if (rest !== fakeCommit(repository, "tree") || url.searchParams.get("recursive") !== "1") {
				return Response.json({ message: "Not Found" }, { status: 404 });
			}
			return Response.json({
				sha: rest,
				truncated: false,
				tree: blobsOf(repository).map((blob) => ({
					path: blob.path,
					mode: blob.symlink ? "120000" : "100644",
					type: "blob",
					sha: blob.sha,
					size: Buffer.byteLength(blob.text),
				})),
			});
		}

		const file = url.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/);
		if (url.host === "api.github.com" && request.method === "GET" && file) {
			const [, owner = "", name = "", rest = ""] = file;
			const repository = this.#reachable(bearer, owner, name);
			if (!repository) return Response.json({ message: "Not Found" }, { status: 404 });
			const ref = url.searchParams.get("ref") ?? "";
			const files =
				ref === headOf(repository) ? (repository.files ?? {}) : this.#commits.get(ref)?.files;
			if (!files) return Response.json({ message: "No commit found for the ref" }, { status: 404 });
			const path = rest.split("/").map(decodeURIComponent).join("/");
			const found = files[path];
			if (found === undefined) {
				const inside = Object.keys(files).filter((each) => each.startsWith(`${path}/`));
				if (inside.length === 0) return Response.json({ message: "Not Found" }, { status: 404 });
				return Response.json(inside.map((each) => ({ type: "file", path: each })));
			}
			const text = typeof found === "string" ? found : found.symlink;
			const bytes = Buffer.from(text, "utf8");
			// Raw only when asked for, as readTextAt asks; otherwise GitHub's JSON with base64 content.
			if (request.headers.get("accept")?.includes("application/vnd.github.raw")) {
				return new Response(bytes, { headers: { "content-length": String(bytes.length) } });
			}
			return Response.json({
				type: typeof found === "string" ? "file" : "symlink",
				path,
				sha: gitBlobId(text),
				size: bytes.length,
				encoding: "base64",
				content: bytes.toString("base64"),
			});
		}

		const write = url.pathname.match(
			/^\/repos\/([^/]+)\/([^/]+)\/(git\/trees|git\/commits(?:\/[0-9a-f]{40})?|git\/refs?(?:\/.*)?|pulls(?:\/\d+(?:\/files)?)?|compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40}|statuses\/[0-9a-f]{40})$/,
		);
		if (url.host === "api.github.com" && write) {
			const [, owner = "", name = "", resource = ""] = write;
			const repository = this.#reachable(bearer, owner, name);
			if (!repository) return Response.json({ message: "Not Found" }, { status: 404 });
			if (request.method !== "GET" && this.readOnly.has(this.#tokens.get(bearer) ?? "")) {
				return Response.json(
					{ message: "Resource not accessible by integration" },
					{ status: 403 },
				);
			}
			const answer = await this.#write(repository, request.method, resource, request);
			if (this.loseAnswer !== `${request.method} ${resource}`) return answer;
			this.loseAnswer = undefined;
			return Response.json({ message: "Server Error" }, { status: 503 });
		}

		const membership = url.pathname.match(/^\/user\/memberships\/orgs\/([^/]+)$/);
		if (url.host === "api.github.com" && request.method === "GET" && membership) {
			const login = this.#person(bearer);
			if (!login) return Response.json({ message: "Bad credentials" }, { status: 401 });
			const org = decodeURIComponent(membership[1] ?? "");
			const found = this.memberships.get(org)?.get(login);
			if (!found) return Response.json({ message: "Not Found" }, { status: 404 });
			return Response.json({
				state: found.state ?? "active",
				role: found.role,
				organization: { login: org, id: this.accountId(org) },
				user: { login, id: this.accountId(login) },
			});
		}

		switch (route) {
			case "POST api.github.com/graphql": {
				const { query, variables } = (await request.json()) as {
					query: string;
					variables: { owner?: string; name?: string; id?: string };
				};
				if (query.includes("convertPullRequestToDraft")) {
					const installationId = this.#tokens.get(bearer);
					if (!installationId || this.readOnly.has(installationId)) {
						return Response.json({
							data: { convertPullRequestToDraft: null },
							errors: [{ message: "Resource not accessible by integration" }],
						});
					}
					this.draftConversions.push(String(variables.id));
					for (const repository of this.installations.get(installationId)?.repositories ?? []) {
						for (const pull of this.pullsOf(repository)) {
							if (variables.id === `PR_${repository.id}_${pull.number}`) pull.draft = true;
						}
					}
					return Response.json({
						data: {
							convertPullRequestToDraft: {
								pullRequest: { id: variables.id, isDraft: true },
							},
						},
					});
				}
				const repository = this.#reachable(bearer, variables.owner ?? "", variables.name ?? "");
				if (!repository) {
					return Response.json({
						data: { repository: null },
						errors: [{ message: "Could not resolve" }],
					});
				}
				const blobs = new Map(blobsOf(repository).map((blob) => [blob.sha, blob.text]));
				const answer: Record<string, unknown> = {};
				for (const [, alias = "", oid = ""] of query.matchAll(
					/(b\d+): object\(oid: "([0-9a-f]{40})"\)/g,
				)) {
					this.blobRequests.push(oid);
					const text = blobs.get(oid);
					answer[alias] = text === undefined ? null : { text, isBinary: false, isTruncated: false };
				}
				return Response.json({ data: { repository: answer } });
			}
			case "GET api.github.com/installation/repositories": {
				const installation = this.installations.get(this.#tokens.get(bearer) ?? "");
				if (!installation) return Response.json({ message: "Bad credentials" }, { status: 401 });
				const repositories = installation.repositories.map((repository) => ({
					id: repository.id,
					name: repository.name,
					owner: { login: repository.owner },
					default_branch: repository.defaultBranch ?? "main",
					private: repository.private ?? true,
				}));
				await this.onInstallationRepositories?.();
				return Response.json({ total_count: repositories.length, repositories });
			}
			case "POST github.com/login/oauth/access_token": {
				const body = (await request.json()) as Record<string, string>;
				const grant = this.#codes.get(body.code ?? "");
				this.#codes.delete(body.code ?? "");
				const verifier = createHash("sha256")
					.update(body.code_verifier ?? "")
					.digest("base64url");
				if (
					body.client_id !== this.clientId ||
					body.client_secret !== this.clientSecret ||
					!grant ||
					grant.challenge !== verifier ||
					grant.redirectUri !== body.redirect_uri
				) {
					return Response.json({ error: "bad_verification_code" });
				}
				return Response.json({ access_token: `ghu_${grant.login}`, token_type: "bearer" });
			}
			case "GET api.github.com/user": {
				const login = this.#person(bearer);
				if (!login) return Response.json({ message: "Bad credentials" }, { status: 401 });
				return Response.json({ login, id: this.accountId(login), type: "User" });
			}
			case "GET api.github.com/user/installations": {
				const login = this.#person(bearer);
				const reachable = login === undefined ? undefined : this.people.get(login);
				if (!reachable) return Response.json({ message: "Bad credentials" }, { status: 401 });
				const installations = [...reachable].flatMap((id) => {
					const installation = this.installations.get(id);
					return installation ? [{ id: Number(id), account: this.#account(installation) }] : [];
				});
				return Response.json({ total_count: installations.length, installations });
			}
			default:
				return Response.json({ message: `No fake for ${route}` }, { status: 404 });
		}
	}

	/** Every file on a branch of the repository, or undefined when there is no such branch. */
	filesAt(repository: FakeRepository, branch: string): Record<string, FakeFile> | undefined {
		if (branch === (repository.defaultBranch ?? "main")) return repository.files ?? {};
		const commit = this.branches.get(keyOf(repository))?.get(branch);
		return commit === undefined ? undefined : this.#commits.get(commit)?.files;
	}

	pullsOf(repository: FakeRepository): FakePull[] {
		return this.pulls.get(keyOf(repository)) ?? [];
	}

	/** Merges a pull request: the default branch takes its branch's files. No webhook is sent. */
	merge(repository: FakeRepository, number: number): void {
		const pull = this.pullsOf(repository).find((candidate) => candidate.number === number);
		if (!pull) throw new Error(`No pull request #${number}`);
		repository.files = { ...this.filesAt(repository, pull.head) };
		pull.state = "closed";
		pull.merged = true;
		pull.updatedAt = new Date().toISOString();
	}

	/** Closes a pull request without merging it. No webhook is sent. */
	close(repository: FakeRepository, number: number): void {
		const pull = this.pullsOf(repository).find((candidate) => candidate.number === number);
		if (!pull) throw new Error(`No pull request #${number}`);
		pull.state = "closed";
	}

	/** Someone else pushes a commit to a branch, changing no file. */
	pushTo(repository: FakeRepository, branch: string): void {
		const branches = this.branches.get(keyOf(repository));
		const at = branches?.get(branch);
		if (!branches || at === undefined) throw new Error(`No branch ${branch}`);
		branches.set(branch, this.#commit({ ...this.#commits.get(at)?.files }, [at]));
	}

	async #write(
		repository: FakeRepository,
		method: string,
		resource: string,
		request: Request,
	): Promise<Response> {
		const body = method === "GET" ? {} : ((await request.json()) as Record<string, unknown>);
		const refused = (message: string) => Response.json({ message }, { status: 422 });
		const defaultBranch = repository.defaultBranch ?? "main";
		const branches = this.branches.get(keyOf(repository)) ?? new Map<string, string>();
		this.branches.set(keyOf(repository), branches);
		const pulls = this.pullsOf(repository);
		this.pulls.set(keyOf(repository), pulls);
		const pullJson = (pull: FakePull) => ({
			number: pull.number,
			html_url: `https://github.com/${keyOf(repository)}/pull/${pull.number}`,
			title: pull.title,
			state: pull.state,
			merged: pull.merged,
			merged_at: pull.merged ? new Date().toISOString() : null,
			head: {
				ref: pull.head,
				sha: pull.headSha ?? branches.get(pull.head) ?? "0".repeat(40),
				repo: pull.headRepoId === null ? null : { id: pull.headRepoId ?? repository.id },
			},
			base: {
				ref: pull.base,
				sha: pull.baseSha ?? headOf(repository),
				repo: { id: repository.id },
			},
			body: pull.body,
			user: pull.author === undefined ? null : { login: pull.author },
			node_id: `PR_${repository.id}_${pull.number}`,
			...(pull.updatedAt === null
				? {}
				: { updated_at: pull.updatedAt ?? "2024-01-01T00:00:00.000Z" }),
			draft: pull.draft ?? false,
			additions: 3,
			deletions: 1,
			changed_files: pull.files?.length ?? 2,
		});

		if (method === "POST" && resource === "git/trees") {
			const base =
				body.base_tree === fakeCommit(repository, "tree")
					? (repository.files ?? {})
					: this.#trees.get(String(body.base_tree));
			if (!base) return refused("base_tree is not a tree");
			const files = { ...base };
			for (const entry of body.tree as { path: string; mode: string; content: string }[]) {
				if (entry.mode !== "100644") return refused(`Unexpected mode ${entry.mode}`);
				files[entry.path] = entry.content;
			}
			const sha = this.#objectId("tree");
			this.#trees.set(sha, files);
			return Response.json({ sha, truncated: false, tree: [] }, { status: 201 });
		}
		const readCommit = resource.match(/^git\/commits\/([0-9a-f]{40})$/);
		if (method === "GET" && readCommit) {
			const commit = this.#commits.get(readCommit[1] ?? "");
			return commit
				? Response.json({
						sha: readCommit[1],
						tree: { sha: this.#folder(commit.files, "") },
						parents: commit.parents.map((sha) => ({ sha })),
					})
				: Response.json({ message: "Not Found" }, { status: 404 });
		}
		if (method === "POST" && resource === "git/commits") {
			const files = this.#trees.get(String(body.tree));
			const parents = body.parents as string[];
			const known = (sha: string) => sha === headOf(repository) || this.#commits.has(sha);
			if (!files || parents.length === 0 || !parents.every(known)) {
				return refused("Unknown tree or parent");
			}
			return Response.json(
				{ sha: this.#commit(files, parents, String(body.message)) },
				{ status: 201 },
			);
		}
		if (method === "POST" && resource === "git/refs") {
			const branch = String(body.ref).replace(/^refs\/heads\//, "");
			if (branches.has(branch) || branch === defaultBranch) {
				return refused("Reference already exists");
			}
			if (!this.#commits.has(String(body.sha))) return refused("Object does not exist");
			branches.set(branch, String(body.sha));
			return Response.json({ ref: body.ref, object: { sha: body.sha } }, { status: 201 });
		}
		const tag = resource.match(/^git\/ref\/tags\/(.+)$/);
		if (method === "GET" && tag) {
			const name = tag[1]?.split("/").map(decodeURIComponent).join("/") ?? "";
			const at = this.tags.get(keyOf(repository))?.get(name);
			return at === undefined
				? Response.json({ message: "Not Found" }, { status: 404 })
				: Response.json({ ref: `refs/tags/${name}`, object: { type: "commit", sha: at } });
		}
		const ref = resource.match(/^git\/refs?\/heads\/(.+)$/);
		if (ref) {
			const branch = ref[1]?.split("/").map(decodeURIComponent).join("/") ?? "";
			const at = branches.get(branch);
			if (method === "GET" && resource.startsWith("git/ref/")) {
				const read = at ?? (branch === defaultBranch ? headOf(repository) : undefined);
				return read === undefined
					? Response.json({ message: "Not Found" }, { status: 404 })
					: Response.json({
							ref: `refs/heads/${branch}`,
							object: { type: "commit", sha: read },
						});
			}
			if (method === "PATCH" && resource.startsWith("git/refs/")) {
				const commit = this.#commits.get(String(body.sha));
				if (at === undefined || !commit) return refused("Reference does not exist");
				if (body.force !== true && !commit.parents.includes(at)) {
					return refused("Update is not a fast forward");
				}
				branches.set(branch, String(body.sha));
				return Response.json({ ref: `refs/heads/${branch}`, object: { sha: body.sha } });
			}
		}
		const status = resource.match(/^statuses\/([0-9a-f]{40})$/);
		if (method === "POST" && status) {
			const answer = await this.onStatusPost?.(keyOf(repository), status[1] ?? "");
			if (answer) return answer;
			const written = {
				repository: keyOf(repository),
				commit: status[1] ?? "",
				state: String(body.state),
				description: String(body.description ?? ""),
				...(typeof body.target_url === "string" ? { targetUrl: body.target_url } : {}),
				context: String(body.context ?? ""),
			};
			this.statuses.push(written);
			await this.onStatusAccepted?.(keyOf(repository), status[1] ?? "");
			return Response.json(
				{
					state: written.state,
					description: written.description,
					target_url: written.targetUrl ?? null,
					context: written.context,
				},
				{ status: 201 },
			);
		}
		if (method === "POST" && resource === "pulls") {
			if (!branches.has(String(body.head)) || body.base !== defaultBranch) {
				return refused("Invalid head or base");
			}
			const pull: FakePull = {
				number: pulls.length + 1,
				title: String(body.title),
				body: String(body.body),
				head: String(body.head),
				base: String(body.base),
				state: "open",
				merged: false,
				draft: body.draft === true,
			};
			pulls.push(pull);
			return Response.json(pullJson(pull), { status: 201 });
		}
		if (method === "GET" && resource === "pulls") {
			await this.onOpenPullList?.(keyOf(repository));
			const url = new URL(request.url);
			const page = Number(url.searchParams.get("page") ?? "1");
			const size = Number(url.searchParams.get("per_page") ?? "30");
			const state = url.searchParams.get("state") ?? "open";
			const listed = pulls.filter(
				(pull) =>
					(state === "all" || pull.state === state) &&
					!this.omittedOpenPulls.has(`${keyOf(repository)}:${pull.number}`),
			);
			url.searchParams.set("page", String(page + 1));
			return Response.json(listed.slice((page - 1) * size, page * size).map(pullJson), {
				headers: page * size < listed.length ? { link: `<${url}>; rel="next"` } : {},
			});
		}
		const listed = resource.match(/^pulls\/(\d+)\/files$/)?.[1];
		if (listed !== undefined && method === "GET") {
			const found = pulls.find((candidate) => String(candidate.number) === listed);
			if (!found) return Response.json({ message: "Not Found" }, { status: 404 });
			const all = found.files ?? [
				{ filename: "a.ts", status: "modified", additions: 1, deletions: 0, patch: "@@ -1 +1 @@" },
				{ filename: "b.ts", status: "added", additions: 1, deletions: 0, patch: "@@ +1 @@" },
			];
			const asked = new URL(request.url).searchParams;
			const size = Number(asked.get("per_page") ?? 30);
			const page = Number(asked.get("page") ?? 1);
			// Each entry names the commit it was listed at: the head, or the base for a removed file
			// (the fake's merge base is its base).
			const { head, base } = pullJson(found);
			return Response.json(
				all.slice((page - 1) * size, page * size).map((file) => ({
					...file,
					contents_url: `https://api.github.com/repos/${keyOf(repository)}/contents/${encodeURIComponent(file.filename)}?ref=${file.status === "removed" ? base.sha : head.sha}`,
				})),
			);
		}
		const compared = resource.match(/^compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/);
		if (compared && method === "GET") {
			// The fake's branches leave the base where it is, so the base is where they left it.
			return Response.json({ merge_base_commit: { sha: compared[1] }, files: [] });
		}
		const number = resource.match(/^pulls\/(\d+)$/)?.[1];
		const pull = pulls.find((candidate) => String(candidate.number) === number);
		if (pull && method === "GET") {
			const key = `${keyOf(repository)}:${pull.number}`;
			this.pullReads.push(key);
			const json = pullJson(pull);
			if (this.missingPullUpdateOnce.delete(key)) delete json.updated_at;
			await this.onPullRead?.(key);
			return Response.json(json);
		}
		if (pull && method === "PATCH") {
			if (typeof body.title === "string") pull.title = body.title;
			if (typeof body.body === "string") pull.body = body.body;
			pull.updatedAt = new Date().toISOString();
			return Response.json(pullJson(pull));
		}
		return Response.json({ message: "Not Found" }, { status: 404 });
	}

	#commit(files: Record<string, FakeFile>, parents: string[], message?: string): string {
		const sha = this.#objectId("commit");
		this.#commits.set(sha, { files, parents, ...(message === undefined ? {} : { message }) });
		return sha;
	}

	#objectId(kind: string): string {
		this.#objects += 1;
		return createHash("sha1").update(`${kind}\0${this.#objects}`).digest("hex");
	}

	/** The login behind a user access token. */
	#person(token: string): string | undefined {
		return token.startsWith("ghu_") ? token.slice("ghu_".length) : undefined;
	}

	#account(installation: FakeInstallation) {
		const { login, type } = installation.account;
		return { login, id: this.accountId(login), type };
	}

	/** The repository, if the installation behind this token reaches it. */
	#reachable(token: string, owner: string, name: string): FakeRepository | undefined {
		const installation = this.installations.get(this.#tokens.get(token) ?? "");
		const only = this.#scopes.get(token)?.repositoryIds;
		return installation?.repositories.find(
			(repository) =>
				repository.owner === owner &&
				repository.name === name &&
				(only === undefined || only.includes(repository.id)),
		);
	}

	#validJwt(token: string): boolean {
		const [header, payload, signature] = token.split(".");
		if (!header || !payload || !signature) return false;
		const verify = createVerify("RSA-SHA256").update(`${header}.${payload}`);
		if (!verify.verify(this.#keys.publicKey, Buffer.from(signature, "base64url"))) return false;
		const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
			iss: string;
			exp: number;
		};
		return claims.iss === this.appId && claims.exp * 1000 > Date.now();
	}
}
