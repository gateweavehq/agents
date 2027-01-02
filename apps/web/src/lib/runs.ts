/**
 * Runs of agents run by Gateweave: one per turn of a conversation, with what it used, and one per
 * turn a team's edge led to, under the run that took the edge. Owners and admins see every run in
 * the workspace, since they answer for what it spends; members see the runs they started. A run's
 * trace is timing and usage, never the conversation's words, so whoever sees the run sees its
 * trace, while the conversation lasts.
 *
 * A trigger's delivery starts a run that no member did, in a conversation nobody opens in Chat, so
 * owners and admins read its words on the run instead.
 */
import {
	type EvaluationDraft,
	type EvaluationExpectationStatus,
	type EvaluationSetupPreview,
	RELEASE_SCRIPT_PROVIDER,
	RUNS_PER_PAGE,
	type Run,
	type RunSpan,
	runCursor,
	type TotaledRun,
	triggerOf,
} from "@gateweave/agents-model";
import {
	boolean,
	integer,
	matching,
	maxLength,
	maxValue,
	minLength,
	minValue,
	object,
	pipe,
	strictObject,
	string,
	uuid,
} from "@gateweave/agents-model/schema";
import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";
import { rowId, rowOf, workspaceSlug, zodShapedValidator } from "#/lib/validator";
import { MAX_EVALUATION_FILE_BYTES } from "./evaluation-file";

/** A page of the Runs list: the workspace, and the run it starts after. */
export const runsPageInput = object({ slug: workspaceSlug, before: v.optional(runCursor) });

/** A workspace and one of its runs. */
export const runRowInput = rowOf("runId");

/** The edit of an evaluation draft that a change answers, so two edits never cross. */
const editRevision = pipe(string(), matching(/^[0-9a-f]{32}$/));

export const runDraftInput = strictObject({ slug: workspaceSlug, runId: rowId, saved: boolean() });
export const runExpectationInput = strictObject({
	slug: workspaceSlug,
	runId: rowId,
	editRevision,
	path: pipe(string(), minLength(1), maxLength(4096)),
	expected: pipe(string(), maxLength(MAX_EVALUATION_FILE_BYTES)),
});
export const runVerifyInput = strictObject({ slug: workspaceSlug, runId: rowId, editRevision });
/** The message a saved case is run again with, as much as the registry keeps. */
export const caseMessageInput = strictObject({
	slug: workspaceSlug,
	runId: rowId,
	message: pipe(string(), minLength(1), maxLength(10_000)),
});
export const caseRunInput = strictObject({
	slug: workspaceSlug,
	runId: rowId,
	pressKey: v.optional(uuid()),
});
export const casesNotRunInput = rowOf("agentId");
export const runReplayInput = object({
	slug: workspaceSlug,
	runId: rowId,
	step: pipe(integer(), minValue(0), maxValue(1000)),
	pressKey: v.optional(uuid()),
});

/** A saved case, as its run's page shows it to owners and admins. */
export interface SavedCase {
	message: string | null;
	runs: {
		runId: string;
		status: Run["status"];
		startedAt: number;
		error: string | null;
		currentSetup: boolean;
	}[];
}

/** What a reply's run used, for the line under it in Chat. */
export interface RunSummary {
	steps: number;
	inputTokens: number;
	outputTokens: number;
	cost: number | null;
	status: Run["status"];
}

/** A run, with its total and the name of the member or the trigger that started it. */
export interface RunEntry extends TotaledRun {
	startedByName: string;
}

/** What a member who left is called on the runs they started. */
const FORMER_MEMBER = "A former member";

/** What a trigger is called on its runs once it was deleted. */
const DELETED_TRIGGER = "A deleted trigger";

async function viewerOf(slug: string) {
	const { currentMember } = await import("#/server/access");
	const member = await currentMember(slug);
	if (!member) return null;
	const [{ isAdmin }, { registryFor }, { db }, { memberNames }] = await Promise.all([
		import("#/lib/roles"),
		import("#/server/registry"),
		import("#/server/auth"),
		import("#/server/workspaces"),
	]);
	const { workspaceId, role } = member.membership;
	return {
		userId: member.user.id,
		workspaceId,
		workspace: member.membership,
		everyone: isAdmin(role),
		registry: registryFor(member.membership),
		names: () => memberNames(db, workspaceId),
	};
}

