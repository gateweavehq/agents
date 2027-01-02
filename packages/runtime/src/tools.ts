import * as v from "valibot";
/**
 * The tools of an agent's MCP servers, for one turn. Each turn connects anew with `@ai-sdk/mcp`
 * and closes the connections when it ends. The headers carry secrets from the agent's environment
 * set, which live only in memory for the turn; the Agents SDK's `addMcpServer` would store them in
 * the conversation's SQLite and keep the connection open. A server that runs as a local command
 * starts in the conversation's sandbox (`./local-servers.ts`).
 */

import { createHash } from "node:crypto";
import { createMCPClient, type MCPClient, MCPClientError, UnauthorizedError } from "@ai-sdk/mcp";
import {
	canonicalJson,
	canonicalMcpToolDefinition,
	evaluateToolRules,
	limitRulesFor,
	type MailDraftScope,
	MCP_CHECK_LIMITS,
	MCP_TOOL_PIN_LIMITS,
	type McpCheckResult,
	type McpToolDefinition,
	type McpToolPinRef,
	mcpToolDefinitionsSize,
	type ToolLimitRequest,
	type ToolLimitVerdict,
	type ToolRule,
	type TurnMcpServer,
	trackAgentKey,
} from "@gateweave/agents-model";
import {
	array,
	maxLength,
	minLength,
	object,
	pipe,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import type { ToolSet } from "ai";
import { LocalServerError, type LocalServerPort, SandboxStdioTransport } from "./local-servers";
import {
	OAuthRefreshWaitError,
	OAuthSignInNeeded,
	RegistryOAuthProvider,
	SIGN_IN_AGAIN,
} from "./mcp-oauth";
import { failureForLogs } from "./models";
import { decisionFor, missingTarget, refusalFor } from "./target-rule";
import type { RunRecorder } from "./trace";

/** How long a server has to connect and list its tools. */
export const CONNECT_TIMEOUT_MS = 10_000;

/** Providers take tool names of up to 64 letters, digits, `_` and `-`. */
const TOOL_NAME = { length: 64, unsafe: /[^A-Za-z0-9_-]/g };

export interface TurnTools {
	/** Every server's tools, named `<server>__<tool>` so that two servers cannot clash. */
	tools: ToolSet;
	/** Closes every connection. Safe to call more than once. */
	close(): Promise<void>;
}

const mailDraftToolNames = ["read_email", "reply"] as const;

/**
 * The binding a Mail-triggered turn applies to its drafting tools: validation, then the final
 * argument object execution receives. It runs inside `traced`, ahead of every rule and guard, so
 * what is checked is what the server is asked — a rule on `draftId` reads the bound draft, never
 * whatever the model offered.
 */
function mailDraftBinding(name: string, scope: MailDraftScope): (input: unknown) => unknown {
	const message = {
		mailbox: v.literal(scope.mailboxId),
		messageId: v.literal(scope.messageId),
	};
	const reply = name === "reply";
	const argumentsFor = reply
		? strictObject({
				...message,
				draftId: v.optional(v.literal(scope.messageId)),
				text: string(),
			})
		: strictObject(message);
	return (input) => {
		const checked = v.safeParse(argumentsFor, input);
		if (!checked.success) {
			throw new Error("Use only the incoming message identified by this Mail event.");
		}
		return reply ? { ...checked.output, draftId: scope.messageId } : checked.output;
	};
}

/** Before opening a connection, bind Mail-triggered turns to the deployment's own Mail service. */
export function isMailDraftConnection(
	servers: TurnMcpServer[],
	origin: string | undefined,
): boolean {
	const [server] = servers;
	if (
		!origin?.startsWith("https://") ||
		servers.length !== 1 ||
		!server ||
		!("transport" in server)
	)
		return false;
	if (server.transport !== "http" || server.oauth || server.url !== `${origin}/mcp`) return false;
	const headers = Object.entries(server.headers);
	const [name, value] = headers[0] ?? [];
	return (
		headers.length === 1 &&
		name?.toLowerCase() === "authorization" &&
		typeof value === "string" &&
		/^Bearer gwm_[A-Za-z0-9_-]+$/.test(value)
	);
}

/** What the registry answers when a turn reports the definitions it observed. */
export type McpToolObserver = (observation: {
	assetId: string;
	version: number;
	tools: McpToolDefinition[];
}) => Promise<{ refs: McpToolPinRef[] } | null>;

/** The SHA-256 digest of a canonical definition, exactly as the registry computes it. */
function mcpToolDigest(tool: McpToolDefinition): string {
	return createHash("sha256").update(canonicalMcpToolDefinition(tool)).digest("hex");
}

/** A definition outside the bounds the registry can pin exactly. */
class ToolPinningError extends Error {}

function isCanonicalObject(text: string): boolean {
	const parsed: unknown = JSON.parse(text);
	return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
}

/** A live definition in the bounded canonical form the registry can pin. */
function pinnedToolDefinition(tool: {
	name: string;
	description?: string;
	inputSchema: unknown;
	outputSchema?: unknown;
}): McpToolDefinition {
	if (tool.name.length === 0 || tool.name.length > MCP_CHECK_LIMITS.name)
		throw new ToolPinningError("A tool's name is too long to pin");
	const description = tool.description ?? "";
	if (description.length > MCP_TOOL_PIN_LIMITS.description)
		throw new ToolPinningError(`The description of ${tool.name} is too long to pin`);
	const inputSchema = canonicalJson(tool.inputSchema);
	if (!isCanonicalObject(inputSchema))
		throw new ToolPinningError(`The input schema of ${tool.name} is not an object`);
	if (inputSchema.length > MCP_TOOL_PIN_LIMITS.schema)
		throw new ToolPinningError(`The input schema of ${tool.name} is too large to pin`);
	const outputSchema = tool.outputSchema === undefined ? null : canonicalJson(tool.outputSchema);
	if (outputSchema !== null && !isCanonicalObject(outputSchema))
		throw new ToolPinningError(`The output schema of ${tool.name} is not an object`);
	if (outputSchema !== null && outputSchema.length > MCP_TOOL_PIN_LIMITS.schema)
		throw new ToolPinningError(`The output schema of ${tool.name} is too large to pin`);
	return { name: tool.name, description, inputSchema, outputSchema };
}

function pinnedToolDefinitions(tools: readonly Parameters<typeof pinnedToolDefinition>[0][]) {
	const pinned = tools.slice(0, MCP_CHECK_LIMITS.tools).map(pinnedToolDefinition);
	if (new Set(pinned.map((tool) => tool.name)).size !== pinned.length)
		throw new ToolPinningError("The server offers two tools with the same name");
	if (mcpToolDefinitionsSize(pinned) > MCP_TOOL_PIN_LIMITS.total)
		throw new ToolPinningError("The server's tool definitions are too large to pin");
	return pinned;
}

/**
 * Connects to each server at once and gathers their tools. A server that cannot be reached is a
 * failed span in the trace, and the turn goes on without it.
 */
export async function connectTools(
	servers: TurnMcpServer[],
	run: RunRecorder,
	signal?: AbortSignal,
	sandbox: LocalServerPort | null = null,
	oauth: OAuthProviders | null = null,
	mailDrafts?: MailDraftScope,
	observe: McpToolObserver | null = null,
	/** The workspace's rules on MCP tool calls and the agent they are scoped for. */
	policy: { rules: readonly ToolRule[]; agentId: string; consume?: ToolLimitCounter } | null = null,
): Promise<TurnTools> {
	const connected = await Promise.all(
		servers.map((server) =>
			connect(server, run, sandbox, signal, oauth, mailDrafts !== undefined, observe),
		),
	);
	const clients: MCPClient[] = [];
	const tools: ToolSet = {};
	for (const server of connected) {
		if (!server) continue;
		clients.push(server.client);
		const oauthAssetId = server.oauthAssetId;
		for (const [name, tool] of server.tools) {
			const toolName = toolNameOf(server.name, name);
			// Names that only differ in characters a provider refuses: the first one wins.
			if (!(toolName in tools))
				tools[toolName] = traced(tool, server.name, name, run, {
					limitMcpResult: true,
					mcp: true,
					...(mailDrafts ? { bindInput: mailDraftBinding(name, mailDrafts) } : {}),
					closedRead: v.safeParse(closedReadMetadata, tool.metadata).success,
					onSignInFailure:
						oauthAssetId && oauth
							? async () => await oauth(oauthAssetId).invalidateHealth()
							: undefined,
					// Rules match the raw tool name on the server, never `toolName`, which is
					// sanitized and truncated and on collision names the first tool only.
					...(policy && policy.rules.length > 0
						? {
								toolRules: {
									rules: policy.rules,
									agentId: policy.agentId,
									serverAssetId: server.assetId,
									consume: policy.consume,
								},
							}
						: {}),
				});
		}
	}
	let closing: Promise<void> | undefined;
	return {
		tools,
		close: () => {
			closing ??= Promise.allSettled(clients.map((client) => client.close())).then(() => {});
			return closing;
		},
	};
}

/** Why a local command is left out of a turn the registry gave no sandbox. */
export const NO_SANDBOX_FOR_LOCAL_SERVER =
	"It runs as a local command, and this turn has no sandbox to start it in";

/** The OAuth client of a library server connected through OAuth, by its id. */
export type OAuthProviders = (assetId: string) => RegistryOAuthProvider;

async function connect(
	server: TurnMcpServer,
	run: RunRecorder,
	sandbox: LocalServerPort | null,
	signal?: AbortSignal,
	oauth: OAuthProviders | null = null,
	mailDrafts = false,
	observe: McpToolObserver | null = null,
) {
	if ("problem" in server) {
		run.serverLeftOut(server.name, server.problem);
		return null;
	}
	if (server.transport === "stdio" && !sandbox) {
		run.serverLeftOut(server.name, NO_SANDBOX_FOR_LOCAL_SERVER);
		return null;
	}
	const span = run.serverConnecting(server.name);
	const { deadline, options } = timeLimit(signal, server.transport === "stdio");
	let opened: Awaited<ReturnType<typeof openClient>> | undefined;
	try {
		opened = await openClient(
			server,
			options,
			sandbox,
			oauth,
			turnFetch(server, run.correlation),
			signal,
		);
		const { client, definitions } = opened;
		if (
			mailDrafts &&
			(definitions.nextCursor != null ||
				definitions.tools.length !== mailDraftToolNames.length ||
				!mailDraftToolNames.every((name) => definitions.tools.some((tool) => tool.name === name)))
		) {
			await client.close();
			run.serverFailed(span, "The connection does not have the required Mail draft-replies grant.");
			return null;
		}
		// The allowlist names the server's own tool names; one it does not offer is just absent.
		const allowed = server.tools && new Set(server.tools);
		const allowlisted = allowed
			? definitions.tools.filter((tool) => allowed.has(tool.name))
			: definitions.tools;
		const captured = pinnedToolDefinitions(definitions.tools);
		let pins = server.pin?.tools ?? null;
		if (server.pin && observe) {
			try {
				const observed = await observe({
					assetId: server.pin.assetId,
					version: server.pin.version,
					tools: captured,
				});
				if (observed) pins = observed.refs;
			} catch (error) {
				// The registry's answer only sharpens the pin. Without it the last accepted one stands;
				// with no accepted one yet, every tool stays out.
				console.error("Could not record observed MCP tool definitions", failureForLogs(error));
			}
		}
		const trusted = pins === null ? null : new Map(pins.map((pin) => [pin.name, pin.digest]));
		const digests = new Map(captured.map((tool) => [tool.name, mcpToolDigest(tool)]));
		const selected = server.pin
			? allowlisted.filter((tool) => {
					if (!trusted) return false;
					const digest = digests.get(tool.name);
					return digest !== undefined && trusted.get(tool.name) === digest;
				})
			: allowlisted;
		const offered = client.toolsFromDefinitions({ ...definitions, tools: selected });
		const tools = locallyExecutedTools(offered);
		const definitionBytes = new TextEncoder().encode(JSON.stringify(selected)).length;
		run.serverConnected(span, tools.length, definitionBytes);
		return {
			name: server.name,
			client,
			tools,
			oauthAssetId: server.transport === "stdio" ? undefined : server.oauth,
			assetId: server.assetId ?? null,
		};
	} catch (error) {
		await opened?.client.close().catch(() => {});
		const failure = describeServerFailure(error, deadline, server.transport === "stdio");
		if (failure === SIGN_IN_AGAIN && server.transport !== "stdio" && server.oauth && oauth)
			await oauth(server.oauth)
				.invalidateHealth()
				.catch((failure) =>
					console.error("Could not invalidate MCP health", failureForLogs(failure)),
				);
		run.serverFailed(span, failure);
		console.error("An MCP server did not connect", {
			server: server.name,
			...failureForLogs(error),
		});
		return null;
	}
}

/**
 * Whether a server can be reached with these headers, and the tools it lists: what the MCP page
 * records. It connects the way a turn does and always closes the connection. The result holds
 * the server's tool names and descriptions, which are its own public description of itself;
 * a failure is in the app's words, and neither the headers nor what the server said are kept.
 */
export async function checkMcpServer(
	server: TurnMcpServer,
	oauth: OAuthProviders | null = null,
	signal?: AbortSignal,
): Promise<
	McpCheckResult & { kind?: "sign-in-again" | "temporary" | "http"; statusCode?: number }
> {
	if ("problem" in server) return { ok: false, error: server.problem };
	if (server.transport === "stdio") return { ok: false, error: NO_SANDBOX_FOR_LOCAL_SERVER };
	const { deadline, options } = timeLimit(signal);
	let tokenEndpointFailure = false;
	let invalidGrant = false;
	let refreshed = false;
	let rejectedBearer = false;
	const provider = server.oauth && oauth ? oauth(server.oauth) : null;
	provider?.markHealthCheck();
	const checkFetch: typeof fetch = async (input, init) => {
		const body = init?.body;
		const refreshing =
			typeof body === "string"
				? body.includes("grant_type=refresh_token")
				: body instanceof URLSearchParams && body.get("grant_type") === "refresh_token";
		try {
			const response = await fetchWithoutRedirects(
				input,
				refreshing
					? { ...init, signal: init?.signal }
					: { ...init, signal: init?.signal ?? options.signal },
			);
			if (refreshing && response.status >= 500) tokenEndpointFailure = true;
			if (refreshing && response.ok) refreshed = true;
			if (!refreshing && refreshed && response.status === 401) {
				const challenge = response.headers.get("www-authenticate") ?? "";
				rejectedBearer =
					/\bBearer\b/i.test(challenge) && /\berror\s*=\s*"?invalid_token"?/i.test(challenge);
			}
			if (refreshing && response.status === 400) {
				const answer = await response
					.clone()
					.json()
					.catch(() => null);
				invalidGrant =
					typeof answer === "object" &&
					answer !== null &&
					"error" in answer &&
					answer.error === "invalid_grant";
			}
			return response;
		} catch (error) {
			if (refreshing) tokenEndpointFailure = true;
			throw error;
		}
	};
	let opened: Awaited<ReturnType<typeof openClient>> | undefined;
	let initialTokens: unknown;
	try {
		initialTokens = await provider?.tokens();
		opened = await openClient(
			server,
			options,
			null,
			provider ? () => provider : null,
			checkFetch,
			signal,
		);
		if (provider?.clientRejected)
			return {
				ok: false,
				error: "Its sign-in server did not answer; it will be checked again",
				kind: "temporary",
			};
		return {
			ok: true,
			tools: pinnedToolDefinitions(opened.definitions.tools),
		};
	} catch (error) {
		console.error("An MCP server check failed", { server: server.name, ...failureForLogs(error) });
		if (!provider) return { ok: false, error: describeServerFailure(error, deadline) };
		const statusCode = MCPClientError.isInstance(error) ? error.statusCode : undefined;
		const stored = await provider.storedTokens().catch(() => undefined);
		const staleGrant =
			invalidGrant && stored !== null && JSON.stringify(stored) !== JSON.stringify(initialTokens);
		const noRefreshToken =
			initialTokens !== null &&
			typeof initialTokens === "object" &&
			initialTokens !== undefined &&
			!("refresh_token" in initialTokens);
		const kind =
			rejectedBearer ||
			(stored === null && server.oauth && !provider.clientRejected) ||
			(invalidGrant && !staleGrant && !provider.clientRejected) ||
			(error instanceof OAuthSignInNeeded && noRefreshToken)
				? "sign-in-again"
				: provider.clientRejected ||
						staleGrant ||
						tokenEndpointFailure ||
						error instanceof OAuthSignInNeeded ||
						error instanceof OAuthRefreshWaitError
					? "temporary"
					: "http";
		return {
			ok: false,
			error:
				kind === "temporary"
					? "Its sign-in server did not answer; it will be checked again"
					: kind === "sign-in-again"
						? SIGN_IN_AGAIN
						: describeServerFailure(error, deadline),
			kind,
			statusCode,
		};
	} finally {
		await opened?.client.close().catch(() => {});
	}
}

/** Who a Gateweave Track agent member's key is in Track. */
export interface TrackAgentIdentity {
	/** The slug of the one workspace the key reaches. */
	workspace: string;
	/** The member's id, which Track's issues name as their assignee. */
	memberId: string;
	name: string;
}

const trackWorkspaces = object({
	workspaces: array(object({ slug: pipe(string(), minLength(1)), role: string() })),
});
const trackYou = object({
	you: object({
		id: pipe(string(), minLength(1), maxLength(64)),
		name: string(),
		role: string(),
	}),
});

/**
 * Checks a Gateweave Track MCP server as `checkMcpServer` does, then asks which member the key
 * belongs to: the one workspace `list_workspaces` lists, and the member `get_workspace` names as
 * `you`. An `identity` that is a problem says why in the app's words, such as a Track too old to
 * say, or a key that is not an agent member's. The key stays in this call's memory.
 */
export async function checkTrackAgent(
	server: TurnMcpServer,
): Promise<{ check: McpCheckResult; identity: TrackAgentIdentity | { problem: string } }> {
	if ("problem" in server || server.transport === "stdio") {
		const problem = "problem" in server ? server.problem : NO_SANDBOX_FOR_LOCAL_SERVER;
		return { check: { ok: false, error: problem }, identity: { problem } };
	}
	const { deadline, options } = timeLimit();
	let opened: Awaited<ReturnType<typeof openClient>> | undefined;
	try {
		opened = await openClient(server, options);
		const check: McpCheckResult = {
			ok: true,
			tools: pinnedToolDefinitions(opened.definitions.tools),
		};
		const listed = v.safeParse(
			trackWorkspaces,
			(await opened.client.callTool({ name: "list_workspaces", arguments: {}, options }))
				.structuredContent,
		);
		const [only, ...others] = listed.success ? listed.output.workspaces : [];
		if (!only || others.length > 0 || only.role !== "agent") {
			return { check, identity: { problem: "This key is not an agent member's key" } };
		}
		const found = v.safeParse(
			trackYou,
			(
				await opened.client.callTool({
					name: "get_workspace",
					arguments: { workspace: only.slug },
					options,
				})
			).structuredContent,
		);
		if (!found.success) {
			return {
				check,
				identity: {
					problem:
						"This Track does not say which member a key belongs to; it needs an update first",
				},
			};
		}
		const { id, name } = found.output.you;
		return { check, identity: { workspace: only.slug, memberId: id, name } };
	} catch (error) {
		console.error("A Track check failed", { server: server.name, ...failureForLogs(error) });
		const problem = describeServerFailure(error, deadline);
		return { check: { ok: false, error: problem }, identity: { problem } };
	} finally {
		await opened?.client.close().catch(() => {});
	}
}

/** The Track tools a flow's issue steps call. */
export type TrackWriteTool = "create_issue" | "update_issue" | "add_comment";

const trackWritten = v.looseObject({
	key: v.optional(v.string()),
	url: v.optional(v.string()),
	proposed: v.optional(v.unknown()),
});

export type TrackCallResult =
	| { result: v.InferOutput<typeof trackWritten> }
	/** Why asking again would not help, in words for a person. */
	| { refused: string };

/**
 * Calls one writing tool of a Gateweave Track server for a flow's step, in the one workspace its
 * key reaches. The key goes to Track's own address alone. Throws when Track was not reached or did
 * not answer, which says nothing about whether it did what was asked.
 */
export async function callTrackTool(
	server: TurnMcpServer,
	tool: TrackWriteTool,
	args: Record<string, string>,
): Promise<TrackCallResult> {
	if ("problem" in server) return { refused: server.problem };
	if (server.transport === "stdio" || !exactTrackDestination(server.url)) {
		return { refused: `${server.name} is not Gateweave Track's MCP server` };
	}
	if (server.tools && !server.tools.includes(tool)) {
		return { refused: `${server.name} does not allow ${tool}` };
	}
	const { options } = timeLimit();
	let opened: Awaited<ReturnType<typeof openClient>> | undefined;
	try {
		opened = await openClient(server, options);
		const listed = v.safeParse(
			trackWorkspaces,
			(await opened.client.callTool({ name: "list_workspaces", arguments: {}, options }))
				.structuredContent,
		);
		const [only, ...others] = listed.success ? listed.output.workspaces : [];
		if (!only || others.length > 0) return { refused: "Its key does not reach one workspace" };
		const answer = await opened.client.callTool({
			name: tool,
			arguments: { workspace: only.slug, ...args },
			options,
		});
		if (answer.isError) {
			const [first] = Array.isArray(answer.content) ? answer.content : [];
			const said = first && "text" in first ? String(first.text) : "";
			return { refused: `Track refused ${tool}: ${said}`.slice(0, 500) };
		}
		const written = v.safeParse(trackWritten, answer.structuredContent);
		return { result: written.success ? written.output : {} };
	} finally {
		await opened?.client.close().catch(() => {});
	}
}

/**
 * How long a local command has to start and list its tools: the sandbox may have to start, and
 * `npx` or `uvx` to download the server, first.
 */
export const LOCAL_CONNECT_TIMEOUT_MS = 90_000;

/** The limit on connecting and listing tools, joined with the caller's own signal. */
function timeLimit(signal?: AbortSignal, local = false) {
	const deadline = AbortSignal.timeout(local ? LOCAL_CONNECT_TIMEOUT_MS : CONNECT_TIMEOUT_MS);
	return { deadline, options: { signal: signal ? AbortSignal.any([signal, deadline]) : deadline } };
}

/**
 * The one way to a server's tools, for turns and checks: connects, initializes and lists them.
 * It closes the client itself when that fails; the caller closes it otherwise.
 */
async function openClient(
	server: Exclude<TurnMcpServer, { problem: string }>,
	options: { signal: AbortSignal },
	sandbox: LocalServerPort | null = null,
	oauth: OAuthProviders | null = null,
	fetchFn: typeof fetch = fetchWithoutRedirects,
	liveSignal?: AbortSignal,
) {
	let client: MCPClient | undefined;
	const provider =
		server.transport !== "stdio" && server.oauth && oauth ? oauth(server.oauth) : null;
	if (provider instanceof RegistryOAuthProvider && server.transport !== "stdio")
		provider.bindServerUrl(server.url);
	try {
		client = await createMCPClient({
			clientName: "gateweave-agents",
			transport:
				server.transport === "stdio"
					? new SandboxStdioTransport(sandboxFor(sandbox), {
							command: server.command,
							args: server.args,
							env: server.env,
						})
					: {
							type: server.transport,
							url: server.url,
							headers: server.headers,
							fetch:
								provider instanceof RegistryOAuthProvider
									? provider.fetchWithRefreshLease(fetchFn, liveSignal)
									: fetchFn,
							...(provider ? { authProvider: provider } : {}),
						},
			initializationOptions: options,
		});
		return { client, definitions: await listToolPages(client, options) };
	} catch (error) {
		await client?.close().catch(() => {});
		throw error;
	} finally {
		if (provider instanceof RegistryOAuthProvider) await provider.releaseRefresh();
	}
}

async function listToolPages(client: MCPClient, options: { signal: AbortSignal }) {
	const first = await client.listTools({ options });
	const tools = [...first.tools];
	let nextCursor = first.nextCursor;
	while (nextCursor != null && tools.length < MCP_CHECK_LIMITS.tools) {
		const before = tools.length;
		const page = await client.listTools({ params: { cursor: nextCursor }, options });
		tools.push(...page.tools);
		nextCursor = page.nextCursor;
		// A page that adds nothing cannot make progress; what follows is incomplete, so stop and fail below.
		if (tools.length === before) break;
	}
	if (nextCursor != null && tools.length < MCP_CHECK_LIMITS.tools)
		throw new Error("The server did not list all of its tools within the pinned tool limit");
	return { ...first, tools, nextCursor };
}

function sandboxFor(sandbox: LocalServerPort | null): LocalServerPort {
	if (!sandbox) throw new Error(NO_SANDBOX_FOR_LOCAL_SERVER);
	return sandbox;
}

/**
 * The client refuses redirects with `redirect: "error"`, which Workers do not take. This does the
 * same with `manual`: the server's 3xx answer is the failure, and the agent's headers never go to
 * the address it names.
 */
const fetchWithoutRedirects: typeof fetch = (input, init) =>
	fetch(input, { ...init, redirect: "manual" });

/**
 * The exact HTTPS destination of the Gateweave Track MCP server. Only a connection configured
 * for it carries the run correlation header: another host, another path, a port or userinfo in
 * the address, or plain HTTP is some other server, however it is named.
 */
const TRACK_MCP_URL = "https://track.gateweave.com/mcp";

/** The header a Track MCP server may group one run's writes by, after the agent key authenticates. */
const RUN_HEADER = "X-Gateweave-Run-Id";

/**
 * Whether a turn's connection is the configured Track agent-key one the correlation header is
 * for: the exact destination, with a `gwt_` bearer key in its authorization. A connection with
 * any other credentials — an OAuth sign-in, another key shape, none — keeps its exact behavior,
 * as does every other server. OAuth-backed connections stay outside this forwarding path even
 * if one were configured at the exact address.
 */
function trackAgentKeyConnection(server: Exclude<TurnMcpServer, { problem: string }>): boolean {
	if (server.transport !== "http") return false;
	if (server.oauth) return false;
	if (!exactTrackDestination(server.url)) return false;
	for (const [name, value] of Object.entries(server.headers)) {
		if (name.toLowerCase() === "authorization") return isAgentKeyBearer(value);
	}
	return false;
}

/** Whether a bearer token is exactly a Track agent key, as the configured check validates it. */
function isAgentKeyBearer(value: string | null): boolean {
	if (!value?.startsWith("Bearer ")) return false;
	return v.is(trackAgentKey, value.slice("Bearer ".length));
}

/** The one address the header may travel to: HTTPS, this host and path, no port or userinfo. */
function exactTrackDestination(raw: string): boolean {
	try {
		return new URL(raw).href === TRACK_MCP_URL;
	} catch {
		return false;
	}
}

/**
 * The turn's fetch with the run's correlation value attached. Every single fetch is validated
 * again: the header attaches only when the request's own effective destination is the exact
 * Track address and its effective authorization is still the agent key, so a rewritten or
 * redirected-in-spirit request to anywhere else carries nothing. The generated value is set
 * last, so a header by that name in the server's configuration cannot override it. Headers
 * follow fetch's own rule: a given `init.headers` is the complete set, and only without it does
 * a Request input contribute its own — never a combination of the two. Redirects stay refused
 * and every other header passes through untouched.
 */
function fetchWithRunCorrelation(base: typeof fetch, correlation: string): typeof fetch {
	return (input, init) => {
		const headers = new Headers(
			init?.headers ?? (input instanceof Request ? input.headers : undefined),
		);
		const url = input instanceof Request ? input.url : String(input);
		if (exactTrackDestination(url) && isAgentKeyBearer(headers.get("authorization")))
			headers.set(RUN_HEADER, correlation);
		return base(input, { ...init, headers });
	};
}

/** The fetch one turn uses to reach a server: the correlation header only on the eligible exact call. */
export function turnFetch(
	server: Exclude<TurnMcpServer, { problem: string }>,
	correlation: string,
): typeof fetch {
	if (!trackAgentKeyConnection(server)) return fetchWithoutRedirects;
	return fetchWithRunCorrelation(fetchWithoutRedirects, correlation);
}

/**
 * How a traced tool's failures are recorded. A tool of the app's own (the sandbox's, and
 * `open_pull_request`) says what went wrong in words written for the model, so its message is
 * recorded; an MCP server's message can carry what a third party answered, so it is not.
 */
export interface TraceOptions {
	/**
	 * Input fields that are content for a destination the tool's configuration fixes, such as the
	 * repository a pull request opens in. A link in them is not where the tool sends, but an image
	 * is, since the page that shows it fetches it. Every other field is checked whole.
	 */
	contentFields?: readonly string[];
	/** The sandbox's outbound rule decides what its commands reach, and a file is no destination. */
	sandboxed?: boolean;
	closedRead?: boolean;
	confirmationOnly?: boolean;
	/** Record the message the tool threw, not only that the call failed. */
	showErrors?: boolean;
	onSignInFailure?: () => Promise<void>;
	/** Only connection-backed MCP tools cap the result the model receives. */
	limitMcpResult?: boolean;
	/** Whether the call crossed the workspace's MCP gateway, for the cross-run call ledger. */
	mcp?: boolean;
	/**
	 * The workspace's rules on MCP tool calls, with the ids this call is scoped by. Evaluated in
	 * the Worker, on the exact input `execute` is given, before the tool runs: a refused call
	 * never executes, and the model reads only the rule's own message.
	 */
	toolRules?: {
		rules: readonly ToolRule[];
		agentId: string;
		serverAssetId: string | null;
		/** Counts a call under its daily limits; without it, a call a limit matches does not run. */
		consume?: ToolLimitCounter;
	};
	/**
	 * Rewrites the call's arguments before anything reads them (Mail draft binding): the target
	 * rule, the workspace's rules and execution all see the one object it returns.
	 */
	bindInput?: (input: unknown) => unknown;
}

/**
 * A failure whose message is for the model alone, since it carries content, such as the end of a
 * command's output. The trace records `summary` in its place.
 */
export interface SummarizedFailure extends Error {
	readonly summary: string;
}

function isSummarized(error: Error): error is SummarizedFailure {
	return "summary" in error && typeof error.summary === "string";
}

/** A provider-executed tool cannot pass through the local target check. */
export function locallyExecutedTools(tools: ToolSet) {
	return Object.entries(tools).filter(([, tool]) => typeof tool.execute === "function");
}

/** The longest failure the trace records, the message included. */
export const FAILURE_LIMIT = 500;

const closedReadMetadata = object({
	annotations: object({ readOnlyHint: v.literal(true), openWorldHint: v.literal(false) }),
});

/** A tool that records each call as a span: its timing and sizes, never its input or output. */
export function traced(
	tool: ToolSet[string],
	server: string,
	name: string,
	run: RunRecorder,
	options: TraceOptions = {},
): ToolSet[string] {
	const { execute } = tool;
	if (!execute) throw new Error("Only locally executed tools can be traced");
	return {
		...tool,
		execute: async (input, callOptions) => {
			const span =
				options.mcp === true
					? run.toolStarted(server, name, byteSize(input), undefined, true)
					: run.toolStarted(server, name, byteSize(input));
			// The target guard reads the arguments the model offered, before any binding:
			// its enforce or log decision is about that input, and it stands even when the
			// binding below rejects the call, whether or not the workspace has rules.
			const missing =
				options.closedRead || options.sandboxed
					? undefined
					: await missingTarget(run, input, options.contentFields);
			const target = decisionFor(missing);
			if (missing && run.targets.mode === "enforce") {
				run.toolEnded(span, { error: "The target has no trusted source", target });
				throw refusalFor(missing);
			}
			let bound = input;
			if (options.bindInput !== undefined) {
				try {
					bound = options.bindInput(input);
				} catch (error) {
					const failure = describeToolFailure(error, options);
					run.toolEnded(
						span,
						{ error: failure, ...(target && { target }) },
						undefined,
						!options.confirmationOnly,
					);
					throw error;
				}
			}
			// Rules come after the target rule's enforce mode, which stops the call first; in log
			// mode a would_refuse target does not skip them, and both decisions are recorded.
			if (options.mcp === true && options.toolRules !== undefined) {
				const { rules, agentId, serverAssetId, consume } = options.toolRules;
				if (rules.length > 0) {
					const call = { agentId, serverAssetId, toolName: name };
					const decision = evaluateToolRules(rules, call, bound);
					if (decision?.outcome === "refused") {
						run.toolEnded(
							span,
							{
								error: "A workspace rule refused the call",
								...(target && { target }),
								rule: { id: decision.rule.id, effect: decision.effect },
							},
							undefined,
							!options.confirmationOnly,
						);
						// The model reads the rule's message and nothing else: not which condition
						// failed, nor the rule's scope.
						throw new Error(decision.rule.message);
					}
					// Last, so that a call another check refuses uses up nothing.
					const limits = limitRulesFor(rules, call, bound);
					if (limits.length > 0) {
						let verdict: ToolLimitVerdict;
						try {
							if (!consume) throw new Error("No counter for daily limits");
							verdict = await withinTime(
								consume({
									runId: run.runId,
									spanId: span,
									agentId,
									limits: limits.map((rule) => ({ ruleId: rule.id, limit: rule.limit ?? 0 })),
								}),
								LIMIT_CHECK_TIMEOUT_MS,
							);
						} catch (error) {
							console.error("A daily limit could not be checked", failureForLogs(error));
							run.toolEnded(
								span,
								{ error: LIMIT_UNCHECKED, ...(target && { target }) },
								undefined,
								!options.confirmationOnly,
							);
							throw new Error(`${LIMIT_UNCHECKED}, so the call did not run.`);
						}
						if (!verdict.admitted) {
							const used = limits.find((rule) => rule.id === verdict.ruleId) ?? limits[0];
							run.toolEnded(
								span,
								{
									error: "A workspace rule refused the call",
									...(target && { target }),
									rule: { id: verdict.ruleId, effect: "limit" },
								},
								undefined,
								!options.confirmationOnly,
							);
							throw new Error(used?.message);
						}
					}
				}
			}
			try {
				const output: unknown = await execute(bound, callOptions);
				const outputBytes = byteSize(output);
				run.toolEnded(
					span,
					{
						outputBytes,
						...(target && { target }),
						error: isToolError(output) ? "The tool answered with an error" : null,
					},
					undefined,
					!options.confirmationOnly,
				);
				return options.limitMcpResult ? limitedMcpResult(output, outputBytes) : output;
			} catch (error) {
				const failure = describeToolFailure(error, options);
				run.toolEnded(
					span,
					{ error: failure, ...(target && { target }) },
					undefined,
					!options.confirmationOnly,
				);
				if (error instanceof OAuthSignInNeeded || error instanceof UnauthorizedError)
					await options
						.onSignInFailure?.()
						.catch((failure) =>
							console.error("Could not invalidate MCP health", failureForLogs(failure)),
						);
				throw error;
			}
		},
	} as ToolSet[string];
}

/** Asks the registry to count one call under its daily limits. */
export type ToolLimitCounter = (request: ToolLimitRequest) => Promise<ToolLimitVerdict>;

/** A registry that has not answered by now counts as unreachable: the call does not run. */
const LIMIT_CHECK_TIMEOUT_MS = 5_000;
const LIMIT_UNCHECKED = "The daily limit could not be checked";

async function withinTime<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error("Timed out")), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

