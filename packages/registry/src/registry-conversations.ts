import { type Conversation, registryId as id } from "@gateweave/agents-model";
import { eq } from "drizzle-orm";
import { type BackupRow, readForBackup } from "./backup";
import {
	getConversation,
	listConversations,
	removeConversation,
	startConversation,
	startTeamConversation,
} from "./conversations";
import * as schema from "./db/schema";
import { detachRuns } from "./runs";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;

/** The member-conversation and backup conversation-index RPC area of one registry. */
export class RegistryConversations {
	readonly #db: Db;
	readonly #write: Write;
	readonly #storage: DurableObjectStorage;

	constructor({
		db,
		write,
		storage,
	}: {
		db: Db;
		write: Write;
		storage: DurableObjectStorage;
	}) {
		this.#db = db;
		this.#write = write;
		this.#storage = storage;
	}

	/** Null when there is no such agent to talk to. */
	start(agentId: string, startedBy: string): Conversation | null {
		const agent = id.parse(agentId);
		const member = id.parse(startedBy);
		return this.#write(() => startConversation(this.#db, agent, member, Date.now()));
	}

	/** Null when there is no such team, or its lead was removed. */
	startTeam(teamId: string, startedBy: string): Conversation | null {
		const team = id.parse(teamId);
		const member = id.parse(startedBy);
		return this.#write(() => startTeamConversation(this.#db, team, member, Date.now()));
	}

	list(startedBy: string, agentId?: string): Conversation[] {
		return listConversations(this.#db, id.parse(startedBy), id.optional().parse(agentId));
	}

	/** Reads for Gateweave Backup, run together and rolled back (`./backup.ts`). */
	backupRead(statements: unknown): BackupRow[][] {
		return readForBackup(this.#storage, statements);
	}

	/**
	 * Every conversation's id, those a team's agent or a trigger started included, for a backup to
	 * read each one's Durable Object. Unlike `conversationIds`, not those waiting to be destroyed,
	 * which were deleted. Ids only: whose they are stays here.
	 */
	backupConversations(): string[] {
		return this.#db
			.select({ id: schema.conversations.id })
			.from(schema.conversations)
			.orderBy(schema.conversations.id)
			.all()
			.map((row) => row.id);
	}

	/** Whether a conversation is in the index, so a backup never wakes one that isn't. */
	backupHasConversation(conversationId: unknown): boolean {
		const parsed = id.safeParse(conversationId);
		if (!parsed.success) return false;
		const row = this.#db
			.select({ id: schema.conversations.id })
			.from(schema.conversations)
			.where(eq(schema.conversations.id, parsed.data))
			.get();
		return row !== undefined;
	}

	get(conversationId: string, startedBy: string): Conversation | null {
		return getConversation(this.#db, id.parse(conversationId), id.parse(startedBy));
	}

	/**
	 * Forgets the conversation and the ones its nested turns ran in, and returns all their ids; the
	 * caller clears their messages and traces from the runtime. Their runs stay, without them, so
	 * the workspace's usage stays counted.
	 */
	remove(conversationId: string, startedBy: string): string[] {
		const conversation = id.parse(conversationId);
		const member = id.parse(startedBy);
		return this.#write(() => {
			const removed = removeConversation(this.#db, conversation, member);
			for (const gone of removed) detachRuns(this.#db, gone);
			return removed;
		});
	}
}
