/**
 * Flows as a registry keeps them (`@gateweave/agents-model`, flows): each saved definition is a new
 * version that never changes, and a run keeps the one it began with. This stores them; it runs no
 * step. The registry is one workspace's, and trusts its caller for the member's role.
 */
import {
	type DeletedFlow,
	FLOW_LIMITS,
	type Flow,
	type FlowApproval,
	type FlowDefinition,
	type FlowEntry,
	type FlowRun,
	type FlowRunDetail,
	type FlowStarts,
	type FlowSummary,
	flowDecision,
	flowSave,
	flowStart,
	nextScheduledRun,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, lte, min } from "drizzle-orm";
import { flowApprovals, flowRuns, flowSteps, flows, flowVersions } from "./db/schema";
import { bindSecret, secretSends } from "./environment";
import type { Db } from "./state";

const OPEN = ["queued", "running", "waiting"] as const;

/** Why something was not done, as `message` for a person. */
export interface FlowRefusal {
	status: "refused";
	message: string;
	/** Set where a caller answers each reason its own way. */
	code?: "missing" | "off" | "input" | "limit" | "open";
}

const refused = (message: string, code?: FlowRefusal["code"]): FlowRefusal => ({
	status: "refused",
	message,
	...(code && { code }),
});

/** A flow's row without what only the server reads. */
function summaryOf({
	webhookSealed: _,
	nextRunAt: __,
	deletedAt: ___,
	...flow
}: typeof flows.$inferSelect) {
	return flow;
}

/** A flow that is there: a deleted one is found by nothing but its runs and `getDeletedFlow`. */
const kept = (flowId: string) => and(eq(flows.id, flowId), isNull(flows.deletedAt));

export function listFlows(db: Db): FlowSummary[] {
	return db
		.select()
		.from(flows)
		.where(isNull(flows.deletedAt))
		.orderBy(asc(flows.name), asc(flows.id))
		.all()
		.map(summaryOf);
}

/** Every flow with its latest run, for the list. */
export function listFlowEntries(db: Db): FlowEntry[] {
	return listFlows(db).map((flow) => ({
		...flow,
		lastRun: listFlowRuns(db, flow.id, 1)[0] ?? null,
	}));
}

/** What starts a flow, without its secret; null when there is no such flow. */
export function flowStarts(db: Db, flowId: string): FlowStarts | null {
	const row = db
		.select({ nextRunAt: flows.nextRunAt, sealed: flows.webhookSealed })
		.from(flows)
		.where(kept(flowId))
		.get();
	return row ? { nextRunAt: row.nextRunAt, hasSecret: row.sealed !== null } : null;
}

function versionOf(db: Db, flowId: string, version: number): FlowDefinition {
	const row = db
		.select({ definition: flowVersions.definition })
		.from(flowVersions)
		.where(and(eq(flowVersions.flowId, flowId), eq(flowVersions.version, version)))
		.get();
	if (!row) throw new Error(`Flow ${flowId} has no version ${version}`);
	return row.definition;
}

export function getFlow(db: Db, flowId: string): Flow | null {
	const row = db.select().from(flows).where(kept(flowId)).get();
	return row ? { ...summaryOf(row), definition: versionOf(db, row.id, row.version) } : null;
}

/** What is left of a deleted flow; null for one that is there or never was. */
export function getDeletedFlow(db: Db, flowId: string): DeletedFlow | null {
	const row = db
		.select({ id: flows.id, name: flows.name, deletedAt: flows.deletedAt })
		.from(flows)
		.where(eq(flows.id, flowId))
		.get();
	return row && row.deletedAt !== null ? { ...row, deletedAt: row.deletedAt } : null;
}

/** The deleted flows that ran, the last deleted first: what leads to their runs. */
export function listDeletedFlows(db: Db): DeletedFlow[] {
	return db
		.selectDistinct({ id: flows.id, name: flows.name, deletedAt: flows.deletedAt })
		.from(flows)
		.innerJoin(flowRuns, eq(flowRuns.flowId, flows.id))
		.where(isNotNull(flows.deletedAt))
		.orderBy(desc(flows.deletedAt), asc(flows.id))
		.limit(FLOW_LIMITS.perWorkspace)
		.all()
		.map((flow) => ({ ...flow, deletedAt: flow.deletedAt as number }));
}

