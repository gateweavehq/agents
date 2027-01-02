/**
 * Starting a run and answering its approval, for a member the caller has already found in the
 * workspace (`currentMember`). The registry is that workspace's alone, so another's run or
 * approval is not there to be found.
 */
import { env } from "cloudflare:workers";
import type { FlowDecision, FlowStart } from "@gateweave/agents-model";
import { registryFor } from "../registry";
import type { WorkspaceRef } from "../workspaces";
import { approvalEvent } from "./engine";
import { ensureInstance, NOT_STARTED } from "./instance";

const OFF = { status: "refused" as const, message: "Flows are off on this server" };

export async function startFlow(workspace: WorkspaceRef, flowId: string, start: FlowStart) {
	const flows = env.FLOWS === "1" ? env.FLOW : undefined;
	if (!flows) return OFF;
	const registry = registryFor(workspace);
	const run = await registry.startFlowRun(flowId, start);
	// A run that a repeated delivery finds already under way has its instance.
	if ("status" in run || run.state !== "queued") return run;
	if (await ensureInstance(flows, workspace.workspaceId, run)) return run;
	await registry.endFlowRun(run.id, "failed");
	return NOT_STARTED;
}

export async function answerApproval(
	workspace: WorkspaceRef,
	runId: string,
	stepId: string,
	decision: FlowDecision,
) {
	const flows = env.FLOWS === "1" ? env.FLOW : undefined;
	if (!flows) return OFF;
	const answer = await registryFor(workspace).decideFlowApproval(runId, stepId, decision);
	if ("status" in answer) return answer;
	try {
		await (await flows.get(runId)).sendEvent({ type: approvalEvent(stepId), payload: {} });
	} catch (error) {
		// The answer is recorded; the run reads it when its wait ends.
		console.error("flows: a run could not be woken", error);
	}
	return answer;
}
