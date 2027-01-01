import {
	registryRowId as id,
	type KeyedProvider,
	type ProviderRefusal,
	providerMissing,
	WIKI_MAX_PAGES,
	WIKI_PAGE_NUMBER,
	WIKI_STEERING_PATH,
	type WikiDetail,
	type WikiEntry,
	type WikiPage,
	type WikiStartInput,
	wikiStartInput,
} from "@gateweave/agents-model";
import {
	integer,
	matching,
	maxLength,
	maxValue,
	minLength,
	minValue,
	pipe,
	string,
	zodParse,
} from "@gateweave/agents-model/schema";
import type * as schema from "./db/schema";
import { sealedKeyOf } from "./providers";
import { type RepositorySource, readTexts } from "./scanner";
import type { Db } from "./state";
import { refused } from "./turn-refusals";
import {
	failWikiGeneration,
	finishWikiGeneration,
	listWikiEntries,
	recordWikiCommit,
	repositoryNamed,
	saveWikiPage,
	saveWikiPlan,
	startWikiGeneration,
	stopWikiGeneration,
	underwayGeneration,
	WIKI_DOC_LENGTH,
	WIKI_DOCS_BUDGET,
	WIKI_GONE,
	type WikiEnv,
	type WikiPageContext,
	type WikiPageInput,
	type WikiParams,
	type WikiPlanContext,
	type WikiPlanInput,
	type WikiUsage,
	wikiDetail,
	wikiDocs,
	wikiListing,
	wikiPage,
	wikiPageInput,
	wikiPagesOf,
	wikiPageToWrite,
	wikiPlanInput,
	wikiUsage,
} from "./wiki";

const pageNumber = pipe(string(), matching(WIKI_PAGE_NUMBER));
const repositoryFullName = pipe(string(), minLength(3), maxLength(300));
const pagePosition = pipe(integer(), minValue(0), maxValue(WIKI_MAX_PAGES));
const failure = pipe(string(), maxLength(2000));

/** What callers hand the wikis, for the test that reads it as zod did. */
export const wikiReaders = {
	pageNumber,
	repositoryFullName,
	pagePosition,
	failure,
	wikiPlanInput,
	wikiPageInput,
	wikiUsage,
};

type Write = <T>(fn: () => T) => T;
type SourceOf = (
	repository: schema.RepositoryRow,
) => Promise<RepositorySource | { unavailable: string }>;
type OpenKey = (
	provider: KeyedProvider,
) => Promise<{ key: string; sealed: string } | ProviderRefusal>;

/** Why the model-key cap refuses a wiki by this provider's model, or null. */
type CapRefusal = (provider: KeyedProvider, model: string) => ProviderRefusal | null;

/** The repository-wiki RPC area of one registry: reads, workflow hand-offs and writes. */
export class RegistryWikis {
	readonly #db: Db;
	readonly #write: Write;
	readonly #env: () => WikiEnv;
	readonly #workspaceId: string;
	readonly #sourceOf: SourceOf;
	readonly #openKey: OpenKey;
	readonly #capRefusal: CapRefusal;
	readonly #costed: (startedAt: number) => void;

	constructor({
		db,
		write,
		env,
		workspaceId,
		sourceOf,
		openKey,
		capRefusal,
		costed,
	}: {
		db: Db;
		write: Write;
		env: () => WikiEnv;
		workspaceId: string;
		sourceOf: SourceOf;
		openKey: OpenKey;
		capRefusal: CapRefusal;
		/** A step of a wiki started then has added to what the model keys spent. */
		costed: (startedAt: number) => void;
	}) {
		this.#db = db;
		this.#write = write;
		this.#env = env;
		this.#workspaceId = workspaceId;
		this.#sourceOf = sourceOf;
		this.#openKey = openKey;
		this.#capRefusal = capRefusal;
		this.#costed = costed;
	}