/**
 * Deletes a flow: nothing starts it from then on, and its webhook's secret is gone. Its runs stay
 * as they were, under its name. Refused while one has not ended, since that one goes on.
 */
export function deleteFlow(db: Db, flowId: string, now: number): FlowSummary | FlowDeletion {
	const flow = getFlow(db, flowId);
	if (!flow) return { ...refused("There is no such flow", "missing"), runs: [] };
	const open = db
		.select({ id: flowRuns.id })
		.from(flowRuns)
		.where(and(eq(flowRuns.flowId, flowId), inArray(flowRuns.state, [...OPEN])))
		.all();
	if (open.length > 0) {
		const message =
			open.length === 1
				? "A run of this flow has not ended. Stop it first"
				: `${open.length} runs of this flow have not ended. Stop them first`;
		return { ...refused(message, "open"), runs: open.map(({ id }) => id) };
	}
	db.update(flows)
		.set({ deletedAt: now, enabled: false, webhookSealed: null, nextRunAt: null })
		.where(eq(flows.id, flowId))
		.run();
	const { definition: _, ...summary } = flow;
	return summary;
}

/** Why a flow was not deleted, with its runs that have not ended. */
export interface FlowDeletion extends FlowRefusal {
	runs: string[];
}

/** A new flow, off; or a new version of one, when its definition changed. */
export function saveFlow(db: Db, input: unknown, by: string, now: number): Flow | FlowRefusal {
	const { id, baseVersion, definition } = zodParse(flowSave, input);
	const json = JSON.stringify(definition);
	let flowId = id;
	let version = 1;
	if (flowId === undefined) {
		const held = db.select({ n: count() }).from(flows).where(isNull(flows.deletedAt)).get()?.n ?? 0;
		if (held >= FLOW_LIMITS.perWorkspace) {
			return refused(`A workspace has at most ${FLOW_LIMITS.perWorkspace} flows`);
		}
		flowId = crypto.randomUUID();
		db.insert(flows)
			.values({
				id: flowId,
				name: definition.name,
				version,
				createdBy: by,
				createdAt: now,
				updatedAt: now,
			})
			.run();
	} else {
		const current = getFlow(db, flowId);
		if (!current) return refused("There is no such flow");
		if (baseVersion !== current.version) {
			return refused("The flow was changed meanwhile. Load it again");
		}
		if (JSON.stringify(current.definition) === json) return current;
		version = current.version + 1;
		db.update(flows)
			.set({ name: definition.name, version, updatedAt: now })
			.where(eq(flows.id, flowId))
			.run();
	}
	db.insert(flowVersions)
		.values({ flowId, version, definition, createdBy: by, createdAt: now })
		.run();
	planFlow(db, flowId, now);
	return getFlow(db, flowId) as Flow;
}

export function setFlowEnabled(db: Db, flowId: string, enabled: boolean, now: number): Flow | null {
	db.update(flows).set({ enabled, updatedAt: now }).where(kept(flowId)).run();
	planFlow(db, flowId, now);
	return getFlow(db, flowId);
}

/** Notes when the flow's schedule starts it next; nothing for one that is off or has none. */
function planFlow(db: Db, flowId: string, now: number): void {
	const flow = getFlow(db, flowId);
	if (!flow) return;
	const { trigger } = flow.definition;
	const nextRunAt =
		flow.enabled && trigger.kind === "schedule" ? nextScheduledRun(trigger.schedule, now) : null;
	db.update(flows).set({ nextRunAt }).where(eq(flows.id, flowId)).run();
}

export function nextFlowScheduleAt(db: Db): number | null {
	return (
		db
			.select({ at: min(flows.nextRunAt) })
			.from(flows)
			.get()?.at ?? null
	);
}

/**
 * Starts the run of each schedule that is due, once for that time, and plans the next. Times
 * missed while nothing ran are not made up. One over a limit is left out.
 */
