import { and, asc, count, eq, lte } from "drizzle-orm";
import type { Database } from "./db";
import { schema } from "./db";
import { findRegistry } from "./registry";

// "Deleting an account" in docs/architecture.md.

/**
 * How many workspaces one cron run asks. A Worker on the Free plan makes 50 subrequests at most, and
 * each of these takes two. One that fails goes to the back, so a run of them that keep failing does
 * not keep the rest from a turn.
 */
const RETRIES_PER_RUN = 20;

/** A workspace that did not answer is asked again the next day. After that, the cron says so. */
const OVERDUE_MS = 24 * 60 * 60 * 1000;

interface Erasure {
	userId: string;
	organizationId: string;
}

/**
 * Asks each workspace to forget the person. A row goes only once its registry has answered, so one
 * that could not be reached is asked again by the daily cron. Only ids reach the log. Answers how
 * many could not be noted in D1, neither as asked nor as done.
 */
async function forget(db: Database, erasures: Erasure[]): Promise<number> {
	let unnoted = 0;
	const results = await Promise.allSettled(
		erasures.map(async ({ userId, organizationId }) => {
			const row = and(
				eq(schema.pendingErasure.userId, userId),
				eq(schema.pendingErasure.organizationId, organizationId),
			);
			const noted = async (write: Promise<unknown>) => {
				try {
					await write;
				} catch (error) {
					unnoted++;
					throw error;
				}
			};
			try {
				await (await findRegistry(db, organizationId)).forgetPerson(userId);
			} catch (error) {
				await noted(
					db.update(schema.pendingErasure).set({ lastTriedAt: Date.now() }).where(row).run(),
				);
				throw error;
			}
			await noted(db.delete(schema.pendingErasure).where(row).run());
		}),
	);
	const failed = results.filter((result) => result.status === "rejected").length;
	if (failed > 0) {
		console.error(`erasure: ${failed} of ${erasures.length} workspaces will be asked again`);
	}
	return unnoted;
}

/** Right after an account is deleted: the workspaces it left behind. */
export async function forgetInWorkspaces(db: Database, userId: string): Promise<void> {
	const erasures = await db
		.select({
			userId: schema.pendingErasure.userId,
			organizationId: schema.pendingErasure.organizationId,
		})
		.from(schema.pendingErasure)
		.where(eq(schema.pendingErasure.userId, userId))
		.all();
	await forget(db, erasures);
}

/**
 * From the daily cron: whatever is still waiting. Throws, once all were asked, for what D1 did not
 * note and for anyone still not forgotten a day after their account went, asked in this run or not.
 */
export async function retryErasures(db: Database): Promise<void> {
	const erasures = await db
		.select({
			userId: schema.pendingErasure.userId,
			organizationId: schema.pendingErasure.organizationId,
		})
		.from(schema.pendingErasure)
		.orderBy(asc(schema.pendingErasure.lastTriedAt), asc(schema.pendingErasure.createdAt))
		.limit(RETRIES_PER_RUN)
		.all();
	const unnoted = erasures.length > 0 ? await forget(db, erasures) : 0;
	const overdue = await db
		.select({ n: count() })
		.from(schema.pendingErasure)
		.where(lte(schema.pendingErasure.createdAt, Date.now() - OVERDUE_MS))
		.get();
	const late = overdue?.n ?? 0;
	if (unnoted > 0 || late > 0) {
		throw new Error(`${late} erasures are more than a day old, and ${unnoted} were not noted`);
	}
}
