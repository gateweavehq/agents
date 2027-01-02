/**
 * Flows: steps that run one after another. Members see the flows and how their runs went; owners
 * and admins write, turn on and start them, since a flow spends the workspace's keys and sends its
 * secrets. An approval is answered by the role its step asks for. Nothing here answers unless the
 * deployment has flows turned on: each then finds nothing, as for a missing workspace.
 */
import type {
	DeletedFlow,
	Flow,
	FlowApproval,
	FlowEntry,
	FlowRun,
	FlowRunDetail,
	FlowStarts,
	FlowStep,
} from "@gateweave/agents-model";
import { FLOW_LIMITS, flowSave } from "@gateweave/agents-model";
import {
	boolean,
	maxLength,
	minLength,
	object,
	pipe,
	strictObject,
	string,
} from "@gateweave/agents-model/schema";
import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";
import type { FlowChoices } from "#/lib/flow-form";
import { rowId, rowOf, workspaceSlug, zodShapedValidator } from "#/lib/validator";

export const flowSaveFormInput = object({ slug: workspaceSlug, flow: flowSave });
export const flowSwitchInput = object({ slug: workspaceSlug, flowId: rowId, enabled: boolean() });
export const flowStartFormInput = object({
	slug: workspaceSlug,
	flowId: rowId,
	/** What the run is given, as JSON text. */
	input: v.optional(pipe(string(), maxLength(FLOW_LIMITS.input))),
	pressKey: pipe(string(), minLength(1), maxLength(64)),
});
export const flowAnswerInput = strictObject({
	slug: workspaceSlug,
	runId: rowId,
	stepId: pipe(string(), minLength(1), maxLength(40)),
	digest: pipe(string(), minLength(1), maxLength(64)),
	approve: boolean(),
});

/** A run as a list shows it, with who or what started it in words. */
export interface FlowRunEntry extends FlowRun {
	startedByName: string;
}

export interface FlowListEntry extends Omit<FlowEntry, "lastRun"> {
	lastRun: FlowRunEntry | null;
}

export interface FlowList {
	flows: FlowListEntry[];
	/** Deleted flows that ran: their runs can still be read. */
	deleted: DeletedFlow[];
}

/** What is left to see of a flow that was deleted. */
export interface DeletedFlowPage {
	deleted: DeletedFlow;
	runs: FlowRunEntry[];
}

export interface FlowPage {
	flow: Flow;
	starts: FlowStarts;
	/** Where a webhook flow's sender posts; null for a member, who does not manage it. */
	webhookUrl: string | null;
	runs: FlowRunEntry[];
	choices: FlowChoices;
}

/** An approval as the page shows it: the action as what it is, and whether the reader may answer. */
export interface FlowApprovalView
	extends Pick<FlowApproval, "stepId" | "digest" | "approver" | "state" | "expiresAt"> {
	action: { message: string; then: FlowStep[] };
	decidedByName: string | null;
	decidedAt: number | null;
	mayAnswer: boolean;
}

export interface FlowRunPage {
	run: Omit<FlowRunDetail, "input" | "startedBy"> & { startedByName: string };
	flowName: string;
	approvals: FlowApprovalView[];
	choices: FlowChoices;
	/**
	 * Whether the reader sees what the steps gave: owners, admins and whoever started the run do,
	 * as with an agent's run.
	 */
	everything: boolean;
	/** Whether the reader can open the agents' own runs. */
	agentRuns: boolean;
	/** Whether the reader may stop it, if it has not ended. */
	mayStop: boolean;
}

const NO_FLOW = "There is no such flow";

async function viewerOf(slug: string) {
	const [{ flowsOn }, { currentMember }] = await Promise.all([
		import("#/server/flows/switch"),
		import("#/server/access"),
	]);
	if (!flowsOn()) return null;
	const member = await currentMember(slug);
	if (!member) return null;
	const [{ isAdmin }, { registryFor }, { auditFor }] = await Promise.all([
		import("#/lib/roles"),
		import("#/server/registry"),
		import("#/server/audit"),
	]);
	return {
		member,
		userId: member.user.id,
		role: member.membership.role,
		workspace: member.membership,
		admin: isAdmin(member.membership.role),
		registry: registryFor(member.membership),
		audit: auditFor(member),
	};
}

type Viewer = NonNullable<Awaited<ReturnType<typeof viewerOf>>>;

/** A run is its starter's as much as the admins': they see all of it and may stop it. */
const ownsRun = ({ admin, userId }: Viewer, startedBy: string) => admin || startedBy === userId;

async function requireAdmin(slug: string): Promise<Viewer> {
	const viewer = await viewerOf(slug);
	if (!viewer) throw new Error("Workspace not found");
	if (!viewer.admin) throw new Error("Only owners and admins can do this");
	return viewer;
}

