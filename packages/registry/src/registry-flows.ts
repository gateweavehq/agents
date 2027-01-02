import type {
	DeletedFlow,
	Flow,
	FlowApproval,
	FlowDecision,
	FlowEntry,
	FlowRun,
	FlowRunDetail,
	FlowSave,
	FlowSecretRef,
	FlowStart,
	FlowStarts,
	FlowSummary,
	TriggerHeaders,
} from "@gateweave/agents-model";
import { flowEnabled, flowSecretRef, registryRowId as rowId } from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import { secretPlace } from "./environment";
import {
	beginFlowStep,
	closeFlowApproval,
	decideFlowApproval,
	deleteFlow,
	endFlowRun,
	endFlowStep,
	type FlowDeletion,
	type FlowRefusal,
	type FlowStepEnd,
	flowSecretFor,
	flowStarts,
	flowWebhook,
	getDeletedFlow,
	getFlow,
	getFlowApproval,
	getFlowRun,
	hasOpenFlowRuns,
	listDeletedFlows,
	listFlowEntries,
	listFlowRuns,
	listFlows,
	nextFlowScheduleAt,
	openFlowRuns,
	requestFlowApproval,
	saveFlow,
	setFlowEnabled,
	setFlowWebhookSecret,
	startFlowRun,
	startScheduledFlows,
	stopFlowRun,
} from "./flows";
import { stateDigest } from "./hash";
import { setterName } from "./inline-checks";
import { admitFlowTask, type OutsideAdmission, stopFlowTasks } from "./outside-tasks";
import { triggerDelivery } from "./registry-do-checks";
import type { Db } from "./state";
import { newTriggerSecret, verifyDelivery } from "./triggers";

/** Says whether a run's instance is there (`kept`) or gone for good (`lost`). */
export type KeepFlowRun = (run: Pick<FlowRun, "id" | "state">) => Promise<"kept" | "lost">;

type LookedAt = { get: () => number | undefined; put: (at: number) => void };
type Write = <T>(fn: () => T) => T;
type OpenSecret = (place: string, sealed: string) => Promise<string | null>;
/** The value sealed to `place`, or why nothing can be sealed on this server. */
type SealSecret = (place: string, value: string) => Promise<{ sealed: string } | FlowRefusal>;

/** What came of a delivery to a flow's webhook. */
export type FlowDelivery =
	| { status: "run"; run: Pick<FlowRunDetail, "id" | "state"> }
	| { status: "unauthorized" | "not_found" | "skipped" }
	| { status: "refused" | "limited" | "too_large"; message: string };

/** A run a person stopped, and the conversations of its agents that are still at work. */
export interface StoppedFlowRun {
	run: FlowRunDetail;
	conversations: string[];
}

