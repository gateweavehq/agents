import { and, eq } from "drizzle-orm";
import type { Database } from "../db";
import { schema } from "../db";

/** Helpers for the exact OAuth approval an MCP access token was issued under. */

/**
 * A list stored as JSON text. Better Auth writes the array as a string and the JSON column
 * encodes that again, so what comes back may be the array or its text.
 */
function strings(value: unknown): string[] {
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

/**
 * The approval a client's access rests on: the person's newest consent for it that allows `scope`,
 * or null when there is none. A fresh approval after a take-back is a different consent, so its id
 * tells apart what an earlier approval issued from what the new one did.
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
			strings(row.scopes).includes(scope) &&
			(referenceId === undefined || row.referenceId === referenceId),
	);
	allowing.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
	return allowing[0]?.id ?? null;
}

/** Whether this exact consent of the person still exists and allows `scope`. */
export async function hasConsent(
	db: Database,
	userId: string,
	consentId: string,
	scope: string,
): Promise<boolean> {
	const row = await db
		.select({ scopes: schema.oauthConsent.scopes })
		.from(schema.oauthConsent)
		.where(and(eq(schema.oauthConsent.id, consentId), eq(schema.oauthConsent.userId, userId)))
		.get();
	return row !== undefined && strings(row.scopes).includes(scope);
}
