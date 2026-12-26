import { registryRowId as id, type ScanResult, scanResult } from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { flag, textUpTo } from "./inline-checks";
import { requestScans } from "./queue";
import { rowIds } from "./registry-keys";
import { applyScan, recordScanError, type ScanOutcome } from "./scans";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;
type ScheduleAlarm = () => Promise<void>;
type LiveRepositoryOf = (provider: string, externalId: string) => string | undefined;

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
		const repositories = zodParse(rowIds, repositoryIds);
		const forced = zodParse(flag, force);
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
		const repository = zodParse(id, repositoryId);
		const data = zodParse(scanResult, scan);
		return this.#write(() => applyScan(this.#db, repository, data, Date.now()));
	}

	recordScanError(repositoryId: string, message: string): boolean {
		const repository = zodParse(id, repositoryId);
		const text = zodParse(textUpTo(1000), message);
		return this.#write(() => recordScanError(this.#db, repository, text, Date.now()));
	}
}