	list(): WikiEntry[] {
		return listWikiEntries(this.#db, Date.now());
	}

	get(repositoryId: string): WikiDetail | null {
		return wikiDetail(this.#db, zodParse(id, repositoryId), Date.now());
	}

	getPage(repositoryId: string, number: string): WikiPage | null {
		const page = zodParse(pageNumber, number);
		return wikiPage(this.#db, zodParse(id, repositoryId), page);
	}

	/** Every page of the wiki in reading order, with the repository's name as its host spells it. */
	read(repositoryId: string): { repoName: string; pages: WikiPage[] } | null {
		const detail = wikiDetail(this.#db, zodParse(id, repositoryId), Date.now());
		const pages = detail ? wikiPagesOf(this.#db, detail.repositoryId) : null;
		if (!detail || !pages) return null;
		return { repoName: `${detail.owner}/${detail.name}`, pages };
	}

	/** The id of the live repository named `owner/name`, ignoring case, as DeepWiki names one. */
	repositoryNamed(fullName: string): string | null {
		return repositoryNamed(this.#db, zodParse(repositoryFullName, fullName));
	}

	/**
	 * Has the repository's wiki written, by the provider's model the member chose, with the
	 * workspace's key. Returns the generation's id, or why it cannot start.
	 */
	async start(
		repositoryId: string,
		input: WikiStartInput,
		startedBy: string,
	): Promise<{ generation: string } | ProviderRefusal> {
		const repository = zodParse(id, repositoryId);
		const choice = zodParse(wikiStartInput, input);
		const member = zodParse(id, startedBy);
		const workflows = this.#env().WIKI;
		if (!workflows) {
			return refused(
				"This server cannot write wikis: its Worker has no WIKI workflow. Whoever runs it can deploy the current wrangler.jsonc.",
			);
		}
		if (sealedKeyOf(this.#db, choice.provider) === null) {
			return refused(
				`${providerMissing(choice.provider)}, so it cannot write the wiki. An owner or admin can add one in Settings.`,
			);
		}
		const capped = this.#capRefusal(choice.provider, choice.model);
		if (capped) return capped;
		const started = this.#write(() =>
			startWikiGeneration(this.#db, repository, choice, member, Date.now()),
		);
		if ("refused" in started) return refused(started.refused);
		const params: WikiParams = {
			workspaceId: this.#workspaceId,
			generation: started.generation,
		};
		try {
			await workflows.create({ id: started.generation, params });
		} catch (error) {
			console.error("registry: the wiki's workflow did not start", {
				error: error instanceof Error ? error.message : String(error),
			});
			this.#write(() =>
				failWikiGeneration(this.#db, started.generation, "It could not start", Date.now()),
			);
			return refused("The wiki could not start just now. Try again shortly.");
		}
		return started;
	}

	/**
	 * Reads what planning needs, for `WikiWorkflow` alone: the repository's files at the head of its
	 * default branch, the docs worth reading first, `.devin/wiki.json`, and the workspace's key,
	 * opened, which the workflow keeps in memory for the step. A plan already saved, by a try of the
	 * step whose answer was lost, comes back as its number of pages, so it is not asked for again.
	 */
	async planContext(
		generationId: string,
	): Promise<WikiPlanContext | { planned: number } | ProviderRefusal> {
		const generation = zodParse(id, generationId);
		const underway = underwayGeneration(this.#db, generation);
		if (underway?.generation.status === "writing") {
			return { planned: underway.generation.pagesTotal };
		}
		if (underway?.generation.status !== "planning") return refused(WIKI_GONE);
		const { repository } = underway;
		const source = await this.#sourceOf(repository);
		if ("unavailable" in source) return refused(source.unavailable);
		const head = await source.head();
		const { files, truncated: treeTruncated } = await source.files(head.tree);
		const { listing, truncated } = wikiListing(files);
		const steeringFile = files.find((file) => file.path === WIKI_STEERING_PATH && !file.symlink);
		const docs = wikiDocs(files);
		const texts = await readTexts(this.#db, source, steeringFile ? [steeringFile, ...docs] : docs);
		const steering = steeringFile ? (texts.get(steeringFile.blob) ?? null) : null;
		let budget = WIKI_DOCS_BUDGET;
		const read: { path: string; text: string }[] = [];
		for (const doc of docs) {
			const text = texts.get(doc.blob);
			if (typeof text !== "string" || budget <= 0) continue;
			read.push({ path: doc.path, text: text.slice(0, Math.min(budget, WIKI_DOC_LENGTH)) });
			budget -= Math.min(text.length, WIKI_DOC_LENGTH);
		}
		const recorded = this.#write(() =>
			recordWikiCommit(this.#db, generation, { commit: head.commit, tree: head.tree }, Date.now()),
		);
		if (!recorded) return refused(WIKI_GONE);
		const model = await this.#wikiModel(underway.generation);
		if ("status" in model) return model;
		// Last, with no wait after it: what others spend meanwhile counts.
		const capped = this.#stopAtCap(underway.generation);
		if (capped) return capped;
		return {
			repository: { owner: repository.owner, name: repository.name },
			commit: head.commit,
			listing,
			truncated: truncated || treeTruncated,
			docs: read,
			steering,
			model,
		};
	}

	/** Keeps the plan `WikiWorkflow` made, for it alone. Returns how many pages there are. */
	async savePlan(
		generationId: string,
		plan: WikiPlanInput,
		usage: WikiUsage,
	): Promise<number | ProviderRefusal> {
		const generation = zodParse(id, generationId);
		const data = zodParse(wikiPlanInput, plan);
		const spent = zodParse(wikiUsage, usage);
		const underway = underwayGeneration(this.#db, generation);
		if (!underway?.generation.tree) return refused(WIKI_GONE);
		const source = await this.#sourceOf(underway.repository);
		if ("unavailable" in source) return refused(source.unavailable);
		const { files } = await source.files(underway.generation.tree);
		const byPath = new Map(files.map((file) => [file.path, file]));
		const pages = this.#write(() =>
			saveWikiPlan(this.#db, generation, data, byPath, spent, Date.now()),
		);
		if (pages === null) return refused(WIKI_GONE);
		this.#costed(underway.generation.startedAt);
		return pages;
	}

	/**
	 * Reads what writing one page needs, for `WikiWorkflow` alone: the page, the wiki's outline, its
	 * files' text at the generation's commit, and the workspace's key, opened.
	 */
	async pageContext(
		generationId: string,
		position: number,
	): Promise<WikiPageContext | ProviderRefusal> {
		const generation = zodParse(id, generationId);
		const at = zodParse(pagePosition, position);
		const underway = underwayGeneration(this.#db, generation);
		if (!underway?.generation.commit || underway.generation.status !== "writing") {
			return refused(WIKI_GONE);
		}
		const found = wikiPageToWrite(this.#db, generation, at);
		if (!found) return refused(WIKI_GONE);
		const { page, outline } = found;
		const source = await this.#sourceOf(underway.repository);
		if ("unavailable" in source) return refused(source.unavailable);
		const texts = await readTexts(
			this.#db,
			source,
			page.files.map((file) => ({ ...file, symlink: false })),
		);
		const model = await this.#wikiModel(underway.generation);
		if ("status" in model) return model;
		// Last, with no wait after it: what others spend meanwhile counts.
		const capped = this.#stopAtCap(underway.generation);
		if (capped) return capped;
		const { repository } = underway;
		return {
			repository: { owner: repository.owner, name: repository.name },
			commit: underway.generation.commit,
			page: { number: page.number, title: page.title, purpose: page.purpose, notes: page.notes },
			outline,
			notes: underway.generation.notes,
			files: page.files.map((file) => ({ path: file.path, text: texts.get(file.blob) ?? null })),
			model,
		};
	}

	/** Keeps a page `WikiWorkflow` wrote, for it alone. False when the wiki is no longer written. */
	savePage(generationId: string, position: number, page: WikiPageInput, usage: WikiUsage): boolean {
		const generation = zodParse(id, generationId);
		const at = zodParse(pagePosition, position);
		const data = zodParse(wikiPageInput, page);
		const spent = zodParse(wikiUsage, usage);
		const startedAt = underwayGeneration(this.#db, generation)?.generation.startedAt;
		const saved = this.#write(() =>
			saveWikiPage(this.#db, generation, at, data, spent, Date.now()),
		);
		if (saved && startedAt !== undefined) this.#costed(startedAt);
		return saved;
	}

	/** Makes the finished wiki the one people read, for `WikiWorkflow` alone. */
	finish(generationId: string): boolean {
		const generation = zodParse(id, generationId);
		return this.#write(() => finishWikiGeneration(this.#db, generation, Date.now()));
	}

	/** Records why the wiki was not written, for `WikiWorkflow` alone. */
	fail(generationId: string, message: string): boolean {
		const generation = zodParse(id, generationId);
		const why = zodParse(failure, message);
		return this.#write(() => failWikiGeneration(this.#db, generation, why, Date.now()));
	}

	/** Stops a generation before a model request the model-key cap does not allow. */
	#stopAtCap(generation: schema.WikiGenerationRow): ProviderRefusal | null {
		const capped = this.#capRefusal(generation.provider, generation.model);
		if (capped) {
			this.#write(() => stopWikiGeneration(this.#db, generation.id, capped.message, Date.now()));
		}
		return capped;
	}

	/** The generation's provider, model and the workspace's key for it, opened. */
	async #wikiModel(
		generation: schema.WikiGenerationRow,
	): Promise<WikiPlanContext["model"] | ProviderRefusal> {
		const opened = await this.#openKey(generation.provider);
		if ("status" in opened) return opened;
		return { provider: generation.provider, model: generation.model, key: opened.key };
	}
}
