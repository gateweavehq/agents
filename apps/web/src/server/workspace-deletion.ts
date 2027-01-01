import { env } from "cloudflare:workers";
import { objectsIn } from "@gateweave/agents-registry";
import { conversationName, destroyConversationObject } from "@gateweave/agents-runtime";
import { getAgentByName } from "agents";
import { and, asc, eq, exists, isNotNull, isNull, lte, notExists, sql } from "drizzle-orm";
import type { Database } from "./db";
import { schema } from "./db";
import { deploymentJurisdiction } from "./jurisdiction";

// "Deleting a workspace" in docs/architecture.md.

/** How many conversations are deleted at once, so a big workspace does not open hundreds of calls. */
const AT_ONCE = 10;

/**
 * How many deletions one daily run finishes. Each takes a call or two for every conversation and a
 * few more for its registries and rows, of the thousand calls to Cloudflare's services a Worker on
 * the Free plan may make (ten thousand on the Paid plan), which the moves after it share.
 */
const DELETIONS_PER_RUN = 2;
const STUCK_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * How many conversations one daily run tries, across the deletions it finishes. Each can call
 * its conversation's sandbox too. Leave room within the Free plan's thousand calls for recording
 * progress, the moves and the rest of the daily run.
 */
const CONVERSATIONS_PER_RUN = 200;

/**
 * How often a refused forget of an old copy is tried before the deletion leaves it for the daily
 * run. A copy a move is still filling refuses for the length of that move, which no retry here
 * waits out; the daily run tries the deletion again, and its seven-day forget (`move.ts`) can
 * take the copy too.
 */
const FORGET_TRIES = 3;
const FORGET_RETRY_MS = 1_000;

/** Nothing failed: a run took as many conversations as it may, or one was added meanwhile. */
class MoreToDelete extends Error {}

/** The note was wrong, and is gone. */
class StillThere extends Error {}

/**
 * Deletes what a deleted workspace held outside D1: each conversation, with its messages, traces
 * and sandbox, then the registry, with its sealed keys and secrets. The registry goes last, since
 * it is what knows the conversations. A conversation that fails, or an old copy's that refuses to
 * be forgotten, is logged and the rest go on, but its registry stays, and this throws once every
 * place has been tried: a retry skips the conversations the registry recorded, and deleting one
 * twice is harmless. A registry failure also leaves the other places to be tried before this throws.
 *
 * Its objects can be in more than one place ("Where a workspace lives" in docs/architecture.md):
 * where it is, the sealed ones it moved from, and the half-filled copy of a move that gave up. Each
 * place is emptied, then D1 forgets where they were and the workspace's deletion note, in one
 * batch. The location row goes only as it was read, so a move that recorded a new place meanwhile
 * keeps it, and with it the note, for the next try.
 */
export async function deleteWorkspaceData(
	db: Database,
	workspaceId: string,
	budget?: { conversations: number },
): Promise<void> {
	const location = await db
		.select()
		.from(schema.workspaceLocation)
		.where(eq(schema.workspaceLocation.workspaceId, workspaceId))
		.get();
	const places = new Set([location?.jurisdiction ?? ""]);
	if (location?.movedFrom != null) places.add(location.movedFrom);
	// Even with no row: a first move that gave up leaves its half-filled copy there unrecorded.
	const target = deploymentJurisdiction();
	if (target) places.add(target);
	let left = 0;
	let failed = 0;
	const failures: unknown[] = [];
	const ordered = [...places];
	for (const [index, place] of ordered.entries()) {
		// Every place gets a share before the next one may use what it did not. Otherwise a copy
		// with hundreds of failing conversations can spend the daily budget before an old copy's
		// healthy ones are even tried.
		let share = budget;
		let allowed: { conversations: number } | undefined;
		let allowance = 0;
		if (budget) {
			allowance = Math.ceil(budget.conversations / (ordered.length - index));
			allowed = { conversations: allowance };
			share = allowed;
		}
		try {
			const result = await deleteObjectsIn(
				place,
				workspaceId,
				place === location?.movedFrom && place !== location.jurisdiction,
				share,
			);
			left += result.left;
			failed += result.failed;
		} catch (error) {
			failures.push(error);
			console.error("A deleted workspace's registry cleanup failed", {
				workspaceId,
				jurisdiction: place || "default",
				error: messageOf(error),
			});
		} finally {
			if (budget && allowed) budget.conversations -= allowance - allowed.conversations;
		}
	}
	if (failures.length > 0) throw failures[0];
	if (left > 0) {
		const message = `${left} of the workspace's conversations are left for the next try`;
		throw failed > 0 ? new Error(message) : new MoreToDelete(message);
	}
	const { workspaceLocation: row, workspaceDeletion: note } = schema;
	const forgetNote = db
		.delete(note)
		.where(
			and(
				eq(note.workspaceId, workspaceId),
				notExists(
					db
						.select({ workspaceId: row.workspaceId })
						.from(row)
						.where(eq(row.workspaceId, workspaceId)),
				),
			),
		);
	if (!location) {
		await forgetNote.run();
		return;
	}
	await db.batch([
		db
			.delete(row)
			.where(
				and(
					eq(row.workspaceId, workspaceId),
					eq(row.jurisdiction, location.jurisdiction),
					location.movedFrom === null
						? isNull(row.movedFrom)
						: eq(row.movedFrom, location.movedFrom),
				),
			),
		forgetNote,
	]);
}

