import {
	registryRowId as id,
	type LibraryEditInput,
	type LibraryEntry,
	type LibraryTarget,
	libraryEditInput,
	libraryTarget,
	type WrittenAssetInput,
	writtenAssetInput,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { addToLibrary, createLibraryAsset, editLibraryAsset, removeFromLibrary } from "./library";
import { listLibrary } from "./queries";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;

/** The library RPC area of one registry: validation and synchronous asset writes. */
export class RegistryLibrary {
	readonly #db: Db;
	readonly #write: Write;

	constructor({ db, write }: { db: Db; write: Write }) {
		this.#db = db;
		this.#write = write;
	}

	list(): LibraryEntry[] {
		return listLibrary(this.#db);
	}

	/** Copies a repository asset into the library. Returns the library asset's id. */
	add(sourceAssetId: string, target: LibraryTarget): string {
		const source = zodParse(id, sourceAssetId);
		const into = zodParse(libraryTarget, target);
		return this.#write(() => addToLibrary(this.#db, source, into, Date.now()));
	}

	/** Creates a library asset from text typed in the app. Returns its id. */
	create(input: WrittenAssetInput): string {
		const data = zodParse(writtenAssetInput, input);
		return this.#write(() => createLibraryAsset(this.#db, data, Date.now()));
	}

	/** Saves new text for a library asset's files. Returns the asset's current version. */
	edit(input: LibraryEditInput): number {
		const data = zodParse(libraryEditInput, input);
		return this.#write(() => editLibraryAsset(this.#db, data, Date.now()));
	}

	remove(assetId: string): boolean {
		return this.#write(() => removeFromLibrary(this.#db, zodParse(id, assetId), Date.now()));
	}
}