async function namesOf({ workspace }: Viewer): Promise<(startedBy: string) => string> {
	const [{ memberNames }, { db }] = await Promise.all([
		import("#/server/workspaces"),
		import("#/server/auth"),
	]);
	const names = await memberNames(db, workspace.workspaceId);
	return (startedBy) => {
		if (startedBy === "webhook") return "a webhook";
		if (startedBy === "schedule") return "its schedule";
		return names.get(startedBy) ?? "a former member";
	};
}

/** What a step can be pointed at, by name: ids and names alone, never a secret's value. */
async function choicesOf({ registry }: Viewer): Promise<FlowChoices> {
	const [agents, sets, servers, { exactTrackDestination }] = await Promise.all([
		registry.listRunnableAgents(),
		registry.listEnvSets(),
		registry.listMcpServers(),
		import("@gateweave/agents-runtime"),
	]);
	return {
		agents: agents.map(({ id, name }) => ({ id, name })),
		secrets: sets
			.filter(({ removed }) => !removed)
			.flatMap(({ asset, secrets }) =>
				secrets.map(({ name }) => ({ envSetId: asset.id, set: asset.name, name })),
			),
		servers: servers
			.filter(
				({ removed, connection }) =>
					!removed && "url" in connection && exactTrackDestination(connection.url),
			)
			.map(({ asset }) => ({ id: asset.id, name: asset.name })),
	};
}

/** The workspace's flows; null where there are none to have. */
export const getFlows = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }): Promise<FlowList | null> => {
		const viewer = await viewerOf(slug);
		if (!viewer) return null;
		const [entries, deleted, name] = await Promise.all([
			viewer.registry.listFlowEntries(),
			viewer.registry.listDeletedFlows(),
			namesOf(viewer),
		]);
		return {
			flows: entries.map((entry) => ({
				...entry,
				lastRun: entry.lastRun && {
					...entry.lastRun,
					startedByName: name(entry.lastRun.startedBy),
				},
			})),
			deleted,
		};
	});

/** What a new flow's steps can be pointed at; null for anyone who cannot make one. */
export const getFlowChoices = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(workspaceSlug))
	.handler(async ({ data: slug }): Promise<FlowChoices | null> => {
		const viewer = await viewerOf(slug);
		return viewer?.admin ? choicesOf(viewer) : null;
	});

export const getFlow = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(rowOf("flowId")))
	.handler(async ({ data }): Promise<FlowPage | DeletedFlowPage | null> => {
		const viewer = await viewerOf(data.slug);
		if (!viewer) return null;
		const [flow, starts, runs, choices, name, { appOrigin }] = await Promise.all([
			viewer.registry.getFlow(data.flowId),
			viewer.registry.flowStarts(data.flowId),
			viewer.registry.listFlowRuns(data.flowId),
			choicesOf(viewer),
			namesOf(viewer),
			import("#/server/origin"),
		]);
		const named = runs.map((run) => ({ ...run, startedByName: name(run.startedBy) }));
		if (!flow || !starts) {
			const deleted = await viewer.registry.getDeletedFlow(data.flowId);
			return deleted && { deleted, runs: named };
		}
		const webhook = viewer.admin && flow.definition.trigger.kind === "webhook";
		return {
			flow,
			starts,
			webhookUrl: webhook
				? `${appOrigin()}/api/triggers/${viewer.workspace.workspaceId}/${flow.id}`
				: null,
			runs: named,
			choices,
		};
	});

export const getFlowRun = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(object({ slug: workspaceSlug, flowId: rowId, runId: rowId })))
	.handler(async ({ data }): Promise<FlowRunPage | null> => {
		const viewer = await viewerOf(data.slug);
		if (!viewer) return null;
		const found = await viewer.registry.getFlowRun(data.runId);
		if (!found || found.flowId !== data.flowId) return null;
		const { input: _, startedBy, steps, ...run } = found;
		const everything = ownsRun(viewer, startedBy);
		const asked = run.definition.steps.filter(({ kind }) => kind === "approval");
		const [flow, deleted, approvals, choices, name] = await Promise.all([
			viewer.registry.getFlow(run.flowId),
			viewer.registry.getDeletedFlow(run.flowId),
			Promise.all(asked.map(({ id }) => viewer.registry.getFlowApproval(run.id, id))),
			choicesOf(viewer),
			namesOf(viewer),
		]);
		return {
			run: {
				...run,
				startedByName: name(startedBy),
				steps: everything ? steps : steps.map((step) => ({ ...step, result: null })),
			},
			flowName: flow?.name ?? deleted?.name ?? run.definition.name,
			approvals: approvals.flatMap((approval): FlowApprovalView[] => {
				if (!approval) return [];
				const mayAnswer = viewer.admin || approval.approver === "member";
				// What a step would send is shown to who may answer for it, as what the steps gave is.
				if (!mayAnswer && !everything) return [];
				const { stepId, digest, approver, state, expiresAt, decidedBy, decidedAt } = approval;
				return [
					{
						stepId,
						digest,
						approver,
						state,
						expiresAt,
						decidedAt,
						decidedByName: decidedBy === null ? null : name(decidedBy),
						action: JSON.parse(approval.action) as FlowApprovalView["action"],
						mayAnswer,
					},
				];
			}),
			choices,
			everything,
			agentRuns: viewer.admin,
			mayStop: everything,
		};
	});