/**
 * Deletes a workspace the app deletes on its own, as the demo does: its row, with its members by
 * cascade and its note in the same batch, then what its objects hold. Only the batch can fail:
 * a failure after it is logged, and the note stays for the daily run.
 */
export async function deleteWorkspaceWithData(db: Database, workspaceId: string): Promise<void> {
	await db.batch([
		db
			.insert(schema.workspaceDeletion)
			.values({ workspaceId, deletedAt: Date.now() })
			.onConflictDoNothing(),
		db.delete(schema.organization).where(eq(schema.organization.id, workspaceId)),
	]);
	try {
		await finishWorkspaceDeletion(db, workspaceId);
	} catch (error) {
		console.error(`deletion: workspace ${workspaceId} isn't done yet: ${messageOf(error)}`);
	}
}

/**
 * Finishes a deletion its note says is due: right after the request that deleted the workspace,
 * and from the daily run for any that failed. A note for a workspace that is still there is wrong,
 * whatever wrote it, so it goes and nothing is deleted. Always throws when it is not done.
 */
export async function finishWorkspaceDeletion(
	db: Database,
	workspaceId: string,
	budget?: { conversations: number },
): Promise<void> {
	const { organization, workspaceDeletion: note } = schema;
	const live = await db
		.select({ id: organization.id })
		.from(organization)
		.where(eq(organization.id, workspaceId))
		.get();
	if (live) {
		// Only while the row is still there: were the workspace deleted since, the note is its own.
		await db
			.delete(note)
			.where(
				and(
					eq(note.workspaceId, workspaceId),
					exists(
						db
							.select({ id: organization.id })
							.from(organization)
							.where(eq(organization.id, workspaceId)),
					),
				),
			)
			.run();
		throw new StillThere("the workspace is still there, so its note went and nothing was deleted");
	}
	try {
		// Its registry runs no more alarms, so nothing else would take their notes away.
		await db.delete(schema.alarmNote).where(eq(schema.alarmNote.workspaceId, workspaceId)).run();
		await deleteWorkspaceData(db, workspaceId, budget);
	} catch (error) {
		try {
			await db
				.update(note)
				.set({
					lastTriedAt: Date.now(),
					failedAt: error instanceof MoreToDelete ? null : Date.now(),
				})
				.where(eq(note.workspaceId, workspaceId))
				.run();
		} catch (unnoted) {
			// The failure that matters is the one above, if it was one.
			if (error instanceof MoreToDelete) throw unnoted;
		}
		throw error;
	}
}

/**
 * From the daily run: deletions a request couldn't finish, the longest waiting first and those
 * that keep failing last. Location rows whose workspace is gone get a note first, which covers
 * deletions from before the notes, and a copy a move recorded after its workspace's deletion read
 * where it was. Only ids reach the log. A deletion that fails does not stop the others: this throws
 * once each has had its try. One with more conversations than a run may take goes on the next day,
 * and a note for a workspace that is still there is dropped; neither is a failure.
 */
