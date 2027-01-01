import {
	registryRowId as id,
	type ProviderRefusal,
	RELEASE_SCRIPT_PROVIDER,
	type Run,
	type RunCursor,
	type RunUsage,
	runCursor,
	type ToolCall,
	type ToolCallFilter,
	type ToolCallReport,
	type TotaledRun,
	toolCallFilter,
	toolCallReportBatch,
} from "@gateweave/agents-model";
import { zodParse } from "@gateweave/agents-model/schema";
import * as v from "valibot";
import {
	conversationParties,
	earlierPress,
	releasePress,
	STILL_STARTING,
	startReplay,
} from "./conversations";
import { requestId, wholeNumber } from "./inline-checks";
import { getAgent } from "./queries";
import { activeRuns, getRun, listNestedRuns, listReplays, listRuns, runUsage } from "./runs";
import type { Db } from "./state";
import {
	exportToolCalls as readToolCallExport,
	listToolCalls as readToolCalls,
	recordToolCalls as writeToolCalls,
} from "./tool-calls";
import { undeliveredTrackReports } from "./track-report-outbox";
import { refused } from "./turn-refusals";

type Write = <T>(fn: () => T) => T;
type WithExpiredRuns = <T>(read: () => T) => T;
type IdleMinutes = () => number;

/** The run inspection, replay and gateway tool-call RPC area of one registry. */
export class RegistryRunInspection {
	readonly #db: Db;
	readonly #write: Write;
	readonly #withExpiredRuns: WithExpiredRuns;
	readonly #idleMinutes: IdleMinutes;

	constructor({
		db,
		write,
		withExpiredRuns,
		idleMinutes,
	}: {
		db: Db;
		write: Write;
		withExpiredRuns: WithExpiredRuns;
		idleMinutes: IdleMinutes;
	}) {
		this.#db = db;
		this.#write = write;
		this.#withExpiredRuns = withExpiredRuns;
		this.#idleMinutes = idleMinutes;
	}

	/**
	 * The latest runs people's messages started, a page at a time, with the runs nested under each
	 * in its total; one member's with `startedBy`.
	 */
	listRuns(options: { startedBy?: string; before?: RunCursor } = {}): TotaledRun[] {
		const startedBy = zodParse(v.optional(id), options.startedBy);
		const before = zodParse(v.optional(runCursor), options.before);
		return this.#withExpiredRuns(() =>
			listRuns(this.#db, { startedBy, before }, this.#idleMinutes()),
		);
	}

	getRun(runId: string): TotaledRun | null {
		const run = zodParse(id, runId);
		return this.#withExpiredRuns(() => {
			const found = getRun(this.#db, run, this.#idleMinutes());
			return found && undeliveredTrackReports(this.#db, [run]).has(run)
				? { ...found, reportUndelivered: true }
				: found;
		});
	}

	/** Records one chunk of a run's gateway MCP calls. Idempotent by trace-span id. */
	recordToolCalls(runId: string, calls: ToolCallReport[]): boolean {
		const run = zodParse(id, runId);
		const batch = zodParse(toolCallReportBatch, calls);
		if (batch.length === 0) return true;
		return this.#write(() => writeToolCalls(this.#db, run, batch));
	}

