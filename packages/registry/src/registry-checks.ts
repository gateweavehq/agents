import {
	registryRowId as id,
	type RepositoryChecksInput,
	repositoryChecksInput,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { type ChecksSet, checksOfRepository, setRepositoryChecks } from "./checks";
import { registryKey } from "./registry-keys";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;

/** The repository-checks RPC area of one registry: validation and synchronous writes. */
export class RegistryChecks {
	readonly #db: Db;
	readonly #write: Write;

	constructor({ db, write }: { db: Db; write: Write }) {
		this.#db = db;
		this.#write = write;
	}

	set(repositoryId: string, checks: RepositoryChecksInput): ChecksSet | null {
		const repository = zodParse(id, repositoryId);
		const data = zodParse(repositoryChecksInput, checks);
		return this.#write(() => setRepositoryChecks(this.#db, repository, data, Date.now()));
	}

	ofExternal(externalId: string): string[] {
		return checksOfRepository(this.#db, zodParse(registryKey, externalId));
	}
}
