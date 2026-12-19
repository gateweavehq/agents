import { type Column, inArray, lt } from "drizzle-orm";
import { pruneAudit } from "../audit";
import type { Database } from "./index";
import { schema } from "./index";

/** D1 runs one query at a time, so one long delete would hold up everyone signing in. */
const BATCH = 1000;

async function pruneOlder(
	db: Database,
	table:
		| typeof schema.session
		| typeof schema.verification
		| typeof schema.oauthRefreshToken
		| typeof schema.oauthAccessToken
		| typeof schema.oauthClientAssertion
		| typeof schema.invitation,
	column: Column,
	before: Date,
) {
	for (;;) {
		const expired = db.select({ id: table.id }).from(table).where(lt(column, before)).limit(BATCH);
		const { meta } = await db.delete(table).where(inArray(table.id, expired)).run();
		if (meta.changes < BATCH) return;
	}
}

/**
 * Deletes what is past its time. Better Auth removes a session or a verification only when something
 * looks it up, so those nobody comes back for would otherwise stay forever: a session holds the
 * address and browser it came from, a verification an abandoned sign-up's code, and an invitation an
 * address that may never have had anything to do with this deployment. OAuth tokens name the person
 * an agent acts as. Reads of code over MCP are kept thirty days, like external MCP calls. The audit log goes after a year, as it names people. The privacy policy states
 * these, so a change here is a change to it.
 */
export async function pruneExpired(db: Database): Promise<void> {
	const now = new Date();
	await pruneOlder(db, schema.session, schema.session.expiresAt, now);
	await pruneOlder(db, schema.verification, schema.verification.expiresAt, now);
	// Refresh tokens first, because deleting one takes the access tokens made from it along.
	await pruneOlder(db, schema.oauthRefreshToken, schema.oauthRefreshToken.expiresAt, now);
	await pruneOlder(db, schema.oauthAccessToken, schema.oauthAccessToken.expiresAt, now);
	await pruneOlder(db, schema.oauthClientAssertion, schema.oauthClientAssertion.expiresAt, now);
	await pruneOlder(db, schema.invitation, schema.invitation.expiresAt, now);
	await pruneExternalMcpAudit(db, now);
	await pruneCodeMcpAudit(db, now);
	await pruneAudit(db, now.getTime());
}

const DAY = 24 * 60 * 60 * 1000;
const EXTERNAL_AUDIT_DAYS = 30;

/** External MCP audit is abuse evidence, not content. Thirty days is enough to investigate a grant. */
async function pruneExternalMcpAudit(db: Database, now: Date) {
	const before = now.getTime() - EXTERNAL_AUDIT_DAYS * DAY;
	for (;;) {
		const expired = db
			.select({ id: schema.externalMcpAudit.id })
			.from(schema.externalMcpAudit)
			.where(lt(schema.externalMcpAudit.createdAt, before))
			.limit(BATCH);
		const { meta } = await db
			.delete(schema.externalMcpAudit)
			.where(inArray(schema.externalMcpAudit.id, expired))
			.run();
		if (meta.changes < BATCH) return;
	}
}

/** Reads of code over MCP are evidence of who read what, not content. Thirty days, like the above. */
async function pruneCodeMcpAudit(db: Database, now: Date) {
	const before = now.getTime() - EXTERNAL_AUDIT_DAYS * DAY;
	for (;;) {
		const expired = db
			.select({ id: schema.codeMcpAudit.id })
			.from(schema.codeMcpAudit)
			.where(lt(schema.codeMcpAudit.createdAt, before))
			.limit(BATCH);
		const { meta } = await db
			.delete(schema.codeMcpAudit)
			.where(inArray(schema.codeMcpAudit.id, expired))
			.run();
		if (meta.changes < BATCH) return;
	}
}
