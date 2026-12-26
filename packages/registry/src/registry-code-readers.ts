import { registryRowId as id } from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { z } from "zod";
import {
	type CodeAccess,
	type CodeReader,
	type CodeReading,
	closeCodeReading,
	codeAccess,
	codeReaderSubject,
	codeReadersOf,
	codeReadingOf,
	codeRepositoriesOf,
	forgetCodeReader,
	grantCodeReader,
	openCodeReading,
	revokeCodeReader,
} from "./code-readers";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;

/** Who decided: a user's id, as the app's session or OAuth grant names it. */
const actor = z.string().min(1).max(100);

/** The GitHub installation whose sharing authority the app checked before the write. */
const installation = z.string().min(1).max(100);

/** The code-readers RPC area of one registry: validation and synchronous writes. */
export class RegistryCodeReaders {
	readonly #db: Db;
	readonly #write: Write;

	constructor({ db, write }: { db: Db; write: Write }) {
		this.#db = db;
		this.#write = write;
	}

	open(repositoryId: string, by: string, installationId: string): { repository: string } | null {
		const repository = zodParse(id, repositoryId);
		const who = actor.parse(by);
		const through = installation.parse(installationId);
		return this.#write(() => openCodeReading(this.#db, repository, through, who, Date.now()));
	}

	close(repositoryId: string): boolean {
		const repository = zodParse(id, repositoryId);
		return this.#write(() => closeCodeReading(this.#db, repository, Date.now()));
	}

	grant(
		repositoryId: string,
		subject: string,
		by: string,
		installationId: string,
	): { grantId: string } | null {
		const repository = zodParse(id, repositoryId);
		const reader = codeReaderSubject.parse(subject);
		const who = actor.parse(by);
		const through = installation.parse(installationId);
		return this.#write(() =>
			grantCodeReader(this.#db, repository, through, reader, who, Date.now()),
		);
	}

	revoke(repositoryId: string, subject: string): boolean {
		const repository = zodParse(id, repositoryId);
		const reader = codeReaderSubject.parse(subject);
		return this.#write(() => revokeCodeReader(this.#db, repository, reader));
	}

	forget(subject: string): number {
		const reader = codeReaderSubject.parse(subject);
		return this.#write(() => forgetCodeReader(this.#db, reader));
	}

	reading(repositoryId: string): CodeReading | null {
		return codeReadingOf(this.#db, zodParse(id, repositoryId));
	}

	readers(repositoryId: string): CodeReader[] {
		return codeReadersOf(this.#db, zodParse(id, repositoryId));
	}

	access(repositoryId: string, subject: string): CodeAccess | null {
		return codeAccess(this.#db, zodParse(id, repositoryId), codeReaderSubject.parse(subject));
	}

	repositories(subject: string): CodeAccess[] {
		return codeRepositoriesOf(this.#db, codeReaderSubject.parse(subject));
	}
}
