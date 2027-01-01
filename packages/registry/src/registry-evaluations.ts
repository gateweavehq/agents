import {
	canonicalGitHubId,
	type EvaluationExpectationStatus,
	evaluationRuntimePolicy,
	registryRowId as id,
	type ProviderRefusal,
	runStartingRevision,
} from "@gateweave/agents-model";
import { matching, pipe, string, zodParse } from "@gateweave/agents-model/schema";
import { eq } from "drizzle-orm";
import * as v from "valibot";
import { earlierPress, STILL_STARTING, startCaseConversation } from "./conversations";
import * as schema from "./db/schema";
import {
	evaluationEditRevision,
	evaluationExpectationTarget,
	evaluationInstallationBinding,
	evaluationOutcomeTarget,
	runEvaluationExpectation,
	sameEvaluationInstallation,
	writeEvaluationExpectation,
} from "./evaluation-expectation";
import { getEvaluationSetup } from "./evaluation-setup";
import { requestId } from "./inline-checks";
import type { ReviewContinuationRepositoryBinding } from "./review-continuation-consent";
import {
	type CaseRun,
	getEvaluationDraft,
	getRunStartingRevision,
	listCaseRuns,
	recordRunStartingRevision,
	removeEvaluationDraft,
	saveEvaluationDraft,
} from "./runs";
import {
	caseMessage,
	getSavedCase,
	listCasesNotRun,
	type SavedCase,
	setCaseMessage,
} from "./saved-cases";
import type { Db } from "./state";
import { refused } from "./turn-refusals";

const observedOutcomeHash = pipe(string(), matching(/^[0-9a-f]{64}$/));

/** The hash an evaluation run reports, for the test that reads it as zod did. */
export const observedOutcomeHashForTest = observedOutcomeHash;

type Write = <T>(fn: () => T) => T;
type Moving = () => boolean;
type Forgotten = () => boolean;
type LiveGitHubRepositoryOf = (externalId: string) => string | undefined;
type ConnectedGitHubRepository = (
	repositoryId: string,
) => ReviewContinuationRepositoryBinding | null;

/** The evaluation RPC area of one registry: drafts, expectations, outcome checks and revisions. */
export class RegistryEvaluations {
	readonly #db: Db;
	readonly #write: Write;
	readonly #moving: Moving;
	readonly #forgotten: Forgotten;
	readonly #liveRepositoryOf: LiveGitHubRepositoryOf;
	readonly #connectedGitHubRepository: ConnectedGitHubRepository;

	constructor({
		db,
		write,
		moving,
		forgotten,
		liveRepositoryOf,
		connectedGitHubRepository,
	}: {
		db: Db;
		write: Write;
		moving: Moving;
		forgotten: Forgotten;
		liveRepositoryOf: LiveGitHubRepositoryOf;
		connectedGitHubRepository: ConnectedGitHubRepository;
	}) {
		this.#db = db;
		this.#write = write;
		this.#moving = moving;
		this.#forgotten = forgotten;
		this.#liveRepositoryOf = liveRepositoryOf;
		this.#connectedGitHubRepository = connectedGitHubRepository;
	}