function named(run: TotaledRun, names: Map<string, string>): RunEntry {
	if (run.flowName !== undefined) return { ...run, startedByName: `${run.flowName} (flow)` };
	if (triggerOf(run.startedBy) !== null) {
		const name = run.triggerName === null ? DELETED_TRIGGER : `${run.triggerName} (trigger)`;
		return { ...run, startedByName: name };
	}
	return { ...run, startedByName: names.get(run.startedBy) ?? FORMER_MEMBER };
}

/**
 * The latest runs people's messages started that the caller may see, a page at a time after
 * `before`, each with the total of the runs it led to.
 */
export const getRuns = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(runsPageInput))
	.handler(
		async ({ data }): Promise<{ runs: RunEntry[]; everyone: boolean; more: boolean } | null> => {
			const viewer = await viewerOf(data.slug);
			if (!viewer) return null;
			const [runs, names] = await Promise.all([
				viewer.registry.listRuns({
					startedBy: viewer.everyone ? undefined : viewer.userId,
					before: data.before,
				}),
				viewer.names(),
			]);
			return {
				runs: runs.map((run) => named(run, names)),
				everyone: viewer.everyone,
				more: runs.length === RUNS_PER_PAGE,
			};
		},
	);

/**
 * One run with its trace and the runs it called over its team's edges, or null when the caller may
 * not see it. The trace is null once its conversation is deleted. `conversation` is set when the
 * caller can open the conversation, which a nested run has none of: it ran in a conversation of
 * its own, reached only by its caller's. `transcript` is the conversation of a trigger's run, which
 * nobody opens in Chat, as the JSON of its messages, since what their tools took and gave back can
 * be anything; null for any other run, and once the conversation is deleted.
 */
export const getRun = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(runRowInput))
	.handler(
		async ({
			data,
		}): Promise<{
			run: RunEntry;
			trace: RunSpan[] | null;
			nested: RunEntry[];
			conversation: string | null;
			transcript: string | null;
			replayable: boolean;
			replays: RunEntry[];
			evaluationDraft?: EvaluationDraft | null;
			evaluationSetup?: EvaluationSetupPreview;
			evaluationExpectation?: EvaluationExpectationStatus;
			savedCase?: SavedCase;
		} | null> => {
			const viewer = await viewerOf(data.slug);
			if (!viewer) return null;
			const run = await viewer.registry.getRun(data.runId);
			if (!run || (!viewer.everyone && run.startedBy !== viewer.userId)) return null;
			const { demoEnabled } = await import("#/server/demo/mode");
			const canManageDraft = viewer.everyone && !demoEnabled();
			const { conversationId } = run;
			const conversation =
				conversationId === null ? null : await conversationOf(viewer.workspace, conversationId);
			const triggered = run.triggerId !== null && run.parentRunId === null;
			const [names, trace, nested, transcript, replays, evaluationDraft, evaluationDefinition] =
				await Promise.all([
					viewer.names(),
					conversation?.runTrace(run.id) ?? null,
					// Only a team's turns call others.
					run.teamPath === null ? [] : viewer.registry.listNestedRuns(run.id),
					triggered ? (conversation?.transcript() ?? null) : null,
					viewer.registry.listReplays(run.id),
					canManageDraft ? viewer.registry.getEvaluationDraft(run.id) : undefined,
					canManageDraft ? viewer.registry.getEvaluationDefinition(run.id) : undefined,
				]);
			const savedCase = evaluationDraft ? await viewer.registry.getSavedCase(run.id) : null;
			return {
				run: named(run, names),
				...(savedCase ? { savedCase } : {}),
				trace,
				nested: nested.map((each) => named(each, names)),
				conversation:
					run.startedBy === viewer.userId && run.parentRunId === null ? conversationId : null,
				transcript,
				...(canManageDraft ? { evaluationDraft: evaluationDraft ?? null } : {}),
				...(evaluationDraft && evaluationDefinition
					? { evaluationSetup: evaluationDefinition.setup }
					: {}),
				...(evaluationDraft && evaluationDefinition?.expectation
					? { evaluationExpectation: evaluationDefinition.expectation }
					: {}),
				// The registry decides again; this only says whether to offer it.
				replayable:
					conversation !== null &&
					run.provider !== RELEASE_SCRIPT_PROVIDER &&
					run.parentRunId === null &&
					run.status !== "running" &&
					(run.startedBy === viewer.userId || (viewer.everyone && triggered)),
				replays: replays
					.filter((each) => viewer.everyone || each.startedBy === viewer.userId)
					.map((each) => named(each, names)),
			};
		},
	);

