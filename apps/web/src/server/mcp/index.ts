import { env, waitUntil } from "cloudflare:workers";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createDpopReplayStore, DPOP_SIGNING_ALGORITHMS } from "better-auth/oauth2";
import type { JWTPayload } from "jose";
import { isAdmin } from "#/lib/roles";
import { db, externalMcpResource, getAuth, mcpResource } from "../auth";
import { MCP_CODE_SCOPE, MCP_RUN_SCOPE, MCP_SCOPE } from "../auth/config";
import {
	hasConsent,
	hasGrant,
	operatorApprovalBinding,
	operatorConsentRequirements,
} from "../auth/grants";
import { demoEnabled } from "../demo/mode";
import { conversationFor, registryFor } from "../registry";
import { findMembership, findMembershipById, listWorkspaces, workspaceIdsOf } from "../workspaces";
import { codeAccessFor } from "./code-access";
import { figuresFor } from "./figures";
import { protectResource } from "./protect";
import type { AgentsAccess } from "./tools";
import { createAgentsServer } from "./tools";

const MCP_PATH = "/mcp";

/** Metadata for the operator MCP endpoint, scoped so clients do not copy the external scope here. */
export function mcpProtectedMetadata(request: Request): Response | null {
	if (!mcpResource || !externalMcpResource) return null;
	const url = new URL(request.url);
	if (
		url.pathname !== "/.well-known/oauth-protected-resource/mcp" &&
		url.pathname !== "/.well-known/oauth-protected-resource"
	)
		return null;
	const issuer = new URL(mcpResource).origin;
	return Response.json({
		resource: mcpResource,
		authorization_servers: [`${issuer}/api/auth`],
		bearer_methods_supported: ["header"],
		dpop_signing_alg_values_supported: [...DPOP_SIGNING_ALGORITHMS],
		dpop_bound_access_tokens_required: false,
		scopes_supported: [MCP_SCOPE, MCP_RUN_SCOPE, ...(demoEnabled() ? [] : [MCP_CODE_SCOPE])],
	});
}

export function isMcpRequest(url: URL): boolean {
	return url.pathname === MCP_PATH;
}

/**
 * Gateway for AI agents that read Agents, not to be confused with the library's "MCP servers",
 * which Agents' own agents connect to (`mcp-oauth.ts`). Like the chat gateway, it is the only way
 * to a workspace: every tool call resolves the workspace to the caller's membership in D1 first.
 *
 * Agents authenticate with an OAuth access token issued by Agents' own authorization server
 * (Better Auth's MCP plugin), bound to this endpoint and scoped to `agents`, and act as the
 * person who approved them. Session cookies are never accepted here, so a web page cannot make a
 * signed-in browser call it. Without `BETTER_AUTH_URL` there is no canonical URL to bind tokens
 * to, so the endpoint does not exist.
 */
export function handleMcpRequest(request: Request): Promise<Response> | Response {
	if (!protectedHandler) return Response.json({ error: "Not found" }, { status: 404 });
	return protectedHandler(request);
}

const protectedHandler = mcpResource ? protect(mcpResource) : null;

