import type { BetterAuthPlugin } from "better-auth";
import {
	APIError,
	createAuthEndpoint,
	createAuthMiddleware,
	getSessionFromCtx,
	sessionMiddleware,
} from "better-auth/api";
import { constantTimeEqual, makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "../db";
import { schema } from "../db";
import { EXTERNAL_MCP_SCOPE } from "./scopes";

/**
 * The signed authorization query's workspace binding. It is an Agents extension to the OAuth
 * query, signed with the rest of it so the approval cannot be pointed at another workspace.
 */
export const EXTERNAL_WORKSPACE_PARAM = "agents_workspace";

const SIGNED_NAMES_PARAM = "ba_param";
const SIGNATURE_PARAM = "sig";
const EXPIRES_PARAM = "exp";

function canonicalize(params: URLSearchParams): URLSearchParams {
	const canonical = new URLSearchParams();
	const entries = [...params.entries()].sort(([keyA, valueA], [keyB, valueB]) => {
		if (keyA < keyB) return -1;
		if (keyA > keyB) return 1;
		if (valueA < valueB) return -1;
		if (valueA > valueB) return 1;
		return 0;
	});
	for (const [key, value] of entries) canonical.append(key, value);
	return canonical;
}

function toBase64Url(value: string): string {
	let end = value.length;
	while (end > 0 && value.charCodeAt(end - 1) === 61) end -= 1;
	return value.slice(0, end).replaceAll("+", "-").replaceAll("/", "_");
}

/** Better Auth signs every parameter left in the query, including its own `ba_param` list. */
async function signatureOf(params: URLSearchParams, secret: string): Promise<string> {
	return makeSignature(canonicalize(params).toString(), secret);
}

/** Whether this is the signed authorization query Better Auth issued, unexpired. */
export async function validSignedQuery(oauthQuery: string, secret: string): Promise<boolean> {
	const params = new URLSearchParams(oauthQuery);
	const signatures = params.getAll(SIGNATURE_PARAM);
	const signature = params.get(SIGNATURE_PARAM);
	const expiresAt = Number(params.get(EXPIRES_PARAM));
	params.delete(SIGNATURE_PARAM);
	const expected = await signatureOf(params, secret);
	return (
		signatures.length === 1 &&
		typeof signature === "string" &&
		constantTimeEqual(toBase64Url(signature.replaceAll(" ", "+")), toBase64Url(expected)) &&
		new Date(expiresAt * 1000) >= new Date()
	);
}

function setSignedParameterNames(params: URLSearchParams) {
	params.delete(SIGNED_NAMES_PARAM);
	const names = [...new Set([...params.keys(), SIGNED_NAMES_PARAM])].sort();
	for (const name of names) params.append(SIGNED_NAMES_PARAM, name);
}

/**
 * Adds the chosen workspace to an authorization query and signs the result again. The original
 * signature is verified first; otherwise this endpoint would be a signing oracle for arbitrary
 * OAuth requests.
 */
export async function bindWorkspaceToSignedQuery(
	oauthQuery: string,
	workspaceId: string,
	secret: string,
): Promise<string> {
	if (!(await validSignedQuery(oauthQuery, secret))) {
		throw new APIError("BAD_REQUEST", { message: "The authorization request is no longer valid" });
	}
	const params = new URLSearchParams(oauthQuery);
	params.delete(SIGNATURE_PARAM);
	params.delete(SIGNED_NAMES_PARAM);
	params.set(EXTERNAL_WORKSPACE_PARAM, workspaceId);
	setSignedParameterNames(params);
	params.set(SIGNATURE_PARAM, await signatureOf(params, secret));
	return params.toString();
}

function scopesOf(params: URLSearchParams): string[] {
	return (params.get("scope") ?? "").split(/\s+/).filter(Boolean);
}

export async function signedExternalWorkspace(
	oauthQuery: unknown,
	secret: string,
): Promise<{ params: URLSearchParams; workspaceId: string } | null> {
	if (typeof oauthQuery !== "string" || !oauthQuery) return null;
	const params = new URLSearchParams(oauthQuery);
	if (!scopesOf(params).includes(EXTERNAL_MCP_SCOPE)) return null;
	if (!(await validSignedQuery(oauthQuery, secret))) {
		throw new APIError("BAD_REQUEST", { message: "The authorization request is no longer valid" });
	}
	const workspaces = params.getAll(EXTERNAL_WORKSPACE_PARAM);
	if (workspaces.length !== 1 || !workspaces[0]) {
		throw new APIError("BAD_REQUEST", { message: "Choose a workspace for external access" });
	}
	return { params, workspaceId: workspaces[0] };
}

async function assertMember(db: Database, userId: string, workspaceId: string) {
	const membership = await db
		.select({ id: schema.member.id })
		.from(schema.member)
		.where(and(eq(schema.member.organizationId, workspaceId), eq(schema.member.userId, userId)))
		.get();
	if (!membership) {
		throw new APIError("FORBIDDEN", { message: "You do not belong to that workspace" });
	}
}

/**
 * The external consent plugin. Workspace selection is carried in the signed authorization
 * request; the mutable active workspace is only a cache synchronized from that signed value
 * immediately before Better Auth calculates the consent reference.
 */
export function externalWorkspaceConsent({ db, secret }: { db: Database; secret: string }) {
	return {
		id: "external-workspace-consent",
		endpoints: {
			chooseExternalWorkspace: createAuthEndpoint(
				"/oauth2/choose-external-workspace",
				{
					method: "POST",
					body: z.object({
						workspaceId: z.string().min(1).max(128),
						oauth_query: z.string().min(1).max(16_384),
					}),
					use: [sessionMiddleware],
				},
				async (ctx) => {
					const params = new URLSearchParams(ctx.body.oauth_query);
					if (!scopesOf(params).includes(EXTERNAL_MCP_SCOPE)) {
						throw new APIError("BAD_REQUEST", {
							message: "This request is not for external access",
						});
					}
					if (!(await validSignedQuery(ctx.body.oauth_query, secret))) {
						throw new APIError("BAD_REQUEST", {
							message: "The authorization request is no longer valid",
						});
					}
					await assertMember(db, ctx.context.session.user.id, ctx.body.workspaceId);
					return ctx.json({
						oauthQuery: await bindWorkspaceToSignedQuery(
							ctx.body.oauth_query,
							ctx.body.workspaceId,
							secret,
						),
					});
				},
			),
		},
		hooks: {
			before: [
				{
					matcher: (ctx) => ctx.path === "/oauth2/continue" || ctx.path === "/oauth2/consent",
					handler: createAuthMiddleware(async (ctx) => {
						const signed = await signedExternalWorkspace(ctx.body?.oauth_query, secret);
						if (!signed) return;
						const session = await getSessionFromCtx(ctx);
						if (!session) throw new APIError("UNAUTHORIZED", { message: "Sign in again" });
						await assertMember(db, session.user.id, signed.workspaceId);
						await db
							.update(schema.session)
							.set({ activeOrganizationId: signed.workspaceId })
							.where(eq(schema.session.id, session.session.id));
						(session.session as Record<string, unknown>).activeOrganizationId = signed.workspaceId;
					}),
				},
			],
		},
	} satisfies BetterAuthPlugin;
}
