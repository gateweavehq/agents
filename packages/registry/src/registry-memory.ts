import {
	registryRowId as id,
	type Memory,
	type MemoryAgentEvent,
	type MemoryEditInput,
	type MemoryFilter,
	type MemoryInput,
	type MemoryPage,
	type MemoryRefusal,
	memoryEditInput,
	memoryFilter,
	memoryInput,
	type RecallInput,
	type RecallOutcome,
	type RememberInput,
	type RememberOutcome,
	recallInput,
	rememberInput,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import {
	addMemory,
	approveMemory,
	deleteMemory,
	dismissMemory,
	editMemory,
	forgetInRun,
	listMemories,
	recallInRun,
	rememberInRun,
} from "./memory";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;

/**
 * The memory RPC area of one registry. RegistryDO keeps the Durable Object surface; this owns the
 * validation, synchronous writes and best-effort audit notification ordering for memory alone.
 */
export class RegistryMemory {
	readonly #db: Db;
	readonly #write: Write;
	readonly #waitUntil: (promise: Promise<unknown>) => void;
	readonly #changed: (event: MemoryAgentEvent) => Promise<void>;

	constructor({
		db,
		write,
		waitUntil,
		changed,
	}: {
		db: Db;
		write: Write;
		waitUntil: (promise: Promise<unknown>) => void;
		changed: (event: MemoryAgentEvent) => Promise<void>;
	}) {
		this.#db = db;
		this.#write = write;
		this.#waitUntil = waitUntil;
		this.#changed = changed;
	}

	/** A page of the workspace's memory in one state, for the Memory page (`./memory.ts`). */
	list(filter: MemoryFilter): MemoryPage {
		return listMemories(this.#db, zodParse(memoryFilter, filter));
	}

	/** Adds a memory a person typed, which is trusted. */
	add(input: MemoryInput, by: string): Memory | MemoryRefusal {
		const data = zodParse(memoryInput, input);
		const member = zodParse(id, by);
		return this.#write(() => addMemory(this.#db, data, member, Date.now()));
	}

	/** Null when there is no such memory. Editing one that waits does not approve it. */
	edit(input: MemoryEditInput, by: string): Memory | MemoryRefusal | null {
		const data = zodParse(memoryEditInput, input);
		const member = zodParse(id, by);
		return this.#write(() => editMemory(this.#db, data, member, Date.now()));
	}

	/** Makes a memory that waits trusted, so agents recall it. Null when there is none. */
	approve(memoryId: string, by: string): Memory | MemoryRefusal | null {
		const memory = zodParse(id, memoryId);
		const member = zodParse(id, by);
		return this.#write(() => approveMemory(this.#db, memory, member, Date.now()));
	}

	/** Removes a memory that waits. Null when there is none. */
	dismiss(memoryId: string): Memory | MemoryRefusal | null {
		const memory = zodParse(id, memoryId);
		return this.#write(() => dismissMemory(this.#db, memory));
	}

	/** Removes a memory, from the index too. Returns it as it was; null when there was none. */
	delete(memoryId: string): Memory | null {
		const memory = zodParse(id, memoryId);
		return this.#write(() => deleteMemory(this.#db, memory));
	}

	/** An agent's `remember`, for the runtime alone. */
	remember(runId: string, input: RememberInput): RememberOutcome | MemoryRefusal {
		const run = zodParse(id, runId);
		const data = zodParse(rememberInput, input);
		const written = this.#write(() => rememberInRun(this.#db, run, data, Date.now()));
		if ("status" in written) return written;
		this.#note(written.event);
		return written.outcome;
	}

	/** An agent's `recall`, for the runtime alone: trusted memories its run's agent may see. */
	recall(runId: string, input: RecallInput): RecallOutcome | MemoryRefusal {
		return recallInRun(this.#db, zodParse(id, runId), zodParse(recallInput, input), Date.now());
	}

	/** An agent's `forget`, for the runtime alone: only what its run's agent wrote itself. */
	forget(runId: string, memoryId: string): { forgotten: true } | MemoryRefusal {
		const run = zodParse(id, runId);
		const memory = zodParse(id, memoryId);
		const taken = this.#write(() => forgetInRun(this.#db, run, memory, Date.now()));
		if ("status" in taken) return taken;
		this.#note(taken.event);
		return { forgotten: true };
	}

	/** Passes an agent's write on to the audit log. The write stands whether or not that works. */
	#note(event: MemoryAgentEvent): void {
		this.#waitUntil(
			this.#changed(event).catch((error: unknown) => {
				console.error(`registry: a memory's ${event.action} was not audited`, error);
			}),
		);
	}
}