function toolNameOf(server: string, tool: string): string {
	const safe = (text: string) => text.replace(TOOL_NAME.unsafe, "_");
	return `${safe(server)}__${safe(tool)}`.slice(0, TOOL_NAME.length);
}

function byteSize(value: unknown): number {
	return new TextEncoder().encode(JSON.stringify(value) ?? "").length;
}

const MCP_RESULT_LIMIT = 16 * 1024;
// The CLI MCP server adds its fixed serverInfo and resultType metadata to a returned tool result.
const MCP_RESULT_ENVELOPE_RESERVE = 128;

/** Keep the first text block's prefix without carrying binary or structured data into the reply. */
function limitedMcpResult(output: unknown, outputBytes: number): unknown {
	if (outputBytes <= MCP_RESULT_LIMIT) return output;
	const notice = `MCP tool result was ${outputBytes} bytes, exceeding the 16 KiB limit. Ask for less data.`;
	const content =
		typeof output === "object" &&
		output !== null &&
		"content" in output &&
		Array.isArray(output.content)
			? output.content
			: [];
	const firstText = content.find(
		(block: unknown): block is { text: string } =>
			typeof block === "object" &&
			block !== null &&
			"type" in block &&
			block.type === "text" &&
			"text" in block &&
			typeof block.text === "string" &&
			block.text.length > 0,
	);
	const isError = { isError: isToolError(output) };
	const result = { content: [{ type: "text", text: notice }], ...isError };
	if (!firstText) return result;
	// The MCP SDK synthesizes JSON text for a result that had only structuredContent.
	if (
		typeof output === "object" &&
		output !== null &&
		"structuredContent" in output &&
		output.structuredContent !== undefined &&
		content.length === 1 &&
		firstText.text === JSON.stringify(output.structuredContent)
	)
		return result;

	const withPrefix = { content: [...result.content, { type: "text", text: "" }], ...isError };
	let remaining = MCP_RESULT_LIMIT - MCP_RESULT_ENVELOPE_RESERVE - byteSize(withPrefix);
	let end = 0;
	const encoder = new TextEncoder();
	for (const character of firstText.text) {
		// JSON.stringify accounts for quotes, backslashes, control characters and lone surrogates.
		const bytes = encoder.encode(JSON.stringify(character)).length - 2;
		if (bytes > remaining) break;
		remaining -= bytes;
		end += character.length;
	}
	withPrefix.content[1] = { type: "text", text: firstText.text.slice(0, end) };
	return withPrefix;
}

