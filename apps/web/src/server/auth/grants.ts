import { and, eq, max } from "drizzle-orm";
import type { Database } from "../db";
import { schema } from "../db";
import { EXTERNAL_MCP_SCOPE, MCP_RUN_SCOPE, MCP_SCOPE } from "./scopes";

/** Helpers for the exact OAuth approval an MCP access token was issued under. */

/**
 * A list stored as JSON text. Better Auth writes the array as a string and the JSON column
 * encodes that again, so what comes back may be the array or its text.
 */
export function stringsOf(value: unknown): string[] {
	let list = value;
	if (typeof list === "string") {
		try {
			list = JSON.parse(list);
		} catch {
			return [];
		}
	}
	return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
}

export interface Grant {
	clientId: string;
	/** What the app called itself when it registered. Any app can call itself anything. */
	name: string | null;
	/** Every address the app registered to send the person back to. */
	redirectUris: string[];
	scopes: string[];
	/** Whether any approval lets the client read what the person can across their workspaces. */
	operatorAccess: boolean;
	/** Whether any approval lets the client hand tasks to agents across their workspaces. */
	taskAccess: boolean;
	/**
	 * The workspace each external read-only approval is pinned to. Null means the workspace cannot
	 * be resolved through the person's current membership, so its name is never shown.
	 */
	externalWorkspaces: ({ name: string; slug: string } | null)[];
	/** When the person allowed it, or allowed it again. */
	allowedAt: number;
	/** The last time it traded a refresh token for a new one, or null when it never has. */
	lastUsedAt: number | null;
}

/** The person's grants, the most recently used first. Never anything that could be a token. */
export async function listGrants(db: Database, userId: string): Promise<Grant[]> {
	const consents = await db
		.select({
			clientId: schema.oauthConsent.clientId,
			scopes: schema.oauthConsent.scopes,
			referenceId: schema.oauthConsent.referenceId,
			createdAt: schema.oauthConsent.createdAt,
			updatedAt: schema.oauthConsent.updatedAt,
			name: schema.oauthClient.name,
			redirectUris: schema.oauthClient.redirectUris,
		})
		.from(schema.oauthConsent)
		.innerJoin(schema.oauthClient, eq(schema.oauthClient.clientId, schema.oauthConsent.clientId))
		.where(eq(schema.oauthConsent.userId, userId));
	const used = await db
		.select({
			clientId: schema.oauthRefreshToken.clientId,
			at: max(schema.oauthRefreshToken.rotatedAt),
		})
		.from(schema.oauthRefreshToken)
		.where(eq(schema.oauthRefreshToken.userId, userId))
		.groupBy(schema.oauthRefreshToken.clientId);
	const lastUsed = new Map(used.map(({ clientId, at }) => [clientId, at]));
	const pinnedRows = await db
		.select({
			id: schema.organization.id,
			name: schema.organization.name,
			slug: schema.organization.slug,
		})
		.from(schema.oauthConsent)
		.innerJoin(schema.organization, eq(schema.organization.id, schema.oauthConsent.referenceId))
		.innerJoin(
			schema.member,
			and(
				eq(schema.member.organizationId, schema.organization.id),
				eq(schema.member.userId, userId),
			),
		)
		.where(eq(schema.oauthConsent.userId, userId));
	const pinned = new Map(pinnedRows.map((row) => [row.id, { name: row.name, slug: row.slug }]));

	const grants = new Map<string, Grant>();
	for (const consent of consents) {
		const allowedAt = Math.max(consent.createdAt.getTime(), consent.updatedAt.getTime());
		const rotated = lastUsed.get(consent.clientId);
		const lastUsedAt = rotated ? new Date(rotated).getTime() : null;
		const scopes = stringsOf(consent.scopes);
		const externalWorkspace = scopes.includes(EXTERNAL_MCP_SCOPE)
			? ((consent.referenceId ? pinned.get(consent.referenceId) : null) ?? null)
			: undefined;
		const grant: Grant = {
			clientId: consent.clientId,
			name: consent.name?.trim() || null,
			redirectUris: stringsOf(consent.redirectUris),
			scopes,
			operatorAccess: scopes.includes(MCP_SCOPE),
			taskAccess: scopes.includes(MCP_RUN_SCOPE),
			externalWorkspaces: externalWorkspace === undefined ? [] : [externalWorkspace],
			allowedAt,
			lastUsedAt,
		};
		const seen = grants.get(consent.clientId);
		if (!seen || seen.allowedAt < allowedAt) {
			grants.set(consent.clientId, {
				...grant,
				operatorAccess: (seen?.operatorAccess ?? false) || grant.operatorAccess,
				taskAccess: (seen?.taskAccess ?? false) || grant.taskAccess,
				externalWorkspaces: [...(seen?.externalWorkspaces ?? []), ...grant.externalWorkspaces],
			});
		} else {
			seen.operatorAccess ||= grant.operatorAccess;
			seen.taskAccess ||= grant.taskAccess;
			seen.externalWorkspaces.push(...grant.externalWorkspaces);
			seen.scopes = [...new Set([...seen.scopes, ...grant.scopes])];
		}
	}
	return [...grants.values()].sort(
		(a, b) => (b.lastUsedAt ?? b.allowedAt) - (a.lastUsedAt ?? a.allowedAt),
	);
}

