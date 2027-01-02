import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import type {
	Agent,
	AgentDefinitionInput,
	AgentDefinitionUpdate,
	AgentDetail,
	AgentSnapshot,
	ApplyOutcome,
	ApplyRefusal,
	AssetDetail,
	AssetVersion,
	Conversation,
	EnvRefusal,
	EnvSecret,
	EnvSecretInput,
	EnvSetEditInput,
	EnvSetEntry,
	EnvSetInput,
	EvaluationDraft,
	EvaluationRuntimePolicy,
	Flow,
	FlowApproval,
	FlowRunDetail,
	FlowSave,
	FlowStart,
	GitLabConnection,
	GitLabConnectionInput,
	LibraryEditInput,
	LibraryEntry,
	LibraryTarget,
	McpCheck,
	McpCheckResult,
	McpServerEditInput,
	McpServerEntry,
	McpServerInput,
	McpToolObservationInput,
	McpToolPin,
	McpToolPinRef,
	MemoryFilter,
	MemoryPage,
	ModelKeyCaps,
	ModelKeyCapsInput,
	NewTeamInput,
	Overview,
	Project,
	ProjectInput,
	ProviderKey,
	ProviderKeyInput,
	ProviderModel,
	ProviderRefusal,
	Repository,
	RepositoryDetail,
	RepositoryInput,
	ReviewSetupPlan,
	RunCursor,
	RunFinish,
	RunPullRequestInput,
	RunSpan,
	RunStartingRevision,
	RunUsage,
	ScanResult,
	Setup,
	SetupDetail,
	SetupEntry,
	SetupInput,
	SetupPins,
	Team,
	TeamEntry,
	TeamGraphInput,
	TelemetryInput,
	ToolLimitRequest,
	ToolLimitVerdict,
	TotaledRun,
	TrackSourceSave,
	TrackTriagePlan,
	TrackWorkPlan,
	Trigger,
	TriggerEntry,
	TriggerInput,
	TriggerPatch,
	TriggerRefusal,
	TriggerTarget,
	TurnMcpServer,
	WikiDetail,
	WikiEntry,
	WikiPage,
	WikiStartInput,
	WrittenAssetInput,
} from "@gateweave/agents-model";
import { convertV4MiniflareOptions, Miniflare, type V4ModuleDefinition } from "miniflare";
import type { FakeGitHub } from "./fake-github";
import { type FakeModels, MODEL_HOSTS } from "./fake-models";

const app = resolve(import.meta.dirname, "..");
const serverDir = join(app, "dist/server");

interface BuiltConfig {
	compatibility_date: string;
	compatibility_flags?: string[];
}

/** One line the Worker wrote to its console. */
export interface WorkerLog {
	level: string;
	message: string;
}

/** What Agents handed to its email binding. */
export interface SentEmail {
	from: string | { name: string; email: string };
	to: string;
	subject: string;
	text: string;
	html: string;
}

/**
 * The registry calls tests make, typed by hand: `RegistryDO`'s own types need workerd's, which
 * these Node tests do not load.
 */
/** What the registry answers about a repository's opt-in, as far as the tests use it. */
interface CheckOptInTarget {
	repositoryId: string;
	externalId: string;
	installationId: string;
	connection: string;
	epoch: string;
	optInRevision: string | null;
	settings: {
		enabled: boolean;
		checks: { appId: number; name: string }[];
		maxTurnsPerPr: number;
	} | null;
}

