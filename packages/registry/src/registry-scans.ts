import { registryId as id, type ScanResult, scanResult } from "@gateweave/agents-model";
import { z } from "zod";
import { requestScans } from "./queue";
import { applyScan, recordScanError, type ScanOutcome } from "./scans";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;
type ScheduleAlarm = () => Promise<void>;
type LiveRepositoryOf = (provider: string, externalId: string) => string | undefined;

const ids = z.array(id).max(1000);

/** The scan request and scan-result RPC area of one registry. */
export class RegistryScans {
	readonly #db: Db;
	readonly #write: Write;
	readonly #scheduleAlarm: ScheduleAlarm;
	readonly #liveRepositoryOf: LiveRepositoryOf;

	constructor({
		db,
		write,
		scheduleAlarm,
		liveRepositoryOf,
	}: {
		db: Db;
		write: Write;
		scheduleAlarm: ScheduleAlarm;
		liveRepositoryOf: LiveRepositoryOf;
	}) {
		this.#db = db;
		this.#write = write;
		this.#scheduleAlarm = scheduleAlarm;
		this.#liveRepositoryOf = liveRepositoryOf;
	}

	/**
	 * Queues a scan of each repository. A forced one reads the repository even if nothing was
	 * pushed since the last scan. Returns how many are live and queued.
	 */
	async requestScans(repositoryIds: string[], force = false): Promise<number> {
		const repositories = ids.parse(repositoryIds);
		const forced = z.boolean().parse(force);
		const queued = this.#write(() => requestScans(this.#db, repositories, Date.now(), forced));
		await this.#scheduleAlarm();
		return queued;
	}

	/**
	 * Queues a scan of the repository with this provider id, as a push to its default branch
	 * asks. False when the registry has no live repository by that id.
	 */
	async requestScanOf(provider: string, externalId: string): Promise<boolean> {
		const repository = this.#liveRepositoryOf(provider, externalId);
		if (!repository) return false;
		return (await this.requestScans([repository])) > 0;
	}

	applyScan(repositoryId: string, scan: ScanResult): ScanOutcome {
		const repository = id.parse(repositoryId);
		const data = scanResult.parse(scan);
		return this.#write(() => applyScan(this.#db, repository, data, Date.now()));
	}

	recordScanError(repositoryId: string, message: string): boolean {
		const repository = id.parse(repositoryId);
		const text = z.string().min(1).max(1000).parse(message);
		return this.#write(() => recordScanError(this.#db, repository, text, Date.now()));
	}
}