const webhookPlace = (flowId: string) => `flow-webhook:${flowId}`;
/** How often the runs that have not ended are looked after. */
const LOOK_EVERY = 5 * 60_000;
/** A run younger than this may not have its instance yet. */
const SETTLE = 60_000;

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
	readonly #seal: SealSecret;
	/** When the open runs were last looked after; kept, as the registry sleeps between. */
	readonly #looked: LookedAt;

	constructor({
		db,
		write,
		on,
		open,
		seal,
		looked,
	}: {
		db: Db;
		write: Write;
		on: () => boolean;
		open: OpenSecret;
		seal: SealSecret;
		looked: LookedAt;
	}) {
		this.#looked = looked;
		this.#seal = seal;
		this.#open = open;
		this.#db = db;
		this.#write = write;
		this.#on = on;
	}

	listFlows(): FlowSummary[] {
		return this.#on() ? listFlows(this.#db) : [];
	}

	listFlowEntries(): FlowEntry[] {
		return this.#on() ? listFlowEntries(this.#db) : [];
	}

	flowStarts(flowId: string): FlowStarts | null {
		return this.#on() ? flowStarts(this.#db, zodParse(rowId, flowId)) : null;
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

	getDeletedFlow(flowId: string): DeletedFlow | null {
		return this.#on() ? getDeletedFlow(this.#db, zodParse(rowId, flowId)) : null;
	}

	listDeletedFlows(): DeletedFlow[] {
		return this.#on() ? listDeletedFlows(this.#db) : [];
	}

	deleteFlow(flowId: string): FlowSummary | FlowDeletion {
		if (!this.#on()) return { ...OFF, runs: [] };
		const id = zodParse(rowId, flowId);
		return this.#write(() => deleteFlow(this.#db, id, Date.now()));
	}

	stopFlowRun(runId: string): StoppedFlowRun | FlowRefusal {
		if (!this.#on()) return OFF;
		const id = zodParse(rowId, runId);
		return this.#write(() => {
			const run = stopFlowRun(this.#db, id, Date.now());
			return "status" in run ? run : { run, conversations: stopFlowTasks(this.#db, id) };
		});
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

	admitFlowTask(runId: string, stepId: string, task: string): OutsideAdmission {
		if (!this.#on()) return OFF;
		return this.#write(() => admitFlowTask(this.#db, runId, stepId, task, Date.now()));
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

	/** A new secret for a webhook flow, shown this once; the one before it stops working. */
	async setFlowWebhook(flowId: string): Promise<{ secret: string } | FlowRefusal> {
		if (!this.#on()) return OFF;
		const id = zodParse(rowId, flowId);
		if (!flowWebhook(this.#db, id)) {
			return { status: "refused", message: "No webhook starts this flow" };
		}
		const secret = newTriggerSecret();
		const made = await this.#seal(webhookPlace(id), secret);
		if ("status" in made) return made;
		this.#write(() => setFlowWebhookSecret(this.#db, id, made.sealed));
		return { secret };
	}

	/**
	 * Takes a delivery to a flow's webhook, which nobody signed in sends: its Standard Webhooks
	 * signature is checked with the flow's secret. One `webhook-id` starts one run.
	 */
	async receiveFlowDelivery(
		flowId: string,
		headers: TriggerHeaders,
		body: string | Uint8Array,
	): Promise<FlowDelivery> {
		if (!this.#on()) return { status: "not_found" };
		const parsed = v.safeParse(triggerDelivery, { triggerId: flowId, headers, body });
		if (!parsed.success) return { status: "unauthorized" };
		const { triggerId: id, headers: signed, body: sent } = parsed.output;
		const held = flowWebhook(this.#db, id);
		if (!held?.sealed) return { status: "not_found" };
		const secret = await this.#open(webhookPlace(id), held.sealed);
		if (secret === null || !(await verifyDelivery(secret, signed, sent, Date.now()))) {
			return { status: "unauthorized" };
		}
		const text = typeof sent === "string" ? sent : new TextDecoder().decode(sent);
		let input: unknown = text;
		try {
			input = JSON.parse(text);
		} catch {
			// Not JSON: the flow reads it as text.
		}
		const run = this.#write(() => {
			// The secret may have been replaced while it was opened.
			if (flowWebhook(this.#db, id)?.sealed !== held.sealed) return null;
			const key = `webhook:${stateDigest(signed.id)}`;
			return startFlowRun(this.#db, id, { startedBy: "webhook", input, key }, Date.now());
		});
		if (!run) return { status: "unauthorized" };
		if (!("status" in run)) return { status: "run", run: { id: run.id, state: run.state } };
		if (run.code === "off") return { status: "skipped" };
		if (run.code === "missing") return { status: "not_found" };
		if (run.code === "limit") return { status: "limited", message: run.message };
		if (run.code === "input") return { status: "too_large", message: run.message };
		return { status: "refused", message: run.message };
	}

	/** When the alarm next has a schedule to start or a run to look after. */
	nextAlarmAt(): number | null {
		if (!this.#on()) return null;
		const times = [nextFlowScheduleAt(this.#db)];
		if (hasOpenFlowRuns(this.#db)) {
			let at = this.#looked.get();
			if (at === undefined) {
				at = Date.now();
				this.#looked.put(at);
			}
			times.push(at + LOOK_EVERY);
		}
		const due = times.filter((at) => at !== null);
		return due.length > 0 ? Math.min(...due) : null;
	}

	/**
	 * Starts what is due, and looks after the runs that have not ended: `keep` makes sure one has
	 * its instance and says when that is gone for good, and such a run ends as failed, so it no
	 * longer counts as running.
	 */
	async runDue(keep: KeepFlowRun): Promise<"idle" | undefined> {
		if (!this.#on()) return "idle";
		const now = Date.now();
		const started = this.#write(() => startScheduledFlows(this.#db, now));
		const runs: { id: string; state: FlowRun["state"] }[] = started.map((id) => ({
			id,
			state: "queued",
		}));
		if (now >= (this.#looked.get() ?? 0) + LOOK_EVERY) {
			this.#looked.put(now);
			runs.push(...openFlowRuns(this.#db, now - SETTLE).filter((r) => !started.includes(r.id)));
		}
		let failed = 0;
		for (const run of runs) {
			try {
				if ((await keep(run)) === "lost") this.endFlowRun(run.id, "failed");
			} catch (error) {
				failed++;
				console.error("flows: a run could not be looked after", error);
			}
		}
		if (failed > 0) throw new Error(`${failed} flow runs could not be looked after`);
		return runs.length > 0 ? undefined : "idle";
	}
}