/**
 * The person's newest current consent for a client that allows `scope`, or null when there is
 * none. This is only the staged issuer's selection of a matching approval; it does not prove which
 * approval authorized a particular code or refresh-token exchange.
 */
export async function findConsentId(
	db: Database,
	userId: string,
	clientId: string,
	scope: string,
	referenceId?: string,
): Promise<string | null> {
	const rows = await db
		.select({
			id: schema.oauthConsent.id,
			scopes: schema.oauthConsent.scopes,
			referenceId: schema.oauthConsent.referenceId,
			updatedAt: schema.oauthConsent.updatedAt,
		})
		.from(schema.oauthConsent)
		.where(and(eq(schema.oauthConsent.userId, userId), eq(schema.oauthConsent.clientId, clientId)));
	const allowing = rows.filter(
		(row) =>
			stringsOf(row.scopes).includes(scope) &&
			(referenceId === undefined || row.referenceId === referenceId),
	);
	allowing.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
	return allowing[0]?.id ?? null;
}

/**
 * Whether the person still allows this client to use `scope`. Used only for operator tokens issued
 * before exact consent ids were staged, whose signed claims alone cannot name an approval.
 */
export async function hasGrant(
	db: Database,
	userId: string,
	clientId: string,
	scope: string | readonly string[],
): Promise<boolean> {
	const required = typeof scope === "string" ? [scope] : scope;
	const rows = await db
		.select({ scopes: schema.oauthConsent.scopes })
		.from(schema.oauthConsent)
		.where(and(eq(schema.oauthConsent.userId, userId), eq(schema.oauthConsent.clientId, clientId)));
	return rows.some((row) => {
		const allowed = stringsOf(row.scopes);
		return required.every((each) => allowed.includes(each));
	});
}

/** The consent scopes an operator token needs, derived from what the signed token itself carries. */
export function operatorConsentRequirements(scope: string | readonly string[]): string[] {
	const tokenScopes = typeof scope === "string" ? scope.split(" ") : scope;
	return tokenScopes.includes(MCP_RUN_SCOPE) ? [MCP_SCOPE, MCP_RUN_SCOPE] : [MCP_SCOPE];
}

export interface OperatorApprovalBinding {
	userId: string;
	clientId: string;
	consentId: string;
	required: string[];
}

/** The exact approval a staged operator token names, or null when it predates staged consent ids. */
export function operatorApprovalBinding(claims: {
	sub?: unknown;
	azp?: unknown;
	consent_id?: unknown;
	scope?: unknown;
}): OperatorApprovalBinding | null {
	const { sub, azp, consent_id: consentId, scope } = claims;
	if (typeof sub !== "string" || typeof azp !== "string" || typeof consentId !== "string")
		return null;
	return {
		userId: sub,
		clientId: azp,
		consentId,
		required: operatorConsentRequirements(typeof scope === "string" ? scope : []),
	};
}

/** Whether this exact consent of the person still exists for the client and allows `scope`. */
export async function hasConsent(
	db: Database,
	userId: string,
	consentId: string,
	scope: string | readonly string[],
	clientId?: string,
): Promise<boolean> {
	const required = typeof scope === "string" ? [scope] : scope;
	const row = await db
		.select({ scopes: schema.oauthConsent.scopes })
		.from(schema.oauthConsent)
		.where(
			and(
				eq(schema.oauthConsent.id, consentId),
				eq(schema.oauthConsent.userId, userId),
				...(clientId === undefined ? [] : [eq(schema.oauthConsent.clientId, clientId)]),
			),
		)
		.get();
	if (row === undefined) return false;
	const allowed = stringsOf(row.scopes);
	return required.every((each) => allowed.includes(each));
}

/**
 * Ends the person's grant to a client at once: its refresh tokens, its access tokens and the
 * consent, in one batch, so no half of it can stay. Only this person's rows go. Returns false, and
 * deletes nothing, when they have no grant for it, the same as for a client that does not exist.
 */
export async function takeBack(db: Database, userId: string, clientId: string): Promise<boolean> {
	const [consent] = await db
		.select({ id: schema.oauthConsent.id })
		.from(schema.oauthConsent)
		.where(and(eq(schema.oauthConsent.userId, userId), eq(schema.oauthConsent.clientId, clientId)))
		.limit(1);
	if (!consent) return false;
	await db.batch([
		db
			.delete(schema.oauthAccessToken)
			.where(
				and(
					eq(schema.oauthAccessToken.userId, userId),
					eq(schema.oauthAccessToken.clientId, clientId),
				),
			),
		db
			.delete(schema.oauthRefreshToken)
			.where(
				and(
					eq(schema.oauthRefreshToken.userId, userId),
					eq(schema.oauthRefreshToken.clientId, clientId),
				),
			),
		db
			.delete(schema.oauthConsent)
			.where(
				and(eq(schema.oauthConsent.userId, userId), eq(schema.oauthConsent.clientId, clientId)),
			),
	]);
	return true;
}