export const setRunEvaluationDraft = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(runDraftInput))
	.handler(async ({ data }): Promise<EvaluationDraft | null> => {
		const viewer = await viewerOf(data.slug);
		if (!viewer) throw new Error("Workspace not found");
		if (!viewer.everyone) throw new Error("Only owners and admins can manage evaluation drafts");
		const { demoEnabled, OFF_IN_DEMO } = await import("#/server/demo/mode");
		if (demoEnabled()) throw new Error(OFF_IN_DEMO);
		if (!data.saved) {
			await viewer.registry.removeEvaluationDraft(data.runId);
			return null;
		}
		const draft = await viewer.registry.saveEvaluationDraft(data.runId);
		if (!draft) throw new Error("This run cannot be saved as an evaluation draft");
		return draft;
	});

export const setRunEvaluationExpectation = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(runExpectationInput))
	.handler(async ({ data }) => {
		const viewer = await viewerOf(data.slug);
		if (!viewer) throw new Error("Workspace not found");
		if (!viewer.everyone) throw new Error("Only owners and admins can configure an evaluation");
		const { demoEnabled, OFF_IN_DEMO } = await import("#/server/demo/mode");
		if (demoEnabled()) throw new Error(OFF_IN_DEMO);
		const { EVALUATION_DRAFT_STALE: stale, finalizeEvaluationExpectation } = await import(
			"#/server/evaluation-expectation-finalize"
		);
		const source = await viewer.registry.getEvaluationExpectationSource(
			data.runId,
			data.editRevision,
		);
		if (!source) throw new Error(stale);
		const { connectionToken, findInstallation, findInstallationMember } = await import(
			"#/server/github/installations"
		);
		const { isAdmin } = await import("./roles");
		const binding = {
			installationId: source.installationId,
			connection: source.connection,
			epoch: source.epoch,
		};
		const assertLinked = async () => {
			const linked = await findInstallation(binding.installationId);
			if (
				linked?.workspaceId !== viewer.workspaceId ||
				connectionToken(linked) !== binding.connection ||
				!(await viewer.registry.checkEvaluationInstallation(source.repositoryId, binding))
			) {
				throw new Error(stale);
			}
		};
		await assertLinked();
		const { evaluationEditInput, expectedEditHashes } = await import(
			"#/server/evaluation-expectation"
		);
		const input = evaluationEditInput(data.path, data.expected);
		const observed = input.bytes
			? await expectedEditHashes(source, data.path, input.bytes, assertLinked).then(
					(hashes) => ({ hashes }) as const,
					(failure: unknown) => ({ failure }) as const,
				)
			: input;
		return finalizeEvaluationExpectation({
			registry: viewer.registry,
			source,
			runId: data.runId,
			editRevision: data.editRevision,
			path: data.path,
			observed,
			assertAuthority: async () => {
				const member = await findInstallationMember(
					viewer.workspaceId,
					viewer.userId,
					binding.installationId,
				);
				if (!member) throw new Error("Workspace not found");
				if (!isAdmin(member.role))
					throw new Error("Only owners and admins can configure an evaluation");
				if (
					member.createdAt === null ||
					connectionToken({ ...member, createdAt: member.createdAt }) !== binding.connection
				) {
					throw new Error(stale);
				}
			},
		});
	});