function protect(resource: string) {
	const mcpHandler = createMcpHandler(({ authInfo }) => {
		const userId = authInfo?.extra?.userId;
		// protectResource only lets verified tokens through, and they always carry both.
		if (typeof userId !== "string" || !authInfo?.clientId) {
			throw new Error("MCP request without verified credentials");
		}
		// agents:run is what run_agent needs; a token without it gets the read tools alone.
		// agents:code adds the code tools, where the deployment offers them; never on the demo.
		// Only a token that names the exact approval it came from reads code: stillGranted has
		// checked that approval still exists and allows agents:code, external facade or not.
		const consentId = authInfo.extra?.consentId;
		const readsCode =
			env.CODE_MCP === "1" &&
			!demoEnabled() &&
			authInfo.scopes.includes(MCP_CODE_SCOPE) &&
			typeof consentId === "string";
		return createAgentsServer(
			accessFor(userId, authInfo.clientId),
			authInfo.scopes.includes(MCP_RUN_SCOPE),
			readsCode ? codeAccessFor(userId, authInfo.clientId, consentId) : null,
			(env.CODE_MCP_OWNERS ?? "").split(",").map((owner) => owner.trim()),
			// The pull request tools need a flag of their own on top of CODE_MCP.
			env.CODE_MCP_PULLS === "1",
			figuresFor(env, waitUntil),
		);
	});

	const serve = (request: Request, claims: JWTPayload) => {
		const clientId = typeof claims.azp === "string" ? claims.azp : claims.client_id;
		return mcpHandler.fetch(request, {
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

	// Built on the first request, once Better Auth's context has resolved. The handler itself is
	// kept rather than a promise of it, so no request waits on work another request started.
	let handler: ((request: Request) => Promise<Response>) | undefined;
	return async (request: Request) => {
		if (!handler) {
			const { baseURL, internalAdapter } = await getAuth().$context;
			handler = protectResource(
				{
					issuer: baseURL,
					resource,
					requiredScopes: [MCP_SCOPE],
					// offline_access lets clients refresh tokens instead of asking the user again.
					// agents:run is offered, not required: a client that does not ask for it gets a
					// token that only reads.
					challengeScopes: [MCP_SCOPE, MCP_RUN_SCOPE, "offline_access"],
					jwks: () => getAuth().api.getJwks(),
					dpopReplayStore: createDpopReplayStore(internalAdapter),
					stillGranted: (claims) => {
						const binding = operatorApprovalBinding(claims);
						// Code reading is always held to its exact approval (AGT-324); the rest
						// only while the external facade stages exact binding.
						if (binding && (externalMcpResource || binding.required.includes(MCP_CODE_SCOPE))) {
							return hasConsent(
								db,
								binding.userId,
								binding.consentId,
								binding.required,
								binding.clientId,
							);
						}
						const { sub, azp, scope } = claims;
						if (typeof sub !== "string" || typeof azp !== "string") return Promise.resolve(false);
						return hasGrant(
							db,
							sub,
							azp,
							operatorConsentRequirements(typeof scope === "string" ? scope : []),
						);
					},
				},
				serve,
			);
		}
		return handler(request);
	};
}

/**
 * What a caller reaches: every workspace the user is in, each found through D1 first. `askedVia`
 * is the OAuth client the token was issued to, recorded with each outside task it starts.
 */
export function accessFor(userId: string, askedVia: string): AgentsAccess {
	const membershipsIn = async (workspace: string | undefined) =>
		(await workspaceIdsOf(db, userId)).filter(
			(membership) => workspace === undefined || membership.slug === workspace,
		);
	return {
		async workspaces() {
			return listWorkspaces(db, userId);
		},
		async wikiRepos(workspace) {
			const memberships = await membershipsIn(workspace);
			const listed = await Promise.all(
				memberships.map(async (membership) =>
					(await registryFor({ workspaceId: membership.id, ...membership }).listWikis()).flatMap(
						(entry) =>
							entry.live
								? [
										{
											workspace: membership.slug,
											repoName: `${entry.owner}/${entry.name}`,
											private: entry.private,
											pages: entry.live.pagesTotal,
											commit: entry.live.commit,
											writtenAt: entry.live.finishedAt,
										},
									]
								: [],
					),
				),
			);
			return listed.flat();
		},
		async wikis(repoName, workspace) {
			const memberships = await membershipsIn(workspace);
			const matches = await Promise.all(
				memberships.map(async (membership) => {
					const registry = registryFor({ workspaceId: membership.id, ...membership });
					const repositoryId = await registry.wikiRepositoryNamed(repoName);
					if (!repositoryId) return null;
					const wiki = await registry.readWiki(repositoryId);
					return {
						workspace: membership.slug,
						repoName: wiki?.repoName ?? repoName,
						pages: wiki?.pages ?? null,
					};
				}),
			);
			return matches.filter((match) => match !== null);
		},
		async runOf({ workspace, workspaceId, runId }) {
			const membership = workspaceId
				? await findMembershipById(db, workspaceId, userId)
				: await findMembership(db, workspace, userId).then((row) =>
						row ? { ...row, slug: workspace } : null,
					);
			if (!membership || membership.slug !== workspace) {
				return { status: "refused", message: "There is no such workspace" };
			}
			const ref = { workspaceId: membership.workspaceId, jurisdiction: membership.jurisdiction };
			const run = await registryFor(ref).getRun(runId);
			// The Runs pages' rule: a member reads their own runs; an owner or admin reads every one.
			// Anything else is refused as if it did not exist, so its existence does not leak.
			const notFound = {
				status: "refused",
				message: "There is no such run in that workspace",
			} as const;
			if (!run) return notFound;
			if (run.startedBy !== userId && !isAdmin(membership.role)) return notFound;
			let answer: string | null = null;
			if (run.conversationId !== null) {
				try {
					const conversation = await conversationFor(ref, run.conversationId);
					answer = await conversation.runAnswer(run.id);
				} catch {
					// A deleted conversation's run has no answer left to give.
					answer = null;
				}
			}
			return {
				status: "ok",
				run: {
					runId: run.id,
					state: run.status,
					error: run.error,
					agent: run.agentName,
					steps: run.steps,
					inputTokens: run.inputTokens,
					outputTokens: run.outputTokens,
					cost: run.cost,
					startedAt: run.startedAt,
					endedAt: run.endedAt,
					answer,
					conversationId: run.conversationId,
					link: `/${membership.slug}/runs/${run.id}`,
				},
			};
		},
		async startTask({ workspace, agent, task, requestId }) {
			// The public demo has no outside tasks: a visitor's sandbox takes nothing from outside.
			if (demoEnabled())
				return { status: "refused", message: "This workspace takes no tasks from outside" };
			// A workspace the person is not in matches nothing, as with the wiki tools.
			const membership = (await workspaceIdsOf(db, userId)).find(
				(candidate) => candidate.slug === workspace,
			);
			if (!membership) return { status: "refused", message: "There is no such workspace" };
			const ref = { workspaceId: membership.id, ...membership };
			const admitted = await registryFor(ref).admitOutsideTask({
				agent,
				requestId,
				askedBy: userId,
				askedVia,
				task,
			});
			switch (admitted.status) {
				case "duplicate":
					return { status: "duplicate", runId: admitted.runId };
				case "starting":
					return { status: "starting", retryAfter: admitted.retryAfter };
				case "limited":
					return {
						status: "limited",
						retryAfter: admitted.retryAfter,
						message: admitted.message,
					};
				case "refused":
					return { status: "refused", message: admitted.message };
				case "start":
					break;
			}
			try {
				const conversation = await conversationFor(ref, admitted.conversationId);
				const outcome = await conversation.outsideTurn(task);
				if (outcome.runId === null) {
					return { status: "refused", message: outcome.error ?? "The run could not be started" };
				}
				return {
					status: "started",
					runId: outcome.runId,
					conversationId: admitted.conversationId,
				};
			} catch (error) {
				// The task stays taken for a minute, then a retry with its requestId starts it again.
				console.error("mcp: an outside task could not be started", error);
				return { status: "refused", message: "The run could not be started" };
			}
		},
	};
}
