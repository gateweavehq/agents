import { type ApplyOutcome, type ApplyRefusal, registryRowId as id } from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import {
	ApplyError,
	type Prepared,
	prepareApplication,
	type RepositoryWriter,
	runApplication,
	saveApplication,
} from "./apply";
import { setupLink } from "./inline-checks";
import { type Db, toApplication } from "./state";

type Write = <T>(fn: () => T) => T;
type ScheduleAlarm = () => Promise<void>;
type WriterFor = (
	repository: Prepared["repository"],
) =>
	| RepositoryWriter
	| { unavailable: string }
	| Promise<RepositoryWriter | { unavailable: string }>;

/** The setup-application RPC area of one registry. */
export class RegistrySetupApplications {
	readonly #db: Db;
	readonly #write: Write;
	readonly #scheduleAlarm: ScheduleAlarm;
	readonly #writerFor: WriterFor;
	/** Setups being applied, by repository and setup, so one is not applied twice at once. */
	readonly #applying = new Set<string>();

	constructor({
		db,
		write,
		scheduleAlarm,
		writerFor,
	}: {
		db: Db;
		write: Write;
		scheduleAlarm: ScheduleAlarm;
		writerFor: WriterFor;
	}) {
		this.#db = db;
		this.#write = write;
		this.#scheduleAlarm = scheduleAlarm;
		this.#writerFor = writerFor;
	}

	/**
	 * Opens a pull request that writes the setup into the repository, or gives the one still open
	 * a new commit. `setupUrl` links the pull request back to the setup's page.
	 */
	async applySetup(
		setupId: string,
		repositoryId: string,
		setupUrl?: string,
	): Promise<ApplyOutcome | ApplyRefusal> {
		const setup = zodParse(id, setupId);
		const repository = zodParse(id, repositoryId);
		const link = zodParse(setupLink, setupUrl) ?? null;
		const key = `${repository}:${setup}`;
		if (this.#applying.has(key)) {
			return { status: "refused", message: "This setup is already being applied there" };
		}
		this.#applying.add(key);
		try {
			const prepared = prepareApplication(this.#db, setup, repository);
			const writer = await this.#writerFor(prepared.repository);
			if ("unavailable" in writer) throw new ApplyError(writer.unavailable);
			const ran = await runApplication(this.#db, writer, prepared, link, (saved) =>
				this.#write(() => saveApplication(this.#db, saved, Date.now())),
			);
			return ran.application === null
				? ran
				: { ...ran, application: toApplication(ran.application) };
		} catch (error) {
			if (error instanceof ApplyError) return { status: "refused", message: error.message };
			throw error;
		} finally {
			this.#applying.delete(key);
			// Finding an old pull request merged queued a scan of the repository, even if applying
			// was refused after that.
			await this.#scheduleAlarm();
		}
	}
}
