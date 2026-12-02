import { RUN_STATUSES } from "@gateweave/agents-model";
import { type CallToolResult, createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { createDpopReplayStore, DPOP_SIGNING_ALGORITHMS } from "better-auth/oauth2";
import { and, eq } from "drizzle-orm";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { db, externalMcpResource, getAuth } from "../auth";
import { EXTERNAL_MCP_SCOPE } from "../auth/config";
import { hasConsent } from "../auth/grants";
import { readText } from "../body";
import { schema } from "../db";
import { allowExternalMcpCall, allowExternalMcpRefusalAudit } from "../rate-limit";
import { findMembershipById } from "../workspaces";
import { accessFor } from "./index";
import { protectResource } from "./protect";
import type { AgentsAccess } from "./tools";

const EXTERNAL_MCP_PATH = "/mcp/external";
const EXTERNAL_REQUEST_BYTES = 1024 * 1024;
const EXTERNAL_BATCH_AUDITS = 10;
const EXTERNAL_TOOL_NAMES = new Set(["list_workspaces", "get_run"]);

export function isExternalMcpRequest(url: URL): boolean {
	return url.pathname === EXTERNAL_MCP_PATH;
}

/** Metadata for the façade, which Better Auth's single-resource MCP plugin cannot serve. */
export function externalMcpMetadata(request: Request): Response | null {
	if (!externalMcpResource) return null;
	const url = new URL(request.url);
	if (url.pathname !== "/.well-known/oauth-protected-resource/mcp/external") return null;
	const issuer = new URL(externalMcpResource).origin;
	return Response.json({
		resource: externalMcpResource,
		authorization_servers: [`${issuer}/api/auth`],
		bearer_methods_supported: ["header"],
		dpop_signing_alg_values_supported: [...DPOP_SIGNING_ALGORITHMS],
		dpop_bound_access_tokens_required: false,
		scopes_supported: [EXTERNAL_MCP_SCOPE],
	});
}

/** Read-only MCP for outside AI clients. Cookies and operator MCP tokens never apply. */
export function handleExternalMcpRequest(request: Request): Promise<Response> | Response {
	if (!externalMcpResource || !protectedExternalHandler) {
		return Response.json({ error: "Not found" }, { status: 404 });
	}
	return protectedExternalHandler(request);
}

const protectedExternalHandler = externalMcpResource ? protectExternal(externalMcpResource) : null;

function protectExternal(resource: string) {
	const mcpHandler = createMcpHandler(async ({ authInfo }) => {
		const userId = authInfo?.extra?.userId;
		const consentId = authInfo?.extra?.consentId;
		if (typeof userId !== "string" || typeof consentId !== "string" || !authInfo?.clientId) {
			throw new Error("External MCP request without verified credentials");
		}
		const pinned = await pinnedWorkspace(userId, consentId);
		if (!pinned) throw new Error("External MCP approval without a workspace");
		return createExternalAgentsServer(
			externalAccess(accessFor(userId, authInfo.clientId), pinned, userId),
			(name, input, call) =>
				observeExternalTool(userId, authInfo.clientId ?? "", consentId, pinned, name, input, call),
		);
	});

	const serve = async (request: Request, claims: JWTPayload) => {
		const clientId = typeof claims.azp === "string" ? claims.azp : claims.client_id;
		let mcpRequest = request;
		if (request.method === "POST") {
			const raw = await readText(request, EXTERNAL_REQUEST_BYTES, true);
			if (raw === null) {
				return Response.json(
					{
						jsonrpc: "2.0",
						error: { code: -32000, message: "External MCP request is too large" },
						id: null,
					},
					{ status: 413 },
				);
			}
			if (
				typeof claims.sub === "string" &&
				typeof claims.consent_id === "string" &&
				typeof clientId === "string"
			) {
				await auditUnregisteredTools(raw, claims.sub, clientId, claims.consent_id);
			}
			mcpRequest = new Request(request, { body: raw });
		}
		return mcpHandler.fetch(mcpRequest, {
			authInfo: {
				token: request.headers.get("Authorization")?.replace(/^\S+\s+/, "") ?? "",
				clientId: typeof clientId === "string" ? clientId : "",
				scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
				expiresAt: claims.exp,
				resource: new URL(resource),
				extra: { userId: claims.sub, consentId: claims.consent_id },
			},
		});
	};

	let handler: ((request: Request) => Promise<Response>) | undefined;
	return async (request: Request) => {
		if (!handler) {
			const { baseURL, internalAdapter } = await getAuth().$context;
			handler = protectResource(
				{
					issuer: baseURL,
					resource,
					requiredScopes: [EXTERNAL_MCP_SCOPE],
					challengeScopes: [EXTERNAL_MCP_SCOPE, "offline_access"],
					jwks: () => getAuth().api.getJwks(),
					dpopReplayStore: createDpopReplayStore(internalAdapter),
					stillGranted: ({ sub, consent_id }) =>
						typeof sub === "string" && typeof consent_id === "string"
							? hasConsent(db, sub, consent_id, EXTERNAL_MCP_SCOPE)
							: Promise.resolve(false),
				},
				serve,
			);
		}
		return handler(request);
	};
}

type Observe = (
	name: string,
	input: unknown,
	call: () => Promise<CallToolResult>,
) => Promise<CallToolResult>;

function createExternalAgentsServer(access: AgentsAccess, observe: Observe): McpServer {
	const server = new McpServer({ name: "gateweave-agents-external", version: "1.0.0" });
	server.registerTool(
		"list_workspaces",
		{
			title: "List the approved workspace",
			description:
				"Lists the one Agents workspace this external grant may read. Use its slug in get_run.",
			outputSchema: z.looseObject({
				workspaces: z.array(
					z.looseObject({ slug: z.string(), name: z.string(), role: z.string() }),
				),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		() =>
			observe("list_workspaces", {}, async () => {
				const result = { workspaces: await access.workspaces() };
				return {
					content: [{ type: "text", text: JSON.stringify(result) }],
					structuredContent: result,
				};
			}),
	);
	server.registerTool(
		"get_run",
		{
			title: "Read run status",
			description:
				"Reads the status and operational summary of one run in the approved workspace. The agent's answer and raw error text are not exposed through this read-only external surface.",
			inputSchema: z.object({
				workspace: z.string().min(1).max(100).describe("The approved workspace's slug."),
				runId: z.string().min(1).max(64).describe("The run's id."),
			}),
			outputSchema: z.looseObject({
				status: z.enum(["ok", "refused"]),
				message: z.string().optional(),
				run: z
					.looseObject({
						runId: z.string(),
						state: z.enum(RUN_STATUSES),
						agent: z.string(),
						steps: z.number(),
						inputTokens: z.number(),
						outputTokens: z.number(),
						cost: z.number().nullable(),
						startedAt: z.number(),
						endedAt: z.number().nullable(),
						hasError: z.boolean(),
						summary: z.string(),
					})
					.optional(),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		(input) =>
			observe("get_run", input, async () => {
				const result = await access.runOf(input);
				const minimized =
					result.status === "ok" && result.run
						? {
								status: "ok" as const,
								run: {
									runId: result.run.runId,
									state: result.run.state,
									agent: result.run.agent,
									steps: result.run.steps,
									inputTokens: result.run.inputTokens,
									outputTokens: result.run.outputTokens,
									cost: result.run.cost,
									startedAt: result.run.startedAt,
									endedAt: result.run.endedAt,
									hasError: result.run.error !== null,
									summary: `Run ${result.run.runId} is ${result.run.state}; ${result.run.steps} steps, ${result.run.inputTokens} input tokens and ${result.run.outputTokens} output tokens.`,
								},
							}
						: result;
				return {
					content: [{ type: "text", text: JSON.stringify(minimized) }],
					structuredContent: minimized,
					...(result.status === "ok" ? {} : { isError: true }),
				};
			}),
	);
	return server;
}

type PinnedWorkspace = { workspaceId: string; slug: string };

/** The façade's surface: only the pinned workspace, and no raw answer text. */
function externalAccess(
	access: AgentsAccess,
	pinned: PinnedWorkspace,
	userId: string,
): AgentsAccess {
	return {
		...access,
		async workspaces() {
			const membership = await findMembershipById(db, pinned.workspaceId, userId);
			return membership
				? [{ slug: membership.slug, name: membership.workspaceName, role: membership.role }]
				: [];
		},
		async runOf(input) {
			const membership = await findMembershipById(db, pinned.workspaceId, userId);
			if (!membership || input.workspace !== membership.slug) {
				return { status: "refused", message: "There is no such workspace" };
			}
			return access.runOf({ ...input, workspaceId: pinned.workspaceId });
		},
	};
}

/** Refused tool names never reach a registered handler, so their abuse is audited here. */
async function auditUnregisteredTools(
	text: string,
	userId: string,
	clientId: string,
	consentId: string,
): Promise<void> {
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return;
	}
	const pinned = await pinnedWorkspace(userId, consentId);
	if (!pinned) return;
	const messages = Array.isArray(body) ? body : [body];
	let audited = 0;
	for (const message of messages) {
		if (audited >= EXTERNAL_BATCH_AUDITS) return;
		if (typeof message !== "object" || message === null) continue;
		const call = message as { method?: unknown; params?: unknown };
		if (call.method !== "tools/call" || typeof call.params !== "object" || call.params === null) {
			continue;
		}
		const params = call.params as { name?: unknown; arguments?: unknown };
		if (typeof params.name !== "string" || EXTERNAL_TOOL_NAMES.has(params.name)) continue;
		const input =
			typeof params.arguments === "object" && params.arguments !== null ? params.arguments : {};
		// Hidden calls are refused either way; consume quota first, then write at most the bounded refusal audit.
		await allowExternalMcpCall(clientId, userId, pinned.workspaceId);
		audited += 1;
		if (
			!(await allowExternalMcpRefusalAudit(clientId, userId, pinned.workspaceId, "hidden-tool"))
		) {
			console.info("external MCP refusal audit suppressed", { kind: "hidden-tool" });
			continue;
		}
		const now = Date.now();
		await db
			.insert(schema.externalMcpAudit)
			.values({
				id: crypto.randomUUID(),
				userId,
				clientId,
				consentId,
				workspaceSlug: workspaceOf(input)?.slice(0, 128) ?? null,
				workspaceId: pinned.workspaceId,
				tool: params.name.slice(0, 128),
				inputHash: await sha256(stableJson(input)),
				outcome: "refused",
				createdAt: now,
				finishedAt: now,
			})
			.run();
	}
}

/** The one workspace this exact external approval was given for. */
async function pinnedWorkspace(userId: string, consentId: string): Promise<PinnedWorkspace | null> {
	const consent = await db
		.select({ referenceId: schema.oauthConsent.referenceId })
		.from(schema.oauthConsent)
		.where(and(eq(schema.oauthConsent.id, consentId), eq(schema.oauthConsent.userId, userId)))
		.get();
	if (!consent?.referenceId) return null;
	const workspace = await db
		.select({ id: schema.organization.id, slug: schema.organization.slug })
		.from(schema.organization)
		.where(eq(schema.organization.id, consent.referenceId))
		.get();
	return workspace ? { workspaceId: workspace.id, slug: workspace.slug } : null;
}

async function observeExternalTool(
	userId: string,
	clientId: string,
	consentId: string,
	pinned: PinnedWorkspace,
	name: string,
	input: unknown,
	call: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
	const workspaceSlug = workspaceOf(input);
	const id = crypto.randomUUID();
	const inputHash = await sha256(stableJson(input));
	const start = Date.now();
	const audit = (outcome: "success" | "error" | "refused") =>
		db
			.insert(schema.externalMcpAudit)
			.values({
				id,
				userId,
				clientId,
				consentId,
				workspaceSlug: workspaceSlug?.slice(0, 128) ?? null,
				workspaceId: pinned.workspaceId,
				tool: name.slice(0, 128),
				inputHash,
				outcome,
				createdAt: start,
				finishedAt: Date.now(),
			})
			.run();

	// A workspace the grant is not pinned to is refused before the quota check: the refusal is
	// deterministic, so an exhausted allowance must not mask it as a rate-limit refusal.
	if (workspaceSlug && workspaceSlug !== pinned.slug) {
		// A cross-workspace probe still costs the caller their request allowance — the allowance
		// for real calls, since the probe itself is never throttled; the refusal audit is independent.
		await allowExternalMcpCall(clientId, userId, pinned.workspaceId);
		if (await allowExternalMcpRefusalAudit(clientId, userId, pinned.workspaceId, "workspace"))
			await audit("refused");
		else console.info("external MCP refusal audit suppressed", { kind: "workspace" });
		return {
			content: [
				{ type: "text", text: "Workspace not found or not approved for this external MCP grant." },
			],
			isError: true,
		};
	}
	if (!(await allowExternalMcpCall(clientId, userId, pinned.workspaceId))) {
		if (await allowExternalMcpRefusalAudit(clientId, userId, pinned.workspaceId, "rate-limit"))
			await audit("refused");
		else console.info("external MCP refusal audit suppressed", { kind: "rate-limit" });
		return {
			content: [{ type: "text", text: "Rate limit exceeded for this external MCP client." }],
			isError: true,
		};
	}
	try {
		const result = await call();
		await audit(result.isError ? "error" : "success");
		return result;
	} catch (error) {
		await audit("error");
		throw error;
	}
}

function workspaceOf(input: unknown): string | null {
	if (typeof input !== "object" || input === null) return null;
	const workspace = (input as { workspace?: unknown }).workspace;
	return typeof workspace === "string" ? workspace : null;
}

function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	if (typeof value === "object" && value !== null) {
		return `{${Object.keys(value)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`)
			.join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