export function startScheduledFlows(db: Db, now: number): string[] {
	const due = db
		.select({ id: flows.id, at: flows.nextRunAt })
		.from(flows)
		.where(and(isNotNull(flows.nextRunAt), lte(flows.nextRunAt, now)))
		.all();
	const started: string[] = [];
	for (const { id, at } of due) {
		const run = startFlowRun(db, id, { startedBy: "schedule", key: `schedule:${at}` }, now);
		if (!("status" in run)) started.push(run.id);
		planFlow(db, id, now);
	}
	return started;
}

/** The runs that have not ended and are old enough that their instance should be there. */
export function openFlowRuns(db: Db, before: number): Pick<FlowRun, "id" | "state">[] {
	return db
		.select({ id: flowRuns.id, state: flowRuns.state })
		.from(flowRuns)
		.where(and(inArray(flowRuns.state, [...OPEN]), lt(flowRuns.startedAt, before)))
		.all();
}

export function hasOpenFlowRuns(db: Db): boolean {
	return openFlowRuns(db, Number.MAX_SAFE_INTEGER).length > 0;
}

export function flowWebhook(db: Db, flowId: string): { sealed: string | null } | null {
	const flow = getFlow(db, flowId);
	if (flow?.definition.trigger.kind !== "webhook") return null;
	const row = db
		.select({ sealed: flows.webhookSealed })
		.from(flows)
		.where(eq(flows.id, flowId))
		.get();
	return row ?? null;
}

export function setFlowWebhookSecret(db: Db, flowId: string, sealed: string): void {
	db.update(flows).set({ webhookSealed: sealed }).where(kept(flowId)).run();
}

const runColumns = {
	id: flowRuns.id,
	flowId: flowRuns.flowId,
	version: flowRuns.version,
	state: flowRuns.state,
	startedBy: flowRuns.startedBy,
	startedAt: flowRuns.startedAt,
	endedAt: flowRuns.endedAt,
};

export function getFlowRun(db: Db, runId: string): FlowRunDetail | null {
	const row = db.select().from(flowRuns).where(eq(flowRuns.id, runId)).get();
	if (!row) return null;
	const { startKey: _, input, ...run } = row;
	return {
		...run,
		input,
		definition: versionOf(db, run.flowId, run.version),
		steps: db
			.select({
				stepId: flowSteps.stepId,
				state: flowSteps.state,
				startedAt: flowSteps.startedAt,
				endedAt: flowSteps.endedAt,
				result: flowSteps.result,
				error: flowSteps.error,
			})
			.from(flowSteps)
			.where(eq(flowSteps.runId, runId))
			.orderBy(asc(flowSteps.position))
			.all(),
	};
}

/** The flow's latest runs, the newest first. */
export function listFlowRuns(
	db: Db,
	flowId: string,
	most: number = FLOW_LIMITS.shownRuns,
): FlowRun[] {
	return db
		.select(runColumns)
		.from(flowRuns)
		.where(eq(flowRuns.flowId, flowId))
		.orderBy(desc(flowRuns.startedAt), desc(flowRuns.id))
		.limit(most)
		.all();
}

/**
 * Records a run of the flow's current version, queued, with its steps pending. Nothing runs it
 * here. A key already used gives that run back.
 */
export function startFlowRun(
	db: Db,
	flowId: string,
	input: unknown,
	now: number,
): FlowRunDetail | FlowRefusal {
	const { startedBy, input: data, key } = zodParse(flowStart, input);
	if (key !== undefined) {
		const made = db
			.select({ id: flowRuns.id })
			.from(flowRuns)
			.where(and(eq(flowRuns.flowId, flowId), eq(flowRuns.startKey, key)))
			.get();
		if (made) return getFlowRun(db, made.id) as FlowRunDetail;
	}
	const flow = getFlow(db, flowId);
	if (!flow) return refused("There is no such flow", "missing");
	if (!flow.enabled) return refused("The flow is off", "off");
	const json = JSON.stringify(data ?? null) ?? "null";
	if (json.length > FLOW_LIMITS.input) return refused("The input is too large", "input");
	const open = db
		.select({ n: count() })
		.from(flowRuns)
		.where(inArray(flowRuns.state, [...OPEN]))
		.get()?.n;
	if ((open ?? 0) >= FLOW_LIMITS.running) {
		return refused(`A workspace runs at most ${FLOW_LIMITS.running} flows at once`, "limit");
	}
	const id = crypto.randomUUID();
	db.insert(flowRuns)
		.values({
			id,
			flowId,
			version: flow.version,
			state: "queued",
			startedBy,
			startKey: key ?? null,
			input: json,
			startedAt: now,
		})
		.run();
	// One at a time: a statement binds at most 100 values here.
	for (const [position, step] of flow.definition.steps.entries()) {
		db.insert(flowSteps).values({ runId: id, position, stepId: step.id, state: "pending" }).run();
	}
	return getFlowRun(db, id) as FlowRunDetail;
}