	/** Cross-run gateway MCP calls, newest first, with the same member visibility as run usage. */
	listToolCalls(options: { startedBy?: string; filter?: ToolCallFilter } = {}): ToolCall[] {
		const startedBy = zodParse(v.optional(id), options.startedBy);
		const filter = zodParse(v.optional(toolCallFilter), options.filter) ?? {};
		return readToolCalls(this.#db, { startedBy, filter });
	}

	/** The newest matching gateway MCP calls for a bounded CSV export. */
	exportToolCalls(
		options: { startedBy?: string; filter?: Omit<ToolCallFilter, "before"> } = {},
	): ToolCall[] {
		const startedBy = zodParse(v.optional(id), options.startedBy);
		const parsed = zodParse(v.optional(toolCallFilter), options.filter) ?? {};
		const { before: _, ...filter } = parsed;
		return readToolCallExport(this.#db, { startedBy, filter });
	}

	/**
	 * Starts a conversation that replays a run from its model request `step`, for the runtime
	 * to fill with the run's conversation up to there and answer with the agent as it is now. Only
	 * whoever started a run may replay it, since that copies their conversation's words, and an owner
	 * or admin (`admin`) a trigger's run, whose words they read on the run already. A run of an engine
	 * in the sandbox is refused: its session lives in the CLI.
	 */
	replayRun(
		runId: string,
		step: number,
		member: string,
		admin: boolean,
		pressKey?: string,
	): { conversationId: string; runId?: string } | ProviderRefusal {
		const run = getRun(this.#db, zodParse(id, runId), this.#idleMinutes());
		const at = zodParse(wholeNumber, step);
		const by = zodParse(id, member);
		if (!run || (run.startedBy !== by && !(admin === true && run.triggerId !== null))) {
			return refused("Only whoever started a run can replay it, and owners and admins a trigger's");
		}
		if (run.provider === RELEASE_SCRIPT_PROVIDER)
			return refused("Scripted releases cannot be replayed");
		if (run.parentRunId !== null) {
			return refused("This run was a turn a team's edge asked for: replay the run at the top");
		}
		if (run.conversationId === null) {
			return refused("Its conversation was deleted, so there is nothing to replay");
		}
		if (run.status === "running") return refused("Wait for the run to end before replaying it");
		if (at >= Math.max(run.steps, 1)) return refused("The run has no such step");
		const agent = getAgent(this.#db, run.agentId);
		if (!agent?.definition) return refused(`${run.agentName} was removed, so it cannot answer`);
		if (agent.definition.engine !== "gateweave") {
			return refused(
				`${agent.agent.name} runs in the sandbox's ${agent.definition.engine}, whose runs cannot be replayed yet`,
			);
		}
		if (agent.definition.files) {
			return refused(
				`${agent.agent.name} works on files without a sandbox, whose runs cannot be replayed yet`,
			);
		}
		const { conversationId } = run;
		// A replay is an ordinary run, which could publish what a case run must not.
		if (conversationParties(this.#db, conversationId)?.caseOf != null) {
			return refused("A case run cannot be replayed: run the case again");
		}
		const press = pressKey === undefined ? undefined : zodParse(requestId, pressKey);
		// Looked up and claimed in one write, so of two presses at once one starts the run.
		return this.#write(() => {
			const earlier = press && earlierPress(this.#db, by, press, Date.now());
			if (earlier === "starting") return refused(STILL_STARTING);
			if (earlier) return earlier;
			const started = startReplay(
				this.#db,
				{ id: run.id, agentId: run.agentId, conversationId },
				by,
				Date.now(),
				press,
			);
			if (!started) return refused(`${run.agentName} was removed, so it cannot answer`);
			return { conversationId: started.id };
		});
	}

	releasePress(conversationId: string, member: string): void {
		const conversation = zodParse(id, conversationId);
		const by = zodParse(id, member);
		this.#write(() => releasePress(this.#db, conversation, by));
	}

	/** The runs that replay a run, oldest first. */
	listReplays(runId: string): TotaledRun[] {
		return listReplays(this.#db, zodParse(id, runId), this.#idleMinutes());
	}

	/** The runs one run called over its team's edges, in the order it called them. */
	listNestedRuns(runId: string): TotaledRun[] {
		const run = zodParse(id, runId);
		return this.#withExpiredRuns(() => listNestedRuns(this.#db, run, this.#idleMinutes()));
	}

	/**
	 * The runs still going in one of the member's conversations, nested ones included, for the chat
	 * to show who is at work. Null when the conversation is not theirs, or not one a person had.
	 */
	activeRuns(conversationId: string, startedBy: string): Run[] | null {
		const conversation = zodParse(id, conversationId);
		const member = zodParse(id, startedBy);
		const parties = conversationParties(this.#db, conversation);
		if (!parties || parties.startedBy !== member || parties.rootId !== null) return null;
		return this.#withExpiredRuns(() => activeRuns(this.#db, conversation, this.#idleMinutes()));
	}

	/** What runs used since `since`, a time. */
	runUsage(since: number): RunUsage {
		const from = zodParse(wholeNumber, since);
		return this.#withExpiredRuns(() => runUsage(this.#db, from));
	}
}
