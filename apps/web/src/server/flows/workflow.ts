/**
 * One run of a flow, as a Workflow: `walkFlow` with the durable steps Workflows gives. The
 * instance's id is the run's, so a run is walked by one instance.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { callTrackTool } from "@gateweave/agents-runtime";
import { db } from "../auth";
import { findRegistry } from "../registry";
import { type DurableStep, type FlowRegistry, walkFlow } from "./engine";

export interface FlowParams {
	workspaceId: string;
	runId: string;
}

export class FlowWorkflow extends WorkflowEntrypoint<Env, FlowParams> {
	override async run(event: WorkflowEvent<FlowParams>, step: WorkflowStep): Promise<void> {
		const { workspaceId, runId } = event.payload;
		// Found again each time the workflow wakes, as the workspace may have moved since.
		const registry = await findRegistry(db, workspaceId);
		await walkFlow(
			runId,
			step as unknown as DurableStep,
			registry as unknown as FlowRegistry,
			undefined,
			callTrackTool,
		);
	}
}
