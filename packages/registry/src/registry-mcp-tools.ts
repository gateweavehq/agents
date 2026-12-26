import {
	registryRowId as id,
	type McpCheck,
	type McpCheckResult,
	type McpToolObservationInput,
	type McpToolPinEvent,
	type McpToolPolicy,
	mcpCheckResult,
	mcpToolObservation,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { digestText, flag, positiveWhole } from "./inline-checks";
import { recordMcpCheck } from "./mcp-servers";
import {
	acceptMcpToolPin,
	getMcpToolPolicy,
	type McpToolObservationOutcome,
	observeMcpToolDefinitions,
	setMcpToolPolicy,
} from "./mcp-tool-pins";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;
type NoteEvents = (events: readonly McpToolPinEvent[]) => void;
type ClearHealth = (assetId: string) => void;

/** The MCP tool-pinning RPC area of one registry: checks, policy, observations and acceptance. */
export class RegistryMcpTools {
	readonly #db: Db;
	readonly #write: Write;
	readonly #noteEvents: NoteEvents;
	readonly #clearHealth: ClearHealth;

	constructor({
		db,
		write,
		noteEvents,
		clearHealth,
	}: {
		db: Db;
		write: Write;
		noteEvents: NoteEvents;
		clearHealth: ClearHealth;
	}) {
		this.#db = db;
		this.#write = write;
		this.#noteEvents = noteEvents;
		this.#clearHealth = clearHealth;
	}

	/** Keeps how checking a server went as its last check. Null when it is not in the library. */
	recordCheck(assetId: string, result: McpCheckResult, actorId?: string): McpCheck | null {
		const asset = zodParse(id, assetId);
		const data = zodParse(mcpCheckResult, result);
		const actor = actorId === undefined ? null : zodParse(id, actorId);
		const recorded = this.#write(() => recordMcpCheck(this.#db, asset, data, Date.now(), actor));
		if (recorded) {
			this.#noteEvents(recorded.events);
			this.#clearHealth(asset);
		}
		return recorded?.check ?? null;
	}

	/** The workspace's policy for changed MCP tool definitions. */
	policy(): McpToolPolicy {
		return getMcpToolPolicy(this.#db);
	}

	/** Saves the workspace's policy for changed MCP tool definitions. */
	setPolicy(autoAccept: boolean, setBy: string): McpToolPolicy {
		const accept = zodParse(flag, autoAccept);
		const actor = zodParse(id, setBy);
		return this.#write(() => setMcpToolPolicy(this.#db, accept, actor, Date.now()));
	}

	/**
	 * Reconciles the definitions a turn observed with the server's pin, for the runtime alone.
	 * Returns the accepted digests after the reconciliation, so an automatic acceptance takes
	 * effect in the same turn while a held difference stays out of it.
	 */
	observe(
		input: McpToolObservationInput,
	): Pick<McpToolObservationOutcome, "refs" | "state"> | null {
		const data = zodParse(mcpToolObservation, input);
		const observed = this.#write(() => observeMcpToolDefinitions(this.#db, data, Date.now()));
		if (!observed) return null;
		this.#noteEvents(observed.events);
		return { refs: observed.refs, state: observed.state };
	}

	/** Accepts a server version's waiting tool definitions. Null when none wait. */
	accept(assetId: string, version: number, pendingDigest: string, acceptedBy: string) {
		const asset = zodParse(id, assetId);
		const actor = zodParse(id, acceptedBy);
		const pinned = zodParse(positiveWhole, version);
		const digest = zodParse(digestText, pendingDigest);
		const accepted = this.#write(() =>
			acceptMcpToolPin(this.#db, asset, pinned, digest, actor, Date.now()),
		);
		if (!accepted) return null;
		this.#noteEvents([accepted.event]);
		return accepted.pin;
	}
}