export interface RegistryStub {
	reconcileInstallation(
		installationId: string,
		inputs: RepositoryInput[],
		connection?: string,
	): Promise<string[]>;
	removeInstallation(installationId: string, connection?: string): Promise<void>;
	moveOut(token: string, to: string): Promise<unknown>;
	moveReadKeys(
		token: string,
		after: string | null,
	): Promise<{ entries: [string, unknown][]; next: string | null }>;
	moveThaw(token: string): Promise<unknown>;
	moveSeal(token: string | null, to: string): Promise<void>;
	moveDigest(): Promise<Record<string, string>>;
	moveForget(): Promise<string>;
	/** How many sealed values each of the server's keys sealed. */
	sealedCounts(): Promise<{ explicit: number; derived: number }>;
	createProject(input: ProjectInput): Promise<Project>;
	listProjects(): Promise<Project[]>;
	listToolRules(): Promise<{ id: string; effect: string; limit?: number | null }[]>;
	consumeToolLimits(request: ToolLimitRequest): Promise<ToolLimitVerdict>;
	overview(): Promise<Overview>;
	listRepositories(): Promise<Repository[]>;
	getRepository(repositoryId: string): Promise<RepositoryDetail | null>;
	/** A GitHub repository's checks, by the id GitHub gave it, as the runtime asks for them. */
	repositoryChecks(externalId: string): Promise<string[]>;
	recordPullRequestEvidence(
		externalId: string,
		number: number,
		head: string,
		missingWhy: boolean,
	): Promise<void>;
	checkContinuationRepository(repositoryId: string): Promise<CheckOptInTarget | null>;
	setCheckContinuation(
		observed: Omit<CheckOptInTarget, "settings">,
		settings: NonNullable<CheckOptInTarget["settings"]>,
		by: string,
	): Promise<string | null>;
	listCheckReceipts(): Promise<{ checkSuiteId: string; pullNumber: number; headSha: string }[]>;
	recordPullRequestReview(
		provider: string,
		externalId: string,
		installationId: string,
		number: number,
		commit: string,
		reviewId: string,
		reviewerId: string,
		connection: string,
		submittedAt: number | null,
	): Promise<boolean>;
	reviewContinuationEvidence(input: {
		provider: "github";
		repositoryExternalId: string;
		installationId: string;
		pullNumber: number;
		reviewCommit: string;
		reviewId: string;
		reviewerId: string;
	}): Promise<{ eligible: true } | { eligible: false; reason: string }>;
	enqueueEvidenceStatus(
		externalId: string,
		head: string,
		number?: number,
	): Promise<"accepted" | "skipped" | "moving">;
	publishEvidenceStatus(
		externalId: string,
		head: string,
		number?: number,
	): Promise<"accepted" | "skipped" | "moving">;
	testExpirePullRequestEvidenceRetention(externalId: string, pullNumber: number): Promise<boolean>;
	pullRequestNeedingEvidence(
		externalId: string,
		number: number,
		head: string,
	): Promise<{ owner: string; name: string } | null>;
	getAssetVersion(assetId: string): Promise<AssetVersion | null>;
	requestScans(repositoryIds: string[], force?: boolean): Promise<number>;
	syncRepositories(inputs: RepositoryInput[]): Promise<string[]>;
	applyScan(repositoryId: string, scan: ScanResult): Promise<unknown>;
	setProjectRepositories(projectId: string, repositoryIds: string[]): Promise<Project | null>;
	addToLibrary(sourceAssetId: string, target: LibraryTarget): Promise<string>;
	createLibraryAsset(input: WrittenAssetInput): Promise<string>;
	editLibraryAsset(input: LibraryEditInput): Promise<number>;
	listLibrary(): Promise<LibraryEntry[]>;
	createSetup(input: SetupInput): Promise<Setup>;
	listSetups(): Promise<SetupEntry[]>;
	setSetupAssets(setupId: string, pins: SetupPins): Promise<Setup | null>;
	getSetup(setupId: string): Promise<SetupDetail | null>;
	deleteSetup(setupId: string): Promise<boolean>;
	createTeam(input: NewTeamInput): Promise<Team>;
	listTeams(): Promise<TeamEntry[]>;
	saveFlow(input: FlowSave, by: string): Promise<Flow>;
	getFlow(flowId: string): Promise<Flow | null>;
	setFlowEnabled(flowId: string, enabled: boolean): Promise<Flow | null>;
	deleteFlow(flowId: string): Promise<unknown>;
	startFlowRun(flowId: string, input: FlowStart): Promise<FlowRunDetail>;
	getFlowRun(runId: string): Promise<FlowRunDetail | null>;
	beginFlowStep(runId: string, stepId: string): Promise<boolean>;
	endFlowStep(
		runId: string,
		stepId: string,
		end: { state: "succeeded" | "failed" | "stopped"; result?: string; error?: string },
	): Promise<void>;
	requestFlowApproval(runId: string, stepId: string, action: string): Promise<FlowApproval | null>;
	getFlowApproval(runId: string, stepId: string): Promise<FlowApproval | null>;
	setTeamGraph(teamId: string, graph: TeamGraphInput): Promise<Team | null>;
	applySetup(
		setupId: string,
		repositoryId: string,
		setupUrl?: string,
	): Promise<ApplyOutcome | ApplyRefusal>;
	saveProviderKey(input: ProviderKeyInput, addedBy: string): Promise<ProviderKey | ProviderRefusal>;
	checkProviderKey(provider: string): Promise<ProviderKey | ProviderRefusal>;
	listProviderKeys(): Promise<ProviderKey[]>;
	getModelKeyCaps(): Promise<ModelKeyCaps>;
	setModelKeyCaps(input: ModelKeyCapsInput): Promise<void>;
	removeProviderKey(provider: string): Promise<boolean>;
	listModels(provider: string): Promise<ProviderModel[] | ProviderRefusal>;
	gitlabConnect(
		input: GitLabConnectionInput,
		by: string,
	): Promise<{ connection: GitLabConnection; webhookSecret: string } | ProviderRefusal>;
	gitlabConnections(): Promise<GitLabConnection[]>;
	createAgent(input: AgentDefinitionInput): Promise<Agent>;
	updateAgent(
		agentId: string,
		input: AgentDefinitionUpdate,
		revision: number,
	): Promise<Agent | null>;
	getAgent(agentId: string): Promise<AgentDetail | null>;
	agentSnapshot(agentId: string): Promise<AgentSnapshot | null>;
	getAsset(assetId: string, version?: number): Promise<AssetDetail | null>;
	createMcpServer(input: McpServerInput): Promise<string>;
	editMcpServer(input: McpServerEditInput): Promise<number>;
	listMcpServers(): Promise<McpServerEntry[]>;
	mcpCheckTarget(assetId: string): Promise<TurnMcpServer | null>;
	mcpOAuthOpen(
		assetId: string,
	): Promise<{ serverUrl: string; verifier: string | null; tokens: unknown } | null>;
	mcpRefreshClaim(assetId: string): Promise<{ kind: "claimed"; lease: string } | { kind: "busy" }>;
	mcpRefreshRelease(assetId: string, lease: string): Promise<void>;
	mcpOAuthSave(
		assetId: string,
		parts: { verifier?: string | null; tokens?: unknown },
	): Promise<boolean>;
	mcpOAuthBegin(
		assetId: string,
		by: string,
	): Promise<{ state: string; serverUrl: string } | ProviderRefusal>;
	recordMcpCheck(
		assetId: string,
		result: McpCheckResult,
		actorId?: string,
	): Promise<McpCheck | null>;
	observeMcpTools(input: McpToolObservationInput): Promise<{
		refs: McpToolPinRef[];
		state: "pinned" | "unchanged" | "held" | "autoAccepted";
	} | null>;
	acceptMcpToolPin(
		assetId: string,
		version: number,
		pendingDigest: string,
		acceptedBy: string,
	): Promise<McpToolPin | null>;
	createEnvSet(input: EnvSetInput): Promise<string>;
	editEnvSet(input: EnvSetEditInput): Promise<number>;
	listEnvSets(): Promise<EnvSetEntry[]>;
	secretTiesFailedAt(): Promise<number | null>;
	setEnvSecret(input: EnvSecretInput, setBy: string): Promise<EnvSecret | EnvRefusal>;
	listConversations(startedBy: string): Promise<Conversation[]>;
	startConversation(agentId: string, startedBy: string): Promise<Conversation | null>;
	startTeamConversation(teamId: string, startedBy: string): Promise<Conversation | null>;
	getConversation(conversationId: string, startedBy: string): Promise<Conversation | null>;
	removeConversation(conversationId: string, startedBy: string): Promise<string[]>;
	conversationIds(): Promise<string[]>;
	beginTurn(conversationId: string, text: string): Promise<{ runId: string } | ProviderRefusal>;
	recordRunStartingRevision(
		runId: string,
		revision: RunStartingRevision,
		runtimePolicy?: EvaluationRuntimePolicy,
	): Promise<void>;
	recordRunPullRequest(runId: string, pullRequest: RunPullRequestInput): Promise<boolean>;
	finishRun(runId: string, finish: RunFinish): Promise<boolean>;
	listRuns(options?: { startedBy?: string; before?: RunCursor }): Promise<TotaledRun[]>;
	getRun(runId: string): Promise<TotaledRun | null>;
	saveEvaluationDraft(runId: string): Promise<unknown>;
	pauseAgent(agentId: string, by: string): Promise<unknown>;
	listCaseRuns(caseId: string): Promise<{ runId: string; status: string }[]>;
	listAgents(): Promise<Agent[]>;
	resumeAgent(agentId: string): Promise<boolean>;
	getEvaluationDraft(runId: string): Promise<EvaluationDraft | null>;
	listNestedRuns(runId: string): Promise<TotaledRun[]>;
	runUsage(since: number): Promise<RunUsage>;
	createTrigger(
		input: TriggerInput,
		createdBy: string,
	): Promise<{ trigger: Trigger; secret: string } | TriggerRefusal>;
	createScheduledTrigger(
		input: Omit<TriggerInput, "pullRequest">,
		createdBy: string,
	): Promise<{ trigger: Trigger } | TriggerRefusal>;
	createReviewTrigger(
		input: Omit<TriggerInput, "pullRequest">,
		createdBy: string,
	): Promise<{ trigger: Trigger } | TriggerRefusal>;
	updateTrigger(triggerId: string, patch: TriggerPatch): Promise<Trigger | null>;
	listTriggers(target?: TriggerTarget): Promise<TriggerEntry[]>;
	replaceTriggerSecret(
		triggerId: string,
		secret?: string,
	): Promise<{ trigger: Trigger; secret: string } | TriggerRefusal | null>;
	listWikis(): Promise<WikiEntry[]>;
	getWiki(repositoryId: string): Promise<WikiDetail | null>;
	getWikiPage(repositoryId: string, number: string): Promise<WikiPage | null>;
	startWiki(
		repositoryId: string,
		input: WikiStartInput,
		startedBy: string,
	): Promise<{ generation: string } | ProviderRefusal>;
	setUpTrackTriage(
		input: TrackTriagePlan,
		createdBy: string,
		setBy: string,
	): Promise<{ agent: Agent; trigger: Trigger; mcpServerId: string } | TriggerRefusal>;
	setUpTrackWork(
		input: TrackWorkPlan,
		createdBy: string,
		setBy: string,
	): Promise<{ agent: Agent; trigger: Trigger; mcpServerId: string } | TriggerRefusal>;
	setUpPullRequestReview(
		input: ReviewSetupPlan,
		createdBy: string,
	): Promise<{ agent: Agent; trigger: Trigger; instructionsId: string } | TriggerRefusal>;
	saveTrackSource(id: string, input: TrackSourceSave): Promise<"saved" | "duplicate" | "refused">;
	removeTrackSource(id: string): Promise<boolean>;
	setTelemetry(input: TelemetryInput, setBy: string): Promise<unknown>;
	listMemories(filter: MemoryFilter): Promise<MemoryPage>;
}

