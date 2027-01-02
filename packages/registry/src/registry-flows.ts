import type {
	Flow,
	FlowRun,
	FlowRunDetail,
	FlowSave,
	FlowStart,
	FlowSummary,
} from "@gateweave/agents-model";
import { flowEnabled, registryRowId as rowId } from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import {
	type FlowRefusal,
	getFlow,
	getFlowRun,
	listFlowRuns,
	listFlows,
	saveFlow,
	setFlowEnabled,
	startFlowRun,
} from "./flows";
import { setterName } from "./inline-checks";
import type { Db } from "./state";

type Write = <T>(fn: () => T) => T;

const OFF: FlowRefusal = { status: "refused", message: "Flows are off on this server" };

/**
 * The flows RPC area of one registry. Everything here is closed unless the server's `FLOWS`
 * variable is "1": it reads nothing and writes nothing.
 */
export class RegistryFlows {
	readonly #db: Db;
	readonly #write: Write;
	readonly #on: () => boolean;

	constructor({ db, write, on }: { db: Db; write: Write; on: () => boolean }) {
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
}