// What the engine records as it walks a run. Each call can be made again after a restart.

function isOpen(db: Db, runId: string): boolean {
	const row = db
		.select({ state: flowRuns.state })
		.from(flowRuns)
		.where(eq(flowRuns.id, runId))
		.get();
	return !!row && (OPEN as readonly string[]).includes(row.state);
}

const stepAt = (runId: string, stepId: string) =>
	and(eq(flowSteps.runId, runId), eq(flowSteps.stepId, stepId));

/** False when the run has ended or has no such step: the engine then goes no further. */
export function beginFlowStep(db: Db, runId: string, stepId: string, now: number): boolean {
	if (!isOpen(db, runId)) return false;
	const step = db.select().from(flowSteps).where(stepAt(runId, stepId)).get();
	if (!step) return false;
	const kind = getFlowRun(db, runId)?.definition.steps.find((each) => each.id === stepId)?.kind;
	// Nothing is done during a wait, which can take days, so people are told that it waits.
	const state = kind === "wait" ? "waiting" : "running";
	db.update(flowSteps)
		.set({ state, startedAt: step.startedAt ?? now })
		.where(and(stepAt(runId, stepId), inArray(flowSteps.state, ["pending", "running", "waiting"])))
		.run();
	db.update(flowRuns).set({ state }).where(eq(flowRuns.id, runId)).run();
	return true;
}

export interface FlowStepEnd {
	state: "succeeded" | "failed" | "stopped";
	result?: string;
	error?: string;
}

export function endFlowStep(
	db: Db,
	runId: string,
	stepId: string,
	{ state, result, error }: FlowStepEnd,
	now: number,
): void {
	const tooLong = (result?.length ?? 0) > FLOW_LIMITS.result;
	db.update(flowSteps)
		.set({
			state: tooLong ? "failed" : state,
			endedAt: now,
			result: tooLong ? null : (result ?? null),
			error: tooLong ? "The result is too large" : (error?.slice(0, FLOW_LIMITS.error) ?? null),
		})
		.where(and(stepAt(runId, stepId), inArray(flowSteps.state, ["running", "waiting"])))
		.run();
}

/** Ends the run once; the steps it did not reach are skipped. */
export function endFlowRun(
	db: Db,
	runId: string,
	state: "succeeded" | "failed" | "stopped",
	now: number,
): void {
	if (!isOpen(db, runId)) return;
	db.update(flowRuns).set({ state, endedAt: now }).where(eq(flowRuns.id, runId)).run();
	db.update(flowSteps)
		.set({ state: "skipped" })
		.where(and(eq(flowSteps.runId, runId), eq(flowSteps.state, "pending")))
		.run();
	db.update(flowSteps)
		.set({ state: "failed", endedAt: now })
		.where(and(eq(flowSteps.runId, runId), inArray(flowSteps.state, ["running", "waiting"])))
		.run();
}

/**
 * Ends a run because a person said so, and returns it. The step under way stops where it is: what
 * it sent already stays sent. The engine finds the run ended and goes no further.
 */
