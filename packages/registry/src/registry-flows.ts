import type {
	Flow,
	FlowApproval,
	FlowDecision,
	FlowRun,
	FlowRunDetail,
	FlowSave,
	FlowSecretRef,
	FlowStart,
	FlowSummary,
} from "@gateweave/agents-model";
import { flowEnabled, flowSecretRef, registryRowId as rowId } from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import { secretPlace } from "./environment";
import {
	beginFlowStep,
	closeFlowApproval,
	decideFlowApproval,
	endFlowRun,
	endFlowStep,
	type FlowRefusal,
	type FlowStepEnd,
	flowSecretFor,
	getFlow,
	getFlowApproval,
	getFlowRun,
	listFlowRuns,
	listFlows,
	requestFlowApproval,
	saveFlow,
	setFlowEnabled,
	startFlowRun,
} from "./flows";
import { stateDigest } from "./hash";
import { setterName } from "./inline-checks";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;
type OpenSecret = (place: string, sealed: string) => Promise<string | null>;

const OFF: FlowRefusal = { status: "refused", message: "Flows are off on this server" };

/**
 * The flows RPC area of one registry. Everything here is closed unless the server's `FLOWS`
 * variable is "1": it reads nothing and writes nothing.
 */
export class RegistryFlows {
	readonly #db: Db;
	readonly #write: Write;
	readonly #on: () => boolean;

	readonly #open: OpenSecret;

	constructor({
		db,
		write,
		on,
		open,
	}: {
		db: Db;
		write: Write;
		on: () => boolean;
		open: OpenSecret;
	}) {
		this.#open = open;
		this.#db = db;
		this.#write = write;
		this.#on = on;
	}

	listFlows(): FlowSummary[] {
		return this.#on() ? listFlows(this.#db) : [];
	}

	getFlow(flowId: string): Flow | null {
		return this.#on() ? getFlow(this.#db, zodParse(rowId, flowId)) : null;
	}

	saveFlow(input: FlowSave, by: string): Flow | FlowRefusal {
		if (!this.#on()) return OFF;
		const member = zodParse(setterName, by);
		return this.#write(() => saveFlow(this.#db, input, member, Date.now()));
	}

	setFlowEnabled(flowId: string, enabled: boolean): Flow | null {
		if (!this.#on()) return null;
		const id = zodParse(rowId, flowId);
		const to = zodParse(flowEnabled, enabled);
		return this.#write(() => setFlowEnabled(this.#db, id, to, Date.now()));
	}

	startFlowRun(flowId: string, input: FlowStart): FlowRunDetail | FlowRefusal {
		if (!this.#on()) return OFF;
		const id = zodParse(rowId, flowId);
		return this.#write(() => startFlowRun(this.#db, id, input, Date.now()));
	}

	getFlowRun(runId: string): FlowRunDetail | null {
		return this.#on() ? getFlowRun(this.#db, zodParse(rowId, runId)) : null;
	}

	listFlowRuns(flowId: string): FlowRun[] {
		return this.#on() ? listFlowRuns(this.#db, zodParse(rowId, flowId)) : [];
	}

	beginFlowStep(runId: string, stepId: string): boolean {
		if (!this.#on()) return false;
		return this.#write(() => beginFlowStep(this.#db, runId, stepId, Date.now()));
	}

	endFlowStep(runId: string, stepId: string, end: FlowStepEnd): void {
		// Recording what happened stays open when the switch is turned off under a run.
		this.#write(() => endFlowStep(this.#db, runId, stepId, end, Date.now()));
	}

	endFlowRun(runId: string, state: "succeeded" | "failed" | "stopped"): void {
		this.#write(() => endFlowRun(this.#db, runId, state, Date.now()));
	}

	requestFlowApproval(runId: string, stepId: string, action: string): FlowApproval | null {
		if (!this.#on()) return null;
		const digest = stateDigest(action);
		return this.#write(() =>
			requestFlowApproval(this.#db, runId, stepId, action, digest, Date.now()),
		);
	}

	getFlowApproval(runId: string, stepId: string): FlowApproval | null {
		return this.#on() ? getFlowApproval(this.#db, runId, stepId) : null;
	}

	decideFlowApproval(
		runId: string,
		stepId: string,
		decision: FlowDecision,
	): FlowApproval | FlowRefusal {
		if (!this.#on()) return OFF;
		return this.#write(() => decideFlowApproval(this.#db, runId, stepId, decision, Date.now()));
	}

	closeFlowApproval(runId: string, stepId: string): FlowApproval | null {
		return this.#write(() => closeFlowApproval(this.#db, runId, stepId));
	}

	/** A secret's value for one request to `origin`. The caller keeps it out of every record. */
	async flowSecret(ref: FlowSecretRef, origin: string): Promise<{ value: string } | FlowRefusal> {
		if (!this.#on()) return OFF;
		const parsed = zodParse(flowSecretRef, ref);
		const found = this.#write(() => flowSecretFor(this.#db, parsed, origin));
		if ("status" in found) return found;
		const value = await this.#open(secretPlace(parsed.envSetId, parsed.name), found.sealed);
		if (value === null) return { status: "refused", message: `${parsed.name} cannot be opened` };
		return { value };
	}
}
