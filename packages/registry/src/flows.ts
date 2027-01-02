/**
 * Flows as a registry keeps them (`@gateweave/agents-model`, flows): each saved definition is a new
 * version that never changes, and a run keeps the one it began with. This stores them; it runs no
 * step. The registry is one workspace's, and trusts its caller for the member's role.
 */
import {
	FLOW_LIMITS,
	type Flow,
	type FlowDefinition,
	type FlowRun,
	type FlowRunDetail,
	type FlowSummary,
	flowSave,
	flowStart,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { and, asc, count, desc, eq } from "drizzle-orm";
import { flowRuns, flowSteps, flows, flowVersions } from "./db/schema";
import type { Db } from "./state";

/** Why something was not done, as `message` for a person. */
export interface FlowRefusal {
	status: "refused";
	message: string;
}

const refused = (message: string): FlowRefusal => ({ status: "refused", message });

export function listFlows(db: Db): FlowSummary[] {
	return db.select().from(flows).orderBy(asc(flows.name), asc(flows.id)).all();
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
	const row = db.select().from(flows).where(eq(flows.id, flowId)).get();
	return row ? { ...row, definition: versionOf(db, row.id, row.version) } : null;
}

/** A new flow, off; or a new version of one, when its definition changed. */
export function saveFlow(db: Db, input: unknown, by: string, now: number): Flow | FlowRefusal {
	const { id, baseVersion, definition } = zodParse(flowSave, input);
	const json = JSON.stringify(definition);
	let flowId = id;
	let version = 1;
	if (flowId === undefined) {
		const held = db.select({ n: count() }).from(flows).get()?.n ?? 0;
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
	return getFlow(db, flowId) as Flow;
}

export function setFlowEnabled(db: Db, flowId: string, enabled: boolean, now: number): Flow | null {
	db.update(flows).set({ enabled, updatedAt: now }).where(eq(flows.id, flowId)).run();
	return getFlow(db, flowId);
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
export function listFlowRuns(db: Db, flowId: string): FlowRun[] {
	return db
		.select(runColumns)
		.from(flowRuns)
		.where(eq(flowRuns.flowId, flowId))
		.orderBy(desc(flowRuns.startedAt), desc(flowRuns.id))
		.limit(FLOW_LIMITS.shownRuns)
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
	if (!flow) return refused("There is no such flow");
	if (!flow.enabled) return refused("The flow is off");
	const json = JSON.stringify(data ?? null) ?? "null";
	if (json.length > FLOW_LIMITS.input) return refused("The input is too large");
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
