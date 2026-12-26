import {
	KEYED_PROVIDERS,
	type KeyedProvider,
	keyAddedBy,
	MODEL_PROVIDER_NAMES,
	type ModelKeyCaps,
	type ModelKeyCapsInput,
	modelKeyCapsInput,
	type ProviderKey,
	type ProviderKeyInput,
	type ProviderModel,
	type ProviderRefusal,
	providerKeyInput,
} from "@gateweave/agents-model";
import { picklist, zodParse } from "@gateweave/agents-model/schema";
import {
	keyPlace,
	listProviderKeys,
	listProviderModels,
	modelKeyCapsOf,
	recordProviderCheck,
	removeProviderKey,
	saveModelKeyCaps,
	saveProviderKey,
	sealedKeyOf,
} from "./providers";
import type { Sealer } from "./secrets";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;
type SealerOf = () => Promise<Sealer | { unavailable: string }>;
type Open = (
	sealer: Sealer,
	place: string,
	sealed: string,
) => Promise<{ plaintext: string; sealed: string }>;

// Keys exist only for the providers that have them; Workers AI has none to save, check or remove.
const keyedProvider = picklist(KEYED_PROVIDERS);

/** The model-provider-key RPC area of one registry: sealed keys, checks, models and spending caps. */
export class RegistryProviderKeys {
	readonly #db: Db;
	readonly #write: Write;
	readonly #sealerOf: SealerOf;
	readonly #open: Open;

	constructor({
		db,
		write,
		sealerOf,
		open,
	}: {
		db: Db;
		write: Write;
		sealerOf: SealerOf;
		open: Open;
	}) {
		this.#db = db;
		this.#write = write;
		this.#sealerOf = sealerOf;
		this.#open = open;
	}

	list(): ProviderKey[] {
		return listProviderKeys(this.#db);
	}

	/** Saves a key, sealed, in place of the provider's earlier one. */
	async save(input: ProviderKeyInput, addedBy: string): Promise<ProviderKey | ProviderRefusal> {
		const { provider, key } = zodParse(providerKeyInput, input);
		const by = zodParse(keyAddedBy, addedBy);
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return { status: "refused", message: sealer.unavailable };
		const sealed = await sealer.seal(keyPlace(provider), key);
		const saved = { provider, sealed, hint: key.slice(-4), addedBy: by };
		return this.#write(() => saveProviderKey(this.#db, saved, Date.now()));
	}

	remove(provider: string): boolean {
		const which = zodParse(keyedProvider, provider);
		return this.#write(() => removeProviderKey(this.#db, which));
	}

	/** The workspace's model-key spending caps, as typed. */
	caps(): ModelKeyCaps {
		return modelKeyCapsOf(this.#db);
	}

	/** Saves the workspace's model-key spending caps, exactly as typed. */
	setCaps(input: ModelKeyCapsInput): void {
		const data = zodParse(modelKeyCapsInput, input);
		this.#write(() => saveModelKeyCaps(this.#db, { daily: data.daily, monthly: data.monthly }));
	}

	/** Tries the provider's key by listing its models, and records how that went. */
	async check(provider: string): Promise<ProviderKey | ProviderRefusal> {
		const which = zodParse(keyedProvider, provider);
		const opened = await this.openKey(which);
		if ("status" in opened) return opened;
		const result = await listProviderModels(which, opened.key);
		const checked = this.#write(() =>
			recordProviderCheck(this.#db, which, opened.sealed, result, Date.now()),
		);
		return (
			checked ?? {
				status: "refused",
				message: `There is no key for ${MODEL_PROVIDER_NAMES[which]}`,
			}
		);
	}

	/** The models the provider offers to the workspace's key, to choose an agent's model from. */
	async models(provider: string): Promise<ProviderModel[] | ProviderRefusal> {
		const which = zodParse(keyedProvider, provider);
		const opened = await this.openKey(which);
		if ("status" in opened) return opened;
		const result = await listProviderModels(which, opened.key);
		return result.ok ? result.models : { status: "refused", message: result.message };
	}

	/** The workspace's key for the provider, opened, or why it cannot be. */
	async openKey(
		provider: KeyedProvider,
	): Promise<{ key: string; sealed: string } | ProviderRefusal> {
		const name = MODEL_PROVIDER_NAMES[provider];
		const sealed = sealedKeyOf(this.#db, provider);
		if (sealed === null) return { status: "refused", message: `There is no key for ${name}` };
		const sealer = await this.#sealerOf();
		if ("unavailable" in sealer) return { status: "refused", message: sealer.unavailable };
		try {
			const opened = await this.#open(sealer, keyPlace(provider), sealed);
			return { key: opened.plaintext, sealed: opened.sealed };
		} catch {
			return {
				status: "refused",
				message: `The key for ${name} cannot be opened on this server; add it again`,
			};
		}
	}
}
