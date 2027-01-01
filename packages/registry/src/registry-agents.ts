import {
	type Agent,
	type AgentDefinitionInput,
	type AgentDefinitionUpdate,
	type AgentDetail,
	type AgentPinInput,
	type AgentSnapshot,
	agentDefinitionInput,
	agentDefinitionUpdate,
	agentPinInput,
	registryRowId as id,
	type RunnableAgent,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { and, eq, or } from "drizzle-orm";
import * as schema from "./db/schema";
import {
	AgentError,
	agentSnapshot,
	createAgent,
	type MovedPin,
	moveAgentPin,
	removeAgent,
	updateAgent,
} from "./definitions";
import { wholeNumber } from "./inline-checks";
import {
	agentPause,
	agentPauseById,
	getAgent,
	listAgents,
	listRunnableAgents,
	pauseAgent,
} from "./queries";
import type { Db } from "./state";
import { deleteAgentTriggers } from "./triggers";

type Write = <T>(fn: () => T) => T;
type Pause = ReturnType<typeof pauseAgent>;
type PauseState = ReturnType<typeof agentPauseById>;

/** The agent-definition RPC area of one registry: reads, validation and synchronous writes. */
export class RegistryAgents {
	readonly #db: Db;
	readonly #write: Write;
	readonly #clearMcpHealth: () => void;

	constructor({
		db,
		write,
		clearMcpHealth,
	}: {
		db: Db;
		write: Write;
		clearMcpHealth: () => void;
	}) {
		this.#db = db;
		this.#write = write;
		this.#clearMcpHealth = clearMcpHealth;
	}

	list(): Agent[] {
		return listAgents(this.#db);
	}

	listRunnable(): RunnableAgent[] {
		return listRunnableAgents(this.#db);
	}

	pause(agentId: string, by: string): Pause {
		return this.#write(() => pauseAgent(this.#db, zodParse(id, agentId), zodParse(id, by)));
	}

	resume(agentId: string): boolean {
		const agent = zodParse(id, agentId);
		return this.#write(() => {
			if (!agentPause(this.#db, agent)) return false;
			this.#db.delete(schema.agentPauses).where(eq(schema.agentPauses.agentId, agent)).run();
			return true;
		});
	}

	/** The runtime's read: by id, so a removed agent's run under way still sees its pause. */
	pauseState(agentId: string): PauseState {
		return agentPauseById(this.#db, zodParse(id, agentId));
	}

	get(agentId: string): AgentDetail | null {
		return getAgent(this.#db, zodParse(id, agentId));
	}

	create(input: AgentDefinitionInput): Agent {
		const data = zodParse(agentDefinitionInput, input);
		return this.#write(() => createAgent(this.#db, data, Date.now()));
	}

	update(agentId: string, input: AgentDefinitionUpdate, expectedRevision: number): Agent | null {
		const data = zodParse(agentDefinitionUpdate, input);
		const revision = zodParse(wholeNumber, expectedRevision);
		const updated = this.#write(() => {
			const agent = zodParse(id, agentId);
			if (data.memory === true) {
				const review = this.#db
					.select({ id: schema.triggers.id })
					.from(schema.triggers)
					.leftJoin(schema.teams, eq(schema.teams.id, schema.triggers.teamId))
					.where(
						and(
							eq(schema.triggers.pullRequest, true),
							or(eq(schema.triggers.agentId, agent), eq(schema.teams.leadAgentId, agent)),
						),
					)
					.get();
				if (review) {
					throw new AgentError(
						"An agent with a pull request trigger cannot use memory: review runs stay confined to the pull request",
					);
				}
			}
			return updateAgent(this.#db, agent, data, revision, Date.now());
		});
		if (updated) this.#clearMcpHealth();
		return updated;
	}

	/** Moves one pin to another version of its asset; the rest of the agent stays as it is. */
	movePin(agentId: string, pin: AgentPinInput): MovedPin | null {
		const data = zodParse(agentPinInput, pin);
		const moved = this.#write(() =>
			moveAgentPin(this.#db, zodParse(id, agentId), data, Date.now()),
		);
		if (moved) this.#clearMcpHealth();
		return moved;
	}

	remove(agentId: string): boolean {
		const agent = zodParse(id, agentId);
		return this.#write(() => {
			const removed = removeAgent(this.#db, agent, Date.now());
			if (removed) deleteAgentTriggers(this.#db, agent);
			return removed;
		});
	}

	/** What the runtime reads at the start of a turn: the whole definition, in one read. */
	snapshot(agentId: string): AgentSnapshot | null {
		return agentSnapshot(this.#db, zodParse(id, agentId));
	}
}
