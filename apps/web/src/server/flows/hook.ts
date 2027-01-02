/**
 * A delivery to a flow's webhook, after the trigger gateway (`../triggers.ts`) has limited and
 * bounded it. The registry checks its signature; the run it starts gets its instance here. One
 * that cannot get it stays queued, and the registry's alarm tries again.
 */
import { env } from "cloudflare:workers";
import type { TriggerHeaders } from "@gateweave/agents-model";
import { registryFor } from "../registry";
import type { WorkspaceRef } from "../workspaces";
import { ensureInstance, NOT_STARTED } from "./instance";

export async function receiveFlowHook(
	workspace: WorkspaceRef,
	flowId: string,
	headers: TriggerHeaders,
	body: Uint8Array,
): Promise<Response> {
	const flows = env.FLOW;
	if (!flows) return reply(404, "Trigger not found");
	const delivery = await registryFor(workspace).receiveFlowDelivery(flowId, headers, body);
	switch (delivery.status) {
		case "run":
			if (!(await ensureInstance(flows, workspace.workspaceId, delivery.run))) {
				return reply(502, NOT_STARTED.message);
			}
			return Response.json({ flowRunId: delivery.run.id }, { status: 202 });
		case "skipped":
			return Response.json({ skipped: true }, { status: 202 });
		case "limited":
			return reply(429, delivery.message, { "Retry-After": "60" });
		case "too_large":
			return reply(413, delivery.message);
		case "refused":
			return reply(409, delivery.message);
		case "unauthorized":
			return reply(401, "The signature does not match");
		case "not_found":
			return reply(404, "Trigger not found");
	}
}

function reply(status: number, error: string, headers: Record<string, string> = {}): Response {
	return Response.json({ error }, { status, headers });
}
