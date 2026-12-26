import { type Conversation, registryRowId as id } from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import {
	getConversation,
	listConversations,
	removeConversation,
	startConversation,
	startTeamConversation,
} from "./conversations";
import { detachRuns } from "./runs";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;

/** The member-conversation RPC area of one registry. */
export class RegistryConversations {
	readonly #db: Db;
	readonly #write: Write;

	constructor({ db, write }: { db: Db; write: Write }) {
		this.#db = db;
		this.#write = write;
	}

	/** Null when there is no such agent to talk to. */
	start(agentId: string, startedBy: string): Conversation | null {
		const agent = zodParse(id, agentId);
		const member = zodParse(id, startedBy);
		return this.#write(() => startConversation(this.#db, agent, member, Date.now()));
	}

	/** Null when there is no such team, or its lead was removed. */
	startTeam(teamId: string, startedBy: string): Conversation | null {
		const team = zodParse(id, teamId);
		const member = zodParse(id, startedBy);
		return this.#write(() => startTeamConversation(this.#db, team, member, Date.now()));
	}

	list(startedBy: string, agentId?: string): Conversation[] {
		return listConversations(this.#db, zodParse(id, startedBy), zodParse(v.optional(id), agentId));
	}

	get(conversationId: string, startedBy: string): Conversation | null {
		return getConversation(this.#db, zodParse(id, conversationId), zodParse(id, startedBy));
	}

	/**
	 * Forgets the conversation and the ones its nested turns ran in, and returns all their ids; the
	 * caller clears their messages and traces from the runtime. Their runs stay, without them, so
	 * the workspace's usage stays counted.
	 */
	remove(conversationId: string, startedBy: string): string[] {
		const conversation = zodParse(id, conversationId);
		const member = zodParse(id, startedBy);
		return this.#write(() => {
			const removed = removeConversation(this.#db, conversation, member);
			for (const gone of removed) detachRuns(this.#db, gone);
			return removed;
		});
	}
}