export async function retryWorkspaceDeletions(db: Database): Promise<void> {
	await db
		.insert(schema.workspaceDeletion)
		.select(
			sql`SELECT workspace_id, ${Date.now()}, NULL, NULL FROM workspace_location
				WHERE NOT EXISTS (SELECT 1 FROM organization WHERE organization.id = workspace_location.workspace_id)`,
		)
		.onConflictDoNothing()
		.run();
	const due = await db
		.select({ workspaceId: schema.workspaceDeletion.workspaceId })
		.from(schema.workspaceDeletion)
		.orderBy(asc(schema.workspaceDeletion.lastTriedAt), asc(schema.workspaceDeletion.deletedAt))
		.limit(DELETIONS_PER_RUN)
		.all();
	const budget = { conversations: CONVERSATIONS_PER_RUN };
	let failed = 0;
	for (const { workspaceId } of due) {
		if (budget.conversations <= 0) break;
		try {
			await finishWorkspaceDeletion(db, workspaceId, budget);
			console.log(`deletion: workspace ${workspaceId} is deleted`);
		} catch (error) {
			if (!(error instanceof MoreToDelete || error instanceof StillThere)) failed++;
			console.error(`deletion: workspace ${workspaceId} isn't done: ${messageOf(error)}`);
		}
	}
	if (failed > 0) throw new Error(`${failed} workspace deletions failed`);
	// A run takes only a few notes, so an older one that keeps failing may not have had its turn.
	const { workspaceDeletion: note } = schema;
	const stuck = await db
		.select({ workspaceId: note.workspaceId })
		.from(note)
		.where(and(lte(note.deletedAt, Date.now() - STUCK_AFTER_MS), isNotNull(note.failedAt)))
		.limit(1)
		.get();
	if (stuck) throw new Error("A workspace deletion older than a day keeps failing");
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Empties one place of a deleted workspace, and destroys its registry. Answers how many of its
 * conversations were left, and how many of those failed: then its registry stays, since it is what
 * lists them for the next try.
 */
async function deleteObjectsIn(
	place: string,
	workspaceId: string,
	oldCopy: boolean,
	budget?: { conversations: number },
): Promise<{ left: number; failed: number }> {
	const registry = objectsIn(env.REGISTRY, place).getByName(workspaceId);
	await registry.markWorkspaceDeleted();
	const ids = await registry.conversationsToDestroy();
	const taking: string[] = [];
	for (const id of ids) {
		if (budget && budget.conversations <= 0) break;
		if (budget) budget.conversations--;
		taking.push(id);
	}
	const untaken = ids.length - taking.length;
	let failures = 0;
	for (let start = 0; start < taking.length; start += AT_ONCE) {
		const failed: string[] = [];
		const results = await Promise.all(
			taking.slice(start, start + AT_ONCE).map(async (conversationId) => {
				try {
					const name = conversationName(workspaceId, conversationId);
					const conversations = objectsIn(env.CONVERSATIONS, place);
					if (oldCopy) await forgetWithRetries(conversations.getByName(name));
					else await destroyConversationObject(await getAgentByName(conversations, name));
					return conversationId;
				} catch (error) {
					failures++;
					failed.push(conversationId);
					console.error("A deleted workspace's conversation was not deleted", {
						workspaceId,
						conversationId,
						place,
						error: error instanceof Error ? error.message : String(error),
					});
					return null;
				}
			}),
		);
		const destroyed = results.filter((id) => id !== null);
		if (destroyed.length > 0) await registry.noteConversationsDestroyed(destroyed);
		if (failed.length > 0) await registry.noteConversationDeletionFailed(failed);
	}
	if (untaken + failures > 0) return { left: untaken + failures, failed: failures };
	// An admission that was already awaiting GitHub or a secret can have added a conversation after
	// the first list. Do not destroy the registry while it still names one for the next retry.
	const remaining = await registry.conversationsToDestroy();
	if (remaining.length > 0) return { left: remaining.length, failed: 0 };
	await registry.destroy();
	return { left: 0, failed: 0 };
}

/** Forgets one sealed conversation of an old copy, retrying a refusal before giving up on it. */
async function forgetWithRetries(conversation: { moveForget(): Promise<unknown> }): Promise<void> {
	for (let tryNumber = 1; ; tryNumber++) {
		try {
			await conversation.moveForget();
			return;
		} catch (error) {
			if (tryNumber === FORGET_TRIES) throw error;
			await new Promise((resolve) => setTimeout(resolve, FORGET_RETRY_MS));
		}
	}
}
