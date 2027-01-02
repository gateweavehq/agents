/** The Workflow instance of a run, whose id is the run's. */
import type { FlowRunState } from "@gateweave/agents-model";
import type { FlowParams } from "./workflow";

/** An instance in one of these will not walk its run any further. */
const OVER = new Set(["errored", "terminated", "complete"]);

/**
 * Makes sure a run that has not ended has its instance. A queued run without one gets it; any
 * other run without one, or whose instance is over, is lost. A failure to ask is thrown, never
 * taken as the instance being gone.
 */
export async function keepInstance(
	flows: Workflow<FlowParams> | undefined,
	workspaceId: string | undefined,
	{ id, state }: { id: string; state: FlowRunState },
): Promise<"kept" | "lost"> {
	if (!flows || !workspaceId) return "kept";
	let found: WorkflowInstance;
	try {
		found = await flows.get(id);
	} catch (error) {
		if (!(error instanceof Error && /not[ _.]?found/i.test(error.message))) throw error;
		if (state !== "queued") return "lost";
		await flows.create({ id, params: { workspaceId, runId: id } });
		return "kept";
	}
	return OVER.has((await found.status()).status) ? "lost" : "kept";
}

export const NOT_STARTED = { status: "refused" as const, message: "The run could not be started" };

/**
 * Makes the instance of a run just started; true when it has one. A run that a repeated delivery
 * finds under way has its instance already.
 */
export async function ensureInstance(
	flows: Workflow<FlowParams>,
	workspaceId: string,
	{ id, state }: { id: string; state: FlowRunState },
): Promise<boolean> {
	if (state !== "queued") return true;
	try {
		await flows.create({ id, params: { workspaceId, runId: id } });
	} catch (error) {
		// Already made, by the same delivery a moment ago, or not made at all.
		const made = await flows.get(id).then(
			() => true,
			() => false,
		);
		if (!made) {
			console.error("flows: a run could not be started", error);
			return false;
		}
	}
	return true;
}