	getEvaluationDraft(runId: string) {
		const run = zodParse(id, runId);
		if (this.#forgotten()) return null;
		return getEvaluationDraft(this.#db, run);
	}

	getEvaluationSetup(runId: string) {
		const run = zodParse(id, runId);
		if (this.#moving() || this.#forgotten()) return null;
		return getEvaluationSetup(this.#db, run);
	}

	getEvaluationDefinition(runId: string) {
		const run = zodParse(id, runId);
		if (this.#moving() || this.#forgotten()) return null;
		const setup = getEvaluationSetup(this.#db, run);
		if (!setup) return null;
		const target = evaluationExpectationTarget(this.#db, run, setup);
		const expectation: EvaluationExpectationStatus | null = target && {
			configured: target.configured,
			editRevision: this.#evaluationExpectationSource(run, target)?.editRevision ?? null,
		};
		return {
			setup,
			expectation,
		};
	}

	getEvaluationExpectationSource(runId: string, editRevision: string) {
		const run = zodParse(id, runId);
		const edit = zodParse(evaluationEditRevision, editRevision);
		if (this.#moving() || this.#forgotten()) return null;
		const source = this.#evaluationExpectationSource(run);
		return source?.editRevision === edit ? source : null;
	}

	/**
	 * The server-side target for one read-only outcome check. Its path is for the app's server only;
	 * expectation hashes never leave the registry through this method.
	 */
	getEvaluationOutcomeTarget(runId: string, editRevision: string) {
		const run = zodParse(id, runId);
		const edit = zodParse(evaluationEditRevision, editRevision);
		if (this.#moving() || this.#forgotten()) return null;
		const outcome = evaluationOutcomeTarget(this.#db, run);
		const source = this.#evaluationExpectationSource(run, outcome);
		if (!outcome || !source || source.editRevision !== edit) return null;
		const { expectation, ...target } = outcome;
		return {
			...target,
			owner: source.owner,
			name: source.name,
			installationId: source.installationId,
			connection: source.connection,
			epoch: source.epoch,
			path: expectation.path,
		};
	}

	checkEvaluationOutcomeBinding(runId: string, editRevision: string, binding: unknown): boolean {
		const run = zodParse(id, runId);
		const edit = zodParse(evaluationEditRevision, editRevision);
		const installation = zodParse(evaluationInstallationBinding, binding);
		if (this.#moving() || this.#forgotten()) {
			return false;
		}
		const outcome = evaluationOutcomeTarget(this.#db, run);
		const source = this.#evaluationExpectationSource(run, outcome);
		return (
			outcome !== null &&
			source !== null &&
			source !== undefined &&
			source.editRevision === edit &&
			sameEvaluationInstallation(source, installation)
		);
	}

	checkEvaluationOutcome(
		runId: string,
		editRevision: string,
		binding: unknown,
		observedHash: unknown,
	): "pass" | "fail" | "stale" {
		const run = zodParse(id, runId);
		const edit = zodParse(evaluationEditRevision, editRevision);
		const installation = zodParse(evaluationInstallationBinding, binding);
		const observed = zodParse(observedOutcomeHash, observedHash);
		if (this.#moving() || this.#forgotten()) {
			return "stale";
		}
		const outcome = evaluationOutcomeTarget(this.#db, run);
		const source = this.#evaluationExpectationSource(run, outcome);
		if (
			!outcome ||
			!source ||
			source.editRevision !== edit ||
			!sameEvaluationInstallation(source, installation)
		)
			return "stale";
		return outcome.expectation.expectedHash === observed ? "pass" : "fail";
	}

	checkEvaluationInstallation(externalId: string, binding: unknown): boolean {
		const external = zodParse(canonicalGitHubId, externalId);
		const expected = zodParse(evaluationInstallationBinding, binding);
		if (this.#forgotten()) return false;
		const row = this.#liveRepositoryOf(external);
		return (
			row !== undefined &&
			sameEvaluationInstallation(this.#connectedGitHubRepository(row), expected)
		);
	}

	setEvaluationExpectation(
		runId: string,
		editRevision: string,
		binding: unknown,
		expectation: unknown,
	) {
		const run = zodParse(id, runId);
		const edit = zodParse(evaluationEditRevision, editRevision);
		const installation = zodParse(evaluationInstallationBinding, binding);
		const data = zodParse(runEvaluationExpectation, expectation);
		return this.#write(() => {
			if (this.#moving()) return false;
			const source = this.#evaluationExpectationSource(run);
			if (
				!source ||
				source.editRevision !== edit ||
				!sameEvaluationInstallation(source, installation) ||
				source.repositoryId !== data.repositoryId ||
				source.commit !== data.commit ||
				source.setupDigest !== data.setupDigest
			)
				return false;
			writeEvaluationExpectation(this.#db, run, data);
			return true;
		});
	}

	#evaluationExpectationSource(
		runId: string,
		target = evaluationExpectationTarget(this.#db, runId),
	) {
		if (!target) return null;
		const repositoryId = this.#liveRepositoryOf(target.repositoryId);
		if (!repositoryId) return null;
		const binding = this.#connectedGitHubRepository(repositoryId);
		if (!binding) return null;
		const repository = this.#db
			.select({
				owner: schema.repositories.owner,
				name: schema.repositories.name,
			})
			.from(schema.repositories)
			.where(eq(schema.repositories.id, repositoryId))
			.get();
		return (
			repository && {
				...target,
				...repository,
				installationId: binding.installationId,
				connection: binding.connection,
				epoch: binding.epoch,
			}
		);
	}

	/**
	 * Starts a conversation that runs a saved case again, at the commit the case started from and
	 * with its agent as it is now. An owner or admin (`admin`) starts one, by hand. The message is
	 * theirs to write: nothing of the case's conversation is copied.
	 */
	startCaseRun(
		runId: string,
		member: string,
		admin: boolean,
		pressKey?: string,
	): { conversationId: string; runId?: string } | ProviderRefusal {
		const run = zodParse(id, runId);
		const by = zodParse(id, member);
		if (admin !== true) return refused("Only an owner or admin can run a case");
		const press = pressKey === undefined ? undefined : zodParse(requestId, pressKey);
		return this.#write(() => {
			if (this.#moving() || this.#forgotten())
				return refused("This workspace cannot run cases now");
			const earlier = press && earlierPress(this.#db, by, press, Date.now());
			if (earlier === "starting") return refused(STILL_STARTING);
			if (earlier) return earlier;
			if (getEvaluationSetup(this.#db, run)?.status !== "pinnable") {
				return refused("This case cannot be run: its commit and setup are not both pinned");
			}
			const source = this.#db
				.select({ agentId: schema.runs.agentId })
				.from(schema.runs)
				.where(eq(schema.runs.id, run))
				.get();
			const started =
				source &&
				startCaseConversation(
					this.#db,
					{ id: run, agentId: source.agentId },
					by,
					Date.now(),
					press,
				);
			if (!started) return refused("The case's agent was removed, so nobody can run it");
			return { conversationId: started.id };
		});
	}

	listCaseRuns(runId: string): CaseRun[] {
		const run = zodParse(id, runId);
		if (this.#moving() || this.#forgotten()) return [];
		return listCaseRuns(this.#db, run);
	}

	getSavedCase(runId: string): SavedCase | null {
		const run = zodParse(id, runId);
		if (this.#moving() || this.#forgotten()) return null;
		return getSavedCase(this.#db, run);
	}

	setCaseMessage(runId: string, message: string): boolean {
		const run = zodParse(id, runId);
		const text = v.parse(caseMessage, message);
		return this.#write(() => {
			if (this.#moving() || this.#forgotten()) return false;
			return setCaseMessage(this.#db, run, text);
		});
	}

	listCasesNotRun(agentId: string) {
		const agent = zodParse(id, agentId);
		if (this.#moving() || this.#forgotten()) return [];
		return listCasesNotRun(this.#db, agent);
	}

	saveEvaluationDraft(runId: string) {
		const run = zodParse(id, runId);
		return this.#write(() => saveEvaluationDraft(this.#db, run, Date.now()));
	}

	removeEvaluationDraft(runId: string): void {
		const run = zodParse(id, runId);
		this.#write(() => removeEvaluationDraft(this.#db, run));
	}

	getRunStartingRevision(runId: string) {
		const run = zodParse(id, runId);
		if (this.#moving() || this.#forgotten()) return null;
		return getRunStartingRevision(this.#db, run);
	}

	recordRunStartingRevision(runId: string, revision: unknown, runtimePolicy?: unknown): void {
		const run = zodParse(id, runId);
		const start = zodParse(runStartingRevision, revision);
		const policy = v.safeParse(evaluationRuntimePolicy, runtimePolicy);
		this.#write(() =>
			recordRunStartingRevision(this.#db, run, start, policy.success ? policy.output : undefined),
		);
	}
}