export const verifyRunEvaluationOutcome = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(runVerifyInput))
	.handler(async ({ data }): Promise<{ status: "pass" | "fail" | "invalid" | "blocked" }> => {
		const viewer = await viewerOf(data.slug);
		if (!viewer) throw new Error("Workspace not found");
		if (!viewer.everyone) throw new Error("Only owners and admins can verify an evaluation");
		const { demoEnabled, OFF_IN_DEMO } = await import("#/server/demo/mode");
		if (demoEnabled()) throw new Error(OFF_IN_DEMO);
		const { EVALUATION_DRAFT_STALE: stale } = await import(
			"#/server/evaluation-expectation-finalize"
		);
		const target = await viewer.registry.getEvaluationOutcomeTarget(data.runId, data.editRevision);
		if (!target) throw new Error(stale);
		const { connectionToken, findInstallation, findInstallationMember } = await import(
			"#/server/github/installations"
		);
		const { isAdmin } = await import("./roles");
		const binding = {
			installationId: target.installationId,
			connection: target.connection,
			epoch: target.epoch,
		};
		const assertLinked = async () => {
			const linked = await findInstallation(binding.installationId);
			if (
				linked?.workspaceId !== viewer.workspaceId ||
				connectionToken(linked) !== binding.connection ||
				!(await viewer.registry.checkEvaluationInstallation(target.repositoryId, binding))
			) {
				throw new Error(stale);
			}
		};
		const assertAuthority = async () => {
			const member = await findInstallationMember(
				viewer.workspaceId,
				viewer.userId,
				binding.installationId,
			);
			if (!member) throw new Error("Workspace not found");
			if (!isAdmin(member.role)) throw new Error("Only owners and admins can verify an evaluation");
			if (
				member.createdAt === null ||
				connectionToken({ ...member, createdAt: member.createdAt }) !== binding.connection
			) {
				throw new Error(stale);
			}
		};
		await assertLinked();
		await assertAuthority();
		const { evaluationOutcomeFile } = await import("#/server/evaluation-outcome");
		const observed = await evaluationOutcomeFile(target, target.path, assertLinked);
		await assertAuthority();
		if (observed.status !== "ok") {
			const current = await viewer.registry.checkEvaluationOutcomeBinding(
				data.runId,
				data.editRevision,
				binding,
			);
			if (!current) throw new Error(stale);
			return { status: observed.status };
		}
		const outcome = await viewer.registry.checkEvaluationOutcome(
			data.runId,
			data.editRevision,
			binding,
			observed.observedHash,
		);
		if (outcome === "stale") throw new Error(stale);
		return { status: outcome };
	});

/**
 * What a reply's run used, for the line under it in Chat; null when the caller may not
 * see the run, as `getRun` decides.
 */
export const runSummary = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(runRowInput))
	.handler(async ({ data }): Promise<RunSummary | null> => {
		const viewer = await viewerOf(data.slug);
		if (!viewer) return null;
		const run = await viewer.registry.getRun(data.runId);
		if (!run || (!viewer.everyone && run.startedBy !== viewer.userId)) return null;
		return {
			steps: run.steps,
			inputTokens: run.inputTokens,
			outputTokens: run.outputTokens,
			cost: run.cost,
			status: run.status,
		};
	});

/**
 * Replays a run from its model request `step`: a new conversation of the caller's gets
 * the run's conversation up to that request, and the agent, as it is now, answers from there.
 * The registry decides who may: whoever started the run, and owners and admins a trigger's run.
 * Returns the new run, whose page links back to this one.
 */
