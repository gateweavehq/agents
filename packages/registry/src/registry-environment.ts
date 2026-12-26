import {
	type EnvRefusal,
	type EnvSecret,
	type EnvSecretInput,
	type EnvSetEditInput,
	type EnvSetEntry,
	type EnvSetInput,
	envName,
	envSecretInput,
	envSetEditInput,
	envSetInput,
	registryRowId as id,
	keyAddedBy,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import {
	checkEnvSecretName,
	createEnvSet,
	editEnvSet,
	listEnvSets,
	pinnedEnvironment,
	removeEnvSecret,
	secretPlace,
	storeEnvSecret,
} from "./environment";
import { BIND_UNSENT_SECRETS, type OpenedEnvironment } from "./mcp-servers";
import { passFailedAt } from "./passes";
import type { Sealer } from "./secrets";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;
type SealerOf = () => Promise<Sealer | { unavailable: string }>;
type Open = (
	sealer: Sealer,
	place: string,
	sealed: string,
) => Promise<{ plaintext: string; sealed: string }>;

/** The environment-set RPC area of one registry: listings, edits and sealed secret values. */
export class RegistryEnvironment {
	readonly #db: Db;
	readonly #write: Write;
	readonly #sealerOf: SealerOf;
	readonly #open: Open;
	readonly #clearAllMcpHealth: () => void;

	constructor({
		db,
		write,
		sealerOf,
		open,
		clearAllMcpHealth,
	}: {
		db: Db;
		write: Write;
		sealerOf: SealerOf;
		open: Open;
		clearAllMcpHealth: () => void;
	}) {
		this.#db = db;
		this.#write = write;
		this.#sealerOf = sealerOf;
		this.#open = open;
		this.#clearAllMcpHealth = clearAllMcpHealth;
	}

	list(): EnvSetEntry[] {
		return listEnvSets(this.#db);
	}

	/**
	 * When tying the values stored before ties failed, closing them, or null. For owners
	 * and admins, who enter those values again; why it failed is in the log, not here.
	 */
	secretTiesFailedAt(): number | null {
		return passFailedAt(this.#db, BIND_UNSENT_SECRETS);
	}

	/** Creates a set. Returns its id. */
	create(input: EnvSetInput): string {
		const data = zodParse(envSetInput, input);
		return this.#write(() => createEnvSet(this.#db, data, Date.now()));
	}

	/** Saves a set's variables and secret names as its next version. Returns its current version. */
	edit(input: EnvSetEditInput): number {
		const data = zodParse(envSetEditInput, input);
		const version = this.#write(() => editEnvSet(this.#db, data, Date.now()));
		this.#clearAllMcpHealth();
		return version;
	}

	/** Stores a secret's value, sealed, in place of the earlier one. */
	async setSecret(input: EnvSecretInput, setBy: string): Promise<EnvSecret | EnvRefusal> {
		const { assetId, name, value } = zodParse(envSecretInput, input);
		// The same check as the name a saved provider key records.
		const by = zodParse(keyAddedBy, setBy);
		// Refuse early, before sealing; the write checks again, since the set may change meanwhile.
		checkEnvSecretName(this.#db, assetId, name);
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return { status: "refused", message: sealer.unavailable };
		const sealed = await sealer.seal(secretPlace(assetId, name), value);
		const now = Date.now();
		this.#write(() => storeEnvSecret(this.#db, { assetId, name, sealed, setBy: by }, now));
		this.#clearAllMcpHealth();
		return { name, state: "set", setBy: by, setAt: now, contested: null };
	}

	/** Removes a stored value, even one for a name the set no longer declares. */
	removeSecret(assetId: string, name: string): boolean {
		const set = zodParse(id, assetId);
		const secret = zodParse(envName, name);
		const removed = this.#write(() => removeEnvSecret(this.#db, set, secret));
		if (removed) this.#clearAllMcpHealth();
		return removed;
	}

	/**
	 * The environment an agent runs with, secrets opened, and which sealed value each secret was
	 * opened from. Private to the registry's turn and MCP-check paths: only `turnServers`, which
	 * sends each secret to the origin it is tied to alone, may hand a value on. A value that cannot
	 * be opened, because the server's secret changed, counts as missing: it has to be set again.
	 * Null when there is no such live agent.
	 */
	async openEnvironment(agentId: string): Promise<OpenedEnvironment | null> {
		const pinned = pinnedEnvironment(this.#db, agentId);
		if (!pinned) return null;
		const values = { ...pinned.variables };
		const missing: string[] = [];
		const opened = new Map<string, string>();
		const stored = pinned.secrets.filter((secret) => secret.sealed !== null);
		const sealer = stored.length > 0 ? await this.#sealerOf() : null;
		for (const { name, sealed } of pinned.secrets) {
			if (sealed === null || sealer === null || "unavailable" in sealer || !pinned.assetId) {
				missing.push(name);
				continue;
			}
			try {
				const value = await this.#open(sealer, secretPlace(pinned.assetId, name), sealed);
				values[name] = value.plaintext;
				opened.set(name, value.sealed);
			} catch {
				missing.push(name);
			}
		}
		const unavailable = sealer !== null && "unavailable" in sealer ? sealer.unavailable : null;
		return { environment: { values, missing }, assetId: pinned.assetId, opened, unavailable };
	}
}
