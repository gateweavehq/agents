import {
	registryRowId as id,
	type Setup,
	type SetupDetail,
	type SetupEntry,
	type SetupImportInput,
	type SetupInput,
	type SetupPins,
	setupImportInput,
	setupInput,
	setupPins,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { getSetup, listSetups } from "./queries";
import { createSetup, deleteSetup, importSetup, setSetupAssets, updateSetup } from "./setups";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;

/** The setup RPC area of one registry: reads, validation and synchronous writes. */
export class RegistrySetups {
	readonly #db: Db;
	readonly #write: Write;

	constructor({ db, write }: { db: Db; write: Write }) {
		this.#db = db;
		this.#write = write;
	}

	list(): SetupEntry[] {
		return listSetups(this.#db);
	}

	get(setupId: string): SetupDetail | null {
		return getSetup(this.#db, zodParse(id, setupId));
	}

	create(input: SetupInput): Setup {
		const data = zodParse(setupInput, input);
		return this.#write(() => createSetup(this.#db, data, Date.now()));
	}

	/**
	 * Creates a setup together with its assets: each is added to the library, or reused when the
	 * library already has these files, and pinned. Returns the setup's id.
	 */
	import(input: SetupImportInput): string {
		const data = zodParse(setupImportInput, input);
		return this.#write(() => importSetup(this.#db, data, Date.now()).id);
	}

	update(setupId: string, input: SetupInput): Setup | null {
		const data = zodParse(setupInput, input);
		return this.#write(() => updateSetup(this.#db, zodParse(id, setupId), data, Date.now()));
	}

	delete(setupId: string): boolean {
		return this.#write(() => deleteSetup(this.#db, zodParse(id, setupId)));
	}

	setAssets(setupId: string, pins: SetupPins): Setup | null {
		const setup = zodParse(id, setupId);
		const data = zodParse(setupPins, pins);
		return this.#write(() => setSetupAssets(this.#db, setup, data, Date.now()));
	}
}