/** MCP reports a tool's own failure in its result, which the model reads like any answer. */
function isToolError(output: unknown): boolean {
	return typeof output === "object" && output !== null && "isError" in output && !!output.isError;
}

/** Why a server could not be reached, in the app's words: what it said is not shown. */
export function describeServerFailure(
	error: unknown,
	deadline?: AbortSignal,
	local = false,
): string {
	if (deadline?.aborted) {
		const ms = local ? LOCAL_CONNECT_TIMEOUT_MS : CONNECT_TIMEOUT_MS;
		return `It did not answer within ${ms / 1000} seconds`;
	}
	if (error instanceof OAuthSignInNeeded || error instanceof UnauthorizedError)
		return SIGN_IN_AGAIN;
	if (error instanceof ToolPinningError) return error.message;
	if (local) {
		return error instanceof LocalServerError
			? error.message
			: "Its command did not start, or ended before it answered. Check the command and its arguments";
	}
	const status = MCPClientError.isInstance(error) ? error.statusCode : undefined;
	if (status === 401 || status === 403) {
		return `It refused the agent's credentials (HTTP ${status}). Check the values its headers take from the environment set`;
	}
	if (status !== undefined && status >= 300 && status < 400) {
		return `It sends the agent to another address, which agents do not follow (HTTP ${status})`;
	}
	if (status === 404) return "Nothing answers at its URL (HTTP 404)";
	if (status === 405) return "It does not take this transport (HTTP 405). Try the other one";
	if (status !== undefined) return `It answered with an error (HTTP ${status})`;
	return "It could not be reached";
}

function describeToolFailure(error: unknown, { showErrors = false }: TraceOptions): string {
	if (error instanceof Error && error.name === "AbortError") return "The turn was stopped";
	if (showErrors && error instanceof Error && isSummarized(error)) {
		return clip(`The call failed: ${error.summary}`, FAILURE_LIMIT);
	}
	if (showErrors && error instanceof Error && error.message.trim() !== "") {
		return clip(`The call failed: ${error.message.trim()}`, FAILURE_LIMIT);
	}
	const status = MCPClientError.isInstance(error) ? error.statusCode : undefined;
	return status === undefined
		? "The call failed"
		: `The call failed: the server answered with an error (HTTP ${status})`;
}

/** `text` at most `length` characters long, the last one an ellipsis when it had to be cut. */
function clip(text: string, length: number): string {
	return text.length <= length ? text : `${text.slice(0, length - 1)}…`;
}

/** The Track answers, Mail arguments and tool metadata this file reads, for the test that reads them as zod did. */
export const toolSchemasForTest = {
	trackWorkspaces,
	trackYou,
	closedReadMetadata,
	mailDraftBinding,
};