export const replayRun = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(runReplayInput))
	.handler(async ({ data }): Promise<{ runId: string }> => {
		const viewer = await viewerOf(data.slug);
		if (!viewer) throw new Error("Workspace not found");
		const run = await viewer.registry.getRun(data.runId);
		if (!run || (!viewer.everyone && run.startedBy !== viewer.userId)) {
			throw new Error("Run not found");
		}
		if (run.conversationId === null) {
			throw new Error("Its conversation was deleted, so there is nothing to replay");
		}
		// Read the words first: a run from before replays kept its message makes no conversation.
		const original = await conversationOf(viewer.workspace, run.conversationId);
		const history = await original.replaySource(run.id, data.step);
		if (history === null) {
			throw new Error(
				"This run began before runs could be replayed, so its messages are not known",
			);
		}
		const started = await viewer.registry.replayRun(
			run.id,
			data.step,
			viewer.userId,
			viewer.everyone,
			data.pressKey,
		);
		if ("status" in started) throw new Error(started.message);
		// Pressed again before the first answer arrived: the run that press started.
		if (started.runId !== undefined) return { runId: started.runId };
		return beginRun(viewer, started.conversationId, history);
	});

/** The owner or admin who may run cases here. The public demo runs none. */
async function caseViewerOf(slug: string) {
	const viewer = await viewerOf(slug);
	if (!viewer) throw new Error("Workspace not found");
	const { demoEnabled } = await import("#/server/demo/mode");
	if (!viewer.everyone || demoEnabled()) throw new Error("Only an owner or admin can run a case");
	return viewer;
}

/** Writes what a saved case is run again with. Nothing of the case's conversation is copied. */
export const setCaseMessage = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(caseMessageInput))
	.handler(async ({ data }): Promise<void> => {
		const viewer = await caseViewerOf(data.slug);
		if (!(await viewer.registry.setCaseMessage(data.runId, data.message))) {
			throw new Error("This run is not a saved case");
		}
	});

/**
 * Runs a saved case again: a new conversation of the caller's gets the case's message, and the
 * agent answers at the case's commit with its setup of today. The registry admits the turn like
 * any other, and a refusal is thrown in its words.
 */
export const runCaseAgain = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(caseRunInput))
	.handler(async ({ data }): Promise<{ runId: string }> => {
		const viewer = await caseViewerOf(data.slug);
		const saved = await viewer.registry.getSavedCase(data.runId);
		if (!saved) throw new Error("This run is not a saved case");
		if (saved.message === null) {
			throw new Error("Write the message to run this case with first");
		}
		const started = await viewer.registry.startCaseRun(
			data.runId,
			viewer.userId,
			true,
			data.pressKey,
		);
		if ("status" in started) throw new Error(started.message);
		if (started.runId !== undefined) return { runId: started.runId };
		// The runtime's way to give an empty conversation its first message and take the turn
		// without anyone watching: here the history is the case's one message.
		return beginRun(
			viewer,
			started.conversationId,
			JSON.stringify([
				{
					id: crypto.randomUUID(),
					role: "user",
					parts: [{ type: "text", text: saved.message }],
				},
			]),
		);
	});

/** The agent's saved cases that have not run with its setup of today, for owners and admins. */
export const getCasesNotRun = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(casesNotRunInput))
	.handler(async ({ data }): Promise<{ runId: string; startedAt: number }[]> => {
		const viewer = await viewerOf(data.slug);
		if (!viewer?.everyone) return [];
		const { demoEnabled } = await import("#/server/demo/mode");
		return demoEnabled() ? [] : viewer.registry.listCasesNotRun(data.agentId);
	});

/**
 * Gives a conversation just opened for a replay or a case run its history and takes the turn. A
 * run that could not begin frees the press's key, so that pressing again tries afresh.
 */
async function beginRun(
	viewer: NonNullable<Awaited<ReturnType<typeof viewerOf>>>,
	conversationId: string,
	history: string,
): Promise<{ runId: string }> {
	try {
		const conversation = await conversationOf(viewer.workspace, conversationId);
		const outcome = await conversation.replayTurn(history);
		if (outcome.runId === null) {
			throw new Error("error" in outcome ? outcome.error : "It did not start");
		}
		return { runId: outcome.runId };
	} catch (error) {
		await viewer.registry.releasePress(conversationId, viewer.userId);
		throw error;
	}
}

async function conversationOf(
	workspace: { workspaceId: string; jurisdiction: string | null },
	conversationId: string,
) {
	const { conversationFor } = await import("#/server/registry");
	return conversationFor(workspace, conversationId);
}
