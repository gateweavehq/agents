import { registryRowId as id } from "@gateweave/agents-model";
import { eq } from "drizzle-orm";
import * as v from "valibot";
import { type BackupRow, readForBackup } from "./backup";
import * as schema from "./db/schema";
import type { Db } from "./state";

/** The backup-facing RPC area of one registry. */
export class RegistryBackup {
	readonly #db: Db;
	readonly #storage: DurableObjectStorage;

	constructor({ db, storage }: { db: Db; storage: DurableObjectStorage }) {
		this.#db = db;
		this.#storage = storage;
	}

	/** Reads for Gateweave Backup, run together and rolled back (`./backup.ts`). */
	read(statements: unknown): BackupRow[][] {
		return readForBackup(this.#storage, statements);
	}

	/**
	 * Every conversation's id, those a team's agent or a trigger started included, for a backup to
	 * read each one's Durable Object. Unlike the deletion queue's conversation id read, not those
	 * waiting to be destroyed, which were deleted. Ids only: whose they are stays here.
	 */
	conversationIds(): string[] {
		return this.#db
			.select({ id: schema.conversations.id })
			.from(schema.conversations)
			.orderBy(schema.conversations.id)
			.all()
			.map((row) => row.id);
	}

	/** Whether a conversation is in the index, so a backup never wakes one that isn't. */
	hasConversation(conversationId: unknown): boolean {
		const parsed = v.safeParse(id, conversationId);
		if (!parsed.success) return false;
		const row = this.#db
			.select({ id: schema.conversations.id })
			.from(schema.conversations)
			.where(eq(schema.conversations.id, parsed.output))
			.get();
		return row !== undefined;
	}
}