/** The address Agents sends from in tests. */
export const EMAIL_FROM = { name: "Gateweave Agents", email: "agents@agents.test" };

/**
 * A caller that gives up: it passes a request to the last isolate through a service binding and aborts
 * after a moment, which cancels the request there as a client going away does in production. A client
 * hanging up on Miniflare does not.
 */
const IMPATIENT = `
export default {
	async fetch(request, env) {
		const target = new Request(new URL(request.url).searchParams.get("to"), request);
		try {
			return await env.TARGET.fetch(target, { signal: AbortSignal.timeout(300) });
		} catch {
			return new Response("Stopped waiting", { status: 504 });
		}
	},
};
`;

// An early 413 can reset Node's loopback connection mid-upload on Windows. Finish the
// upload and restore the exact body in workerd before the real Worker sees its length.
const LARGE_REQUEST = `
export default {
	async fetch(request, env) {
		const targetUrl = new URL(request.url).searchParams.get("to");
		if (!targetUrl) throw new Error("Missing target URL");
		const body = await new Response(request.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
		const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", body)))
			.map((byte) => byte.toString(16).padStart(2, "0")).join("");
		if (digest !== request.headers.get("x-test-body-sha256")) {
			throw new Error("Large request body changed in transit");
		}
		const headers = new Headers(request.headers);
		headers.delete("host");
		headers.delete("x-test-body-sha256");
		headers.set("content-length", String(body.byteLength));
		return env.TARGET.fetch(targetUrl, { method: request.method, headers, body, redirect: "manual" });
	},
};
`;

