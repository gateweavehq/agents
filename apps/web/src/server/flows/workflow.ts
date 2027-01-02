/**
 * One run of a flow, as a Workflow: `walkFlow` with the durable steps Workflows gives. The
 * instance's id is the run's, so a run is walked by one instance.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { callTrackTool } from "@gateweave/agents-runtime";
import { db } from "../auth";
import { conversationFor, registryFor } from "../registry";
import { findWorkspaceRef } from "../workspaces";
import { type DurableStep, type FlowRegistry, walkFlow } from "./engine";

export interface FlowParams {
	workspaceId: string;
	runId: string;
}

export class FlowWorkflow extends WorkflowEntrypoint<Env, FlowParams> {
	override async run(event: WorkflowEvent<FlowParams>, step: WorkflowStep): Promise<void> {
		const { workspaceId, runId } = event.payload;
		// Found again each time the workflow wakes, as the workspace may have moved since.
		const workspace = await findWorkspaceRef(db, workspaceId);
		const registry = registryFor(workspace);
		await walkFlow(
			runId,
			step as unknown as DurableStep,
			registry as unknown as FlowRegistry,
			undefined,
			callTrackTool,
			{
				begin: async (conversationId, message) =>
					(await conversationFor(workspace, conversationId)).outsideTurn(message),
				answer: async (conversationId, answered) =>
					(await conversationFor(workspace, conversationId)).runAnswer(answered),
			},
		);
	}
}