export function stopFlowRun(db: Db, runId: string, now: number): FlowRunDetail | FlowRefusal {
	if (!getFlowRun(db, runId)) return refused("There is no such run", "missing");
	if (!isOpen(db, runId)) return refused("The run has ended already");
	db.update(flowSteps)
		.set({ state: "stopped", endedAt: now, error: "The run was stopped here" })
		.where(and(eq(flowSteps.runId, runId), inArray(flowSteps.state, ["running", "waiting"])))
		.run();
	db.update(flowApprovals)
		.set({ state: "expired" })
		.where(and(eq(flowApprovals.runId, runId), eq(flowApprovals.state, "pending")))
		.run();
	endFlowRun(db, runId, "stopped", now);
	return getFlowRun(db, runId) as FlowRunDetail;
}

const approvalAt = (runId: string, stepId: string) =>
	and(eq(flowApprovals.runId, runId), eq(flowApprovals.stepId, stepId));

export function getFlowApproval(db: Db, runId: string, stepId: string): FlowApproval | null {
	return db.select().from(flowApprovals).where(approvalAt(runId, stepId)).get() ?? null;
}

/**
 * Asks for the answer to an action. Asked again about the same action it keeps the answer and its
 * time; about a changed one it asks anew. Null when the run has ended or the step asks nothing.
 */
export function requestFlowApproval(
	db: Db,
	runId: string,
	stepId: string,
	action: string,
	digest: string,
	now: number,
): FlowApproval | null {
	if (!isOpen(db, runId)) return null;
	const step = getFlowRun(db, runId)?.definition.steps.find((each) => each.id === stepId);
	if (step?.kind !== "approval") return null;
	const asked = getFlowApproval(db, runId, stepId);
	if (asked?.digest !== digest) {
		db.delete(flowApprovals).where(approvalAt(runId, stepId)).run();
		db.insert(flowApprovals)
			.values({
				runId,
				stepId,
				action,
				digest,
				approver: step.approver,
				state: "pending",
				expiresAt: now + step.expiresSeconds * 1000,
			})
			.run();
	}
	if (getFlowApproval(db, runId, stepId)?.state === "pending") {
		db.update(flowSteps).set({ state: "waiting" }).where(stepAt(runId, stepId)).run();
		db.update(flowRuns).set({ state: "waiting" }).where(eq(flowRuns.id, runId)).run();
	}
	return getFlowApproval(db, runId, stepId);
}

/** A member's answer, taken once, in time, from a role that may give it. */
export function decideFlowApproval(
	db: Db,
	runId: string,
	stepId: string,
	input: unknown,
	now: number,
): FlowApproval | FlowRefusal {
	const { digest, approve, by, role } = zodParse(flowDecision, input);
	const asked = getFlowApproval(db, runId, stepId);
	if (!asked || !isOpen(db, runId)) return refused("Nothing waits for this answer");
	if (asked.approver === "admin" && role === "member") {
		return refused("An owner or admin answers this");
	}
	if (asked.state !== "pending") return refused("It was answered already");
	if (now >= asked.expiresAt) return refused("The time to answer has passed");
	if (asked.digest !== digest) return refused("The action changed. Look at it again");
	db.update(flowApprovals)
		.set({ state: approve ? "approved" : "rejected", decidedBy: by, decidedAt: now })
		.where(approvalAt(runId, stepId))
		.run();
	return getFlowApproval(db, runId, stepId) as FlowApproval;
}

/** Closes a wait that is over: an answer given stands, an unanswered one expires. */
export function closeFlowApproval(db: Db, runId: string, stepId: string): FlowApproval | null {
	db.update(flowApprovals)
		.set({ state: "expired" })
		.where(and(approvalAt(runId, stepId), eq(flowApprovals.state, "pending")))
		.run();
	return getFlowApproval(db, runId, stepId);
}

/**
 * Where a secret may go: the one origin it was first sent to, here or by an MCP server. Returns the
 * sealed value to open, or why not.
 */
export function flowSecretFor(
	db: Db,
	{ envSetId, name }: { envSetId: string; name: string },
	origin: string,
): { sealed: string } | FlowRefusal {
	const send = secretSends(db, envSetId).get(name);
	if (!send) return refused(`There is no secret ${name}`);
	if (send.contested !== null || (send.sentTo !== null && send.sentTo !== origin)) {
		return refused(`${name} is not sent to ${origin}. Enter it again to use it there`);
	}
	bindSecret(db, envSetId, name, origin);
	return { sealed: send.sealed };
}