// Stands in for Cloudflare Email Service behind the EMAIL binding: `send` keeps each message,
// and a fetch lists them.
const OUTBOX = `
import { WorkerEntrypoint } from "cloudflare:workers";
const sent = [];
export default class Outbox extends WorkerEntrypoint {
	async send(message) {
		sent.push(message);
		return { messageId: crypto.randomUUID() };
	}
	async fetch() {
		return Response.json(sent);
	}
}
`;

// Stands in for Gateweave Backup: a Worker with a service binding to the app's Backup entrypoint,
// as a deployment's backup Worker has. POST /<method> calls it with the body's array as arguments,
// and answers {result} or {error}.
const BACKUP = `
export default {
	async fetch(request, env) {
		const method = new URL(request.url).pathname.slice(1);
		try {
			return Response.json({ result: await env.AGENTS[method](...(await request.json())) });
		} catch (error) {
			return Response.json({ error: String(error?.message ?? error) });
		}
	},
};
`;

/** Every module of the built Worker. Its migrations are imported as text. */
function builtModules(): V4ModuleDefinition[] {
	const modules: V4ModuleDefinition[] = [];
	for (const file of readdirSync(serverDir, { recursive: true, encoding: "utf8" })) {
		const path = join(serverDir, file);
		if (file.endsWith(".js")) modules.push({ type: "ESModule", path });
		else if (file.endsWith(".sql")) modules.push({ type: "Text", path });
	}
	return modules;
}

