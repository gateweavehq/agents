import { env } from "cloudflare:workers";
import { type Column, count, inArray, lt, sql } from "drizzle-orm";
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
	const pinned = codeAuditPruneTest();
	const failed: unknown[] = [];
	// One after another, and each whatever the others did: a table that cannot be pruned must not
	// keep every other one past its time.
	for (const prune of [
		() => pruneOlder(db, schema.session, schema.session.expiresAt, now),
		() => pruneOlder(db, schema.verification, schema.verification.expiresAt, now),
		// Refresh tokens first, because deleting one takes the access tokens made from it along.
		() => pruneOlder(db, schema.oauthRefreshToken, schema.oauthRefreshToken.expiresAt, now),
		() => pruneOlder(db, schema.oauthAccessToken, schema.oauthAccessToken.expiresAt, now),
		() => pruneOlder(db, schema.oauthClientAssertion, schema.oauthClientAssertion.expiresAt, now),
		() => pruneOlder(db, schema.invitation, schema.invitation.expiresAt, now),
		() => pruneUnallowedClients(db, now),
		() => pruneExternalMcpAudit(db, now),
		() => pruneCodeMcpAudit(db, pinned?.now ?? now, pinned),
		() => pruneAudit(db, now.getTime()),
	]) {
		try {
			await prune();
		} catch (error) {
			failed.push(error);
		}
	}
	if (failed.length > 0) {
		throw new AggregateError(failed, `prune: ${failed.length} of the prunes failed`);
	}
}

const DAY = 24 * 60 * 60 * 1000;
const EXTERNAL_AUDIT_DAYS = 30;

/**
 * Anyone may register an MCP client, and a client nobody ever allowed is of no use to anyone. Two
 * days is longer than any sign-in that follows a registration; after that such a client goes
 * (SEC-141). Kept: a client a person allowed, one with a token, one registered by a signed-in
 * person, and one that skips consent (set up by the deployment).
 */
export const UNALLOWED_CLIENT_DAYS = 2;

export async function pruneUnallowedClients(db: Database, now: Date) {
	const before = now.getTime() - UNALLOWED_CLIENT_DAYS * DAY;
	for (;;) {
		const unallowed = db
			.select({ id: schema.oauthClient.id })
			.from(schema.oauthClient)
			.where(sql`${schema.oauthClient.createdAt} < ${before}
				AND ${schema.oauthClient.userId} IS NULL
				AND COALESCE(${schema.oauthClient.skipConsent}, 0) = 0
				AND NOT EXISTS (SELECT 1 FROM ${schema.oauthConsent} c WHERE c.client_id = ${schema.oauthClient.clientId})
				AND NOT EXISTS (SELECT 1 FROM ${schema.oauthAccessToken} a WHERE a.client_id = ${schema.oauthClient.clientId})
				AND NOT EXISTS (SELECT 1 FROM ${schema.oauthRefreshToken} r WHERE r.client_id = ${schema.oauthClient.clientId})`)
			.limit(BATCH);
		const { meta } = await db
			.delete(schema.oauthClient)
			.where(inArray(schema.oauthClient.id, unallowed))
			.run();
		if (meta.changes < BATCH) return;
	}
}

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

/** At most this many batches of code MCP audit rows go in one run; the rest wait for the next. */
const CODE_AUDIT_BATCHES_PER_RUN = 50;

/**
 * Reads of code over MCP are evidence of who read what, not content. Thirty days, like the above.
 * A run deletes at most `maxBatches` batches, so a backlog cannot hold D1 for long; what is left
 * is logged and goes in the next runs.
 */
export async function pruneCodeMcpAudit(
	db: Database,
	now: Date,
	{ batch = BATCH, maxBatches = CODE_AUDIT_BATCHES_PER_RUN } = {},
) {
	const before = now.getTime() - EXTERNAL_AUDIT_DAYS * DAY;
	for (let run = 0; run < maxBatches; run++) {
		const expired = db
			.select({ id: schema.codeMcpAudit.id })
			.from(schema.codeMcpAudit)
			.where(lt(schema.codeMcpAudit.createdAt, before))
			.limit(batch);
		const { meta } = await db
			.delete(schema.codeMcpAudit)
			.where(inArray(schema.codeMcpAudit.id, expired))
			.run();
		if (meta.changes < batch) return;
	}
	const left = await db
		.select({ count: count() })
		.from(schema.codeMcpAudit)
		.where(lt(schema.codeMcpAudit.createdAt, before))
		.get();
	if (left && left.count > 0) {
		console.warn(
			`prune: ${left.count} code MCP audit rows past thirty days are left for the next run`,
		);
	}
}

/**
 * The clock and batch sizes the code MCP audit prune tests pin, or undefined. Tests-only: honored
 * only where the harness marks the deployment, as with the external MCP quota clock.
 */
function codeAuditPruneTest(): { now: Date; batch: number; maxBatches: number } | undefined {
	const settings = env as unknown as Record<string, string | undefined>;
	const setting = settings.CODE_MCP_AUDIT_PRUNE_TEST;
	if (!setting || !settings.AGENTS_TEST_HARNESS) return undefined;
	const { now, batch, maxBatches } = JSON.parse(setting) as Record<string, number>;
	if (![now, batch, maxBatches].every((each) => Number.isSafeInteger(each) && (each ?? 0) > 0))
		return undefined;
	return { now: new Date(now ?? 0), batch: batch ?? BATCH, maxBatches: maxBatches ?? 1 };
}