/** Saves a new flow, which is off, or a new version of one. Returns the flow as it is now. */
export const saveFlow = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(flowSaveFormInput))
	.handler(async ({ data }): Promise<Flow> => {
		const viewer = await requireAdmin(data.slug);
		const saved = await viewer.registry.saveFlow(data.flow, viewer.userId);
		if ("status" in saved) throw new Error(saved.message);
		const changed = data.flow.baseVersion !== saved.version;
		if (changed) {
			await viewer.audit({
				action: data.flow.id === undefined ? "flow.created" : "flow.updated",
				target: { type: "flow", id: saved.id, label: saved.name },
			});
		}
		return saved;
	});

export const switchFlow = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(flowSwitchInput))
	.handler(async ({ data }): Promise<void> => {
		const viewer = await requireAdmin(data.slug);
		const flow = await viewer.registry.setFlowEnabled(data.flowId, data.enabled);
		if (!flow) throw new Error(NO_FLOW);
		await viewer.audit({
			action: data.enabled ? "flow.turnedOn" : "flow.turnedOff",
			target: { type: "flow", id: flow.id, label: flow.name },
		});
	});

function readInput(json: string): unknown {
	try {
		return JSON.parse(json);
	} catch {
		throw new Error("The input is not JSON");
	}
}

/** Starts a run by hand. The same press starts one run. Returns its id. */
export const startFlow = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(flowStartFormInput))
	.handler(async ({ data }): Promise<string> => {
		const viewer = await requireAdmin(data.slug);
		const { startFlow: start } = await import("#/server/flows/actions");
		const run = await start(viewer.workspace, data.flowId, {
			startedBy: viewer.userId,
			input: data.input === undefined ? undefined : readInput(data.input),
			key: `press:${data.pressKey}`,
		});
		if ("status" in run) throw new Error(run.message);
		return run.id;
	});

/** Stops a run where it is; owners, admins and whoever started it may. */
export const stopFlowRun = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("runId")))
	.handler(async ({ data }): Promise<void> => {
		const viewer = await viewerOf(data.slug);
		if (!viewer) throw new Error("Workspace not found");
		const run = await viewer.registry.getFlowRun(data.runId);
		if (!run) throw new Error("There is no such run");
		if (!ownsRun(viewer, run.startedBy)) {
			throw new Error("Only owners, admins and whoever started the run can stop it");
		}
		const { stopRun } = await import("#/server/flows/actions");
		const stopped = await stopRun(viewer.workspace, run.id);
		if ("status" in stopped) throw new Error(stopped.message);
		const flow = await viewer.registry.getFlow(run.flowId);
		await viewer.audit({
			action: "flow.runStopped",
			target: { type: "flow", id: run.flowId, label: flow?.name ?? run.definition.name },
		});
	});

/**
 * Deletes a flow; its runs stay. Returns the runs that have not ended, in which case nothing was
 * deleted.
 */
export const deleteFlow = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("flowId")))
	.handler(async ({ data }): Promise<{ open: string[] }> => {
		const viewer = await requireAdmin(data.slug);
		const deleted = await viewer.registry.deleteFlow(data.flowId);
		if ("status" in deleted) {
			if (deleted.runs.length > 0) return { open: deleted.runs };
			throw new Error(deleted.message);
		}
		await viewer.audit({
			action: "flow.deleted",
			target: { type: "flow", id: deleted.id, label: deleted.name },
		});
		return { open: [] };
	});

/** A member's answer to what a run waits for. The registry checks their role and the action. */
export const answerFlowApproval = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(flowAnswerInput))
	.handler(async ({ data }): Promise<void> => {
		const viewer = await viewerOf(data.slug);
		if (!viewer) throw new Error("Workspace not found");
		const { answerApproval } = await import("#/server/flows/actions");
		const answer = await answerApproval(viewer.workspace, data.runId, data.stepId, {
			digest: data.digest,
			approve: data.approve,
			by: viewer.userId,
			role: viewer.role,
		});
		if ("status" in answer) throw new Error(answer.message);
	});

/** A new secret for a flow's webhook, shown this once. */
export const replaceFlowSecret = createServerFn({ method: "POST" })
	.validator(zodShapedValidator(rowOf("flowId")))
	.handler(async ({ data }): Promise<{ secret: string }> => {
		const viewer = await requireAdmin(data.slug);
		const flow = await viewer.registry.getFlow(data.flowId);
		if (!flow) throw new Error(NO_FLOW);
		const made = await viewer.registry.setFlowWebhook(flow.id);
		if ("status" in made) throw new Error(made.message);
		await viewer.audit({
			action: "flow.secretReplaced",
			target: { type: "flow", id: flow.id, label: flow.name },
		});
		return { secret: made.secret };
	});