/**
 * The built Worker in workerd, as deployed: D1 migrated and served at `origin` without a
 * network. Requests go in through `fetch`.
 *
 * Every outbound request fails, the way a deployed Worker's request to its own hostname does.
 * Agents needs no outside service for sign-in, so code that only works because local dev can
 * reach itself fails here instead of in production. Email is on, and lands in `emails()`.
 *
 * With `isolates` above 1, more copies of the Worker share the database and Durable Objects but
 * nothing in memory, as isolates in production do. `fetchIn` reaches a given one.
 *
 * With `github`, the Worker is set up as that GitHub App, and its requests to github.com and
 * api.github.com reach the fake instead of failing. With `models`, its requests to the model
 * providers' APIs reach that fake. Requests to a host in `hosts` reach its handler, as an MCP
 * server elsewhere would be reached. It has a `SECRETS_KEY` unless `secrets` is false, which leaves it
 * sealing under the key from `BETTER_AUTH_SECRET` as a first deploy does, and the
 * other settings in `settings` (such as `WORKERS_AI_TOKEN`, which offers Workers AI).
 */
export async function startAgents(
	origin: string,
	{
		isolates = 1,
		github,
		models,
		hosts = {},
		secrets = true,
		withoutDatabase = false,
		withoutSecret = false,
		withSandbox = false,
		settings = {},
		isolateSettings = [],
	}: {
		isolates?: number;
		github?: FakeGitHub;
		models?: FakeModels;
		hosts?: Record<string, (request: Request) => Response | Promise<Response>>;
		secrets?: boolean;
		/** What a branch's Preview lacks. */
		withoutDatabase?: boolean;
		withoutSecret?: boolean;
		withSandbox?: boolean;
		settings?: Record<string, string>;
		/** Settings that only this copy has, as a deployment's old and new versions would differ. */
		isolateSettings?: Record<string, string>[];
	} = {},
) {
	const config = JSON.parse(readFileSync(join(serverDir, "wrangler.json"), "utf8")) as BuiltConfig;
	const outbound: string[] = [];
	const logs: WorkerLog[] = [];
	const modules = builtModules();
	const secret = randomBytes(32).toString("base64url");
	const secretsKey = randomBytes(32).toString("base64");
	const names = Array.from({ length: isolates }, (_, i) =>
		i === 0 ? "agents" : `agents-${i + 1}`,
	);
	// Miniflare 5 still takes its documented v4 options through this converter. `changed` is what
	// `restartWith` sets or, with null, takes away.
	const options = (changed: Record<string, string | null> = {}) =>
		convertV4MiniflareOptions({
			// Keep what the Worker logs for `logs`, and still show it as Miniflare would.
			handleStructuredLogs: (log) => {
				logs.push(log);
				console.error(`[worker ${log.level}] ${log.message}`);
			},
			workers: [
				...names.map((name, index) => ({
					name,
					// Requests go to the first copy unless their host is another copy's route.
					routes: index === 0 ? [] : [`${name}.test/*`],
					modules,
					modulesRoot: serverDir,
					compatibilityDate: config.compatibility_date,
					compatibilityFlags: config.compatibility_flags,
					bindings: Object.fromEntries(
						Object.entries<string | null>({
							...(withoutSecret ? {} : { BETTER_AUTH_SECRET: secret }),
							BETTER_AUTH_URL: origin,
							// Marks the harness's workers so tests-only settings are honored here and
							// nowhere else.
							AGENTS_TEST_HARNESS: "1",
							EMAIL_FROM: `${EMAIL_FROM.name} <${EMAIL_FROM.email}>`,
							...(secrets ? { SECRETS_KEY: secretsKey } : {}),
							...settings,
							...isolateSettings[index],
							...github?.bindings(),
							...changed,
						}).filter(([, value]) => value !== null),
					),
					serviceBindings: { EMAIL: "outbox" },
					d1Databases: { [withoutDatabase ? "UNBOUND_DB" : "DB"]: "agents-test" },
					// Every copy uses the first one's Durable Objects.
					durableObjects: {
						...(withSandbox && {
							SANDBOX: { className: "RunnerSandbox", useSQLite: true, scriptName: names[0] },
						}),
						REGISTRY: { className: "RegistryDO", useSQLite: true, scriptName: names[0] },
						RATE_LIMITER: { className: "RateLimiter", useSQLite: true, scriptName: names[0] },
						CONVERSATIONS: {
							className: "ConversationAgent",
							useSQLite: true,
							scriptName: names[0],
						},
					},
					// Every copy starts its wikis in the first one's workflow.
					workflows: {
						WIKI: {
							name: "gateweave-agents-wiki",
							className: "WikiWorkflow",
							...(index === 0 ? {} : { scriptName: names[0] }),
						},
						// It walks nothing while FLOWS is unset, as on staging.
						FLOW: {
							name: "gateweave-agents-flow",
							className: "FlowWorkflow",
							...(index === 0 ? {} : { scriptName: names[0] }),
						},
					},
					outboundService: (request: Request) => {
						outbound.push(request.url);
						const host = new URL(request.url).host;
						if (github && (host === "github.com" || host === "api.github.com")) {
							return github.handle(request);
						}
						if (models && host in MODEL_HOSTS) return models.handle(request);
						const handler = hosts[host];
						if (handler) return handler(request);
						return new Response("Outbound requests are blocked in this test", { status: 502 });
					},
				})),
				{
					name: "impatient",
					modules: true,
					script: IMPATIENT,
					routes: ["impatient.test/*"],
					compatibilityDate: config.compatibility_date,
					serviceBindings: { TARGET: names[names.length - 1] as string },
				},
				{
					name: "large-request",
					modules: true,
					script: LARGE_REQUEST,
					routes: ["large-request.test/*"],
					compatibilityDate: config.compatibility_date,
					serviceBindings: { TARGET: names[0] as string },
				},
				{
					name: "outbox",
					modules: true,
					script: OUTBOX,
					routes: ["outbox.test/*"],
					compatibilityDate: config.compatibility_date,
				},
				{
					name: "backup",
					modules: true,
					script: BACKUP,
					routes: ["backup.test/*"],
					compatibilityDate: config.compatibility_date,
					serviceBindings: { AGENTS: { name: names[0] as string, entrypoint: "Backup" } },
				},
				{
					name: "release-links",
					modules: true,
					script: BACKUP,
					routes: ["release-links.test/*"],
					compatibilityDate: config.compatibility_date,
					serviceBindings: { AGENTS: { name: names[0] as string, entrypoint: "ReleaseLinks" } },
				},
			],
		});
	const mf = new Miniflare(options());

	const db = await mf.getD1Database(withoutDatabase ? "UNBOUND_DB" : "DB");
	const migrations = join(app, "migrations");
	for (const file of readdirSync(migrations)
		.filter((name) => name.endsWith(".sql"))
		.sort()) {
		const statements = readFileSync(join(migrations, file), "utf8")
			.split("--> statement-breakpoint")
			.map((statement) => statement.trim())
			.filter(Boolean);
		await db.batch(statements.map((statement) => db.prepare(statement)));
	}

	/** A `fetch` that reaches one copy of the Worker directly. Redirects are returned. */
	async function fetchIn(
		isolate: number,
		input: string | URL | Request,
		init?: RequestInit,
	): Promise<Response> {
		const name = names[isolate];
		if (!name) throw new Error(`There are only ${names.length} isolates`);
		const request = new Request(input, init);
		const url = new URL(request.url);
		if (isolate > 0) url.host = `${name}.test`;
		const response = await mf.dispatchFetch(url, {
			method: request.method,
			headers: [...request.headers],
			body: request.body ? await request.arrayBuffer() : undefined,
			redirect: "manual",
		});
		const headers = new Headers();
		for (const [name, value] of response.headers) {
			if (name !== "set-cookie") headers.append(name, value);
		}
		for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
		const empty = response.status === 204 || response.status === 304;
		return new Response(empty ? null : await response.arrayBuffer(), {
			status: response.status,
			headers,
		});
	}

	const api = {
		/** A `fetch` that reaches the Worker directly. Redirects are returned, not followed. */
		fetch: (input: string | URL | Request, init?: RequestInit) => fetchIn(0, input, init),
		fetchIn,
		/** Sends an oversized request after restoring its exact bytes inside workerd. */
		fetchLarge: (url: string, init: { method: "POST"; headers: HeadersInit; body: string }) => {
			const body = Buffer.from(init.body, "utf8");
			const headers = new Headers(init.headers);
			headers.set("x-test-body-sha256", createHash("sha256").update(body).digest("hex"));
			return mf.dispatchFetch(`http://large-request.test/?to=${encodeURIComponent(url)}`, {
				method: init.method,
				headers: [...headers],
				body: gzipSync(body),
				redirect: "manual",
			});
		},
		/** Sends a request to the last isolate from a caller that stops waiting after a moment. */
		fetchAndStopWaiting: (url: string, init: RequestInit) =>
			mf.dispatchFetch(`http://impatient.test/?to=${encodeURIComponent(url)}`, {
				method: init.method,
				headers: [...new Headers(init.headers)],
				body: init.body as string,
			}),
		/**
		 * Opens a WebSocket to the Worker. Its status is 101 and `socket` is open, accepted, when
		 * the Worker took the upgrade.
		 */
		async connect(url: string, headers: Record<string, string>) {
			const response = await mf.dispatchFetch(url, {
				headers: { ...headers, Upgrade: "websocket" },
			});
			const socket = response.webSocket;
			socket?.accept();
			return { status: response.status, socket };
		},
		/** URLs the Worker tried to fetch from outside. */
		outbound,
		/** Everything the Worker has logged so far, oldest first. */
		logs,
		/** Every email sent so far, oldest first. Email goes out after the response. */
		async emails(): Promise<SentEmail[]> {
			const response = await mf.dispatchFetch("http://outbox.test/");
			return (await response.json()) as SentEmail[];
		},
		/**
		 * Calls the app's Backup entrypoint as Gateweave Backup's Worker would, through its service
		 * binding: what the method returned, or the message of what it threw.
		 */
		async backup<T>(method: "objects" | "read", ...args: unknown[]) {
			const response = await mf.dispatchFetch(`http://backup.test/${method}`, {
				method: "POST",
				body: JSON.stringify(args),
			});
			return (await response.json()) as { result?: T; error?: string };
		},
		async releaseLinkAcknowledged(workspaceId: string, releaseKey: string) {
			const response = await mf.dispatchFetch("http://release-links.test/acknowledged", {
				method: "POST",
				body: JSON.stringify([workspaceId, releaseKey]),
			});
			return (await response.json()) as { result?: boolean; error?: string };
		},
		/** The D1 database, for setting up state the app has no endpoint for. */
		db,
		/** The Worker's `BETTER_AUTH_SECRET`, for tests that sign what the app signs with it. */
		secret,
		/** Runs the Worker's Cron Trigger once, as Cloudflare would. */
		async runScheduled() {
			// Miniflare's Fetcher type leaves out the scheduled() workerd adds to every Worker stub.
			const worker = (await mf.getWorker(names[0])) as unknown as {
				scheduled(event: { cron: string; scheduledTime: Date }): Promise<unknown>;
			};
			await worker.scheduled({ cron: "29 3 * * *", scheduledTime: new Date() });
		},
		/** A rate limiter's Durable Object, to count against it as the app does. */
		async rateLimiter(name: string) {
			const namespace = (await mf.getDurableObjectNamespace("RATE_LIMITER")) as unknown as {
				getByName(name: string): {
					consume(
						rules: { window: number; max: number }[],
						pinned?: number,
					): Promise<{ allowed: boolean; retryAfter: number | null }>;
					spend(
						max: number,
						cost: number,
						resetAt: number,
						pinned?: number,
					): Promise<{ allowed: boolean; retryAfter: number | null }>;
				};
			};
			return namespace.getByName(name);
		},
		/** A workspace's registry, for the same purpose. */
		async registry(workspaceId: string): Promise<RegistryStub> {
			const namespace = (await mf.getDurableObjectNamespace("REGISTRY")) as unknown as {
				getByName(name: string): RegistryStub;
			};
			return namespace.getByName(workspaceId);
		},
		/** A conversation's Durable Object, to check what it holds. */
		async conversation(workspaceId: string, conversationId: string) {
			const namespace = (await mf.getDurableObjectNamespace("CONVERSATIONS")) as unknown as {
				getByName(name: string): {
					transcript(): Promise<string>;
					runTrace(runId: string): Promise<RunSpan[]>;
					replaySource(runId: string, step: number): Promise<string | null>;
					fetch(url: string): Promise<Response>;
					moveOut(token: string, to: string): Promise<unknown>;
					moveSeal(token: string, to: string): Promise<void>;
					destroy(): Promise<void>;
				};
			};
			// `conversationName` in packages/runtime.
			return namespace.getByName(`${workspaceId}:${conversationId}`);
		},
		async sandbox(workspaceId: string, conversationId: string) {
			const namespace = (await mf.getDurableObjectNamespace("SANDBOX")) as unknown as {
				getByName(name: string): {
					takeKeys(keys: [string, unknown][]): Promise<void>;
					moveKeys(): Promise<[string, unknown][]>;
				};
			};
			return namespace.getByName(`${workspaceId}:${conversationId}`);
		},
		/**
		 * Starts the Worker again with these settings changed, a null one taken away, as a deploy
		 * after its operator changed a secret does. The database and the Durable Objects keep what
		 * they hold. setOptions poisons the stubs callers already hold, so `db` is refreshed here
		 * and handed back for what a test checks right after the restart.
		 */
		restartWith: async (changed: Record<string, string | null>) => {
			await mf.setOptions(options(changed));
			api.db = await mf.getD1Database(withoutDatabase ? "UNBOUND_DB" : "DB");
			return api.db;
		},
		/** The `SECRETS_KEY` it started with, to give it back after taking it away. */
		secretsKey,
		dispose: () => mf.dispose(),
	};
	return api;
}
