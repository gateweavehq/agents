/**
 * The trace of each run, kept in the conversation's own SQLite next to its messages: one span per
 * model request, with its timing, tokens, estimated cost and AI Gateway log id, one per call to a
 * tool, one per MCP server the turn connected to, and one per edge of a team it took, with the run
 * that started. The registry gets the sum and the metadata of gateway MCP calls when the run ends
 * (`RunFinish`); the trace itself stays here, private like the conversation, and goes when the
 * conversation is deleted.
 */
import {
	type ConnectSpan,
	countWouldRefuse,
	type EdgeSpan,
	type ModelSpan,
	RELEASE_SCRIPT_PROVIDER,
	type RequestTokens,
	type RunFinish,
	type RunProvider,
	type RunSpan,
	type RunStatus,
	requestCost,
	type TeamEdgeKind,
	TOOL_CALL_REPORT_CHUNK,
	type ToolCallReport,
	type ToolSpan,
	type WouldRefuseCounts,
} from "@gateweave/agents-model";
import type { StepResult, ToolSet } from "ai";
import type { MeteredRequest } from "./meter";

type SqlValue = string | number | boolean | null;

/** The Agents SDK's `this.sql`: a synchronous query on the Durable Object's SQLite. */
export type Sql = <T = Record<string, SqlValue>>(
	strings: TemplateStringsArray,
	...values: SqlValue[]
) => T[];

type Base = "id" | "kind" | "step" | "status" | "startedAt" | "endedAt";

/** What each kind of span records besides its timing, as JSON in `attributes`. */
type ModelAttributes = Omit<ModelSpan, Base>;
type ToolAttributes = Omit<ToolSpan, Base>;
type ConnectAttributes = Omit<ConnectSpan, Base>;
type EdgeAttributes = Omit<EdgeSpan, Base>;

interface SpanRow {
	id: string;
	kind: RunSpan["kind"];
	step: number;
	status: RunSpan["status"];
	started_at: number;
	ended_at: number | null;
	attributes: string;
}

/** A model request that answered: the model, its tokens, and how it ended. */
export interface EndedRequest {
	model: string;
	tokens: RequestTokens;
	finishReason: string | null;
	firstTokenMs: number | null;
	gatewayLogId: string | null;
	/** Whether the tokens are several requests' together, which `requestCost` prices apart. */
	summed?: boolean;
}

/** AI Gateway's id for a request's log entry, on its response. */
const GATEWAY_LOG_ID = "cf-aig-log-id";

/** Creates the trace's tables unless they exist. Cheap enough to run on every wake. */
export function createTraceTables(sql: Sql): void {
	sql`CREATE TABLE IF NOT EXISTS trace_runs (
		id TEXT PRIMARY KEY,
		status TEXT NOT NULL,
		started_at INTEGER NOT NULL,
		ended_at INTEGER
	)`;
	sql`CREATE TABLE IF NOT EXISTS trace_spans (
		id TEXT PRIMARY KEY,
		run_id TEXT NOT NULL,
		kind TEXT NOT NULL,
		step INTEGER NOT NULL,
		status TEXT NOT NULL,
		started_at INTEGER NOT NULL,
		ended_at INTEGER,
		attributes TEXT NOT NULL
	)`;
	sql`CREATE INDEX IF NOT EXISTS trace_spans_run_idx ON trace_spans (run_id, step)`;
	// Chunks waiting for the workspace registry. Their content is metadata, like the ledger they feed.
	sql`CREATE TABLE IF NOT EXISTS trace_tool_call_outbox (
		run_id TEXT NOT NULL,
		chunk_index INTEGER NOT NULL,
		calls TEXT NOT NULL,
		PRIMARY KEY (run_id, chunk_index)
	)`;
}

interface TurnTargets {
	tainted: boolean;
	trusted: Set<string>;
	buildTrusted?: () => Promise<void>;
	source?: () => { trusted: string[]; texts: string[] };
	mode: "log" | "enforce";
	anyTarget: boolean;
}

/** Records one run as it happens. Each method writes at once, so a restart loses nothing. */
export class RunRecorder {
	readonly #sql: Sql;
	readonly #model: { provider: RunProvider; model: string };
	readonly runId: string;
	/**
	 * One random opaque value for the run, never its internal id. A configured MCP server the
	 * platform operates can group what the run writes by it; the value proves nothing else.
	 */
	readonly correlation: string;
	/** The run keeps its trusted targets in memory. Only the host or domain of a flagged target reaches the trace. */
	readonly targets: TurnTargets = {
		tainted: true,
		trusted: new Set(),
		mode: "log",
		anyTarget: false,
	};
	/** The model request under way, which the tools it calls belong to. */
	#step = 0;
	/** The step the next metered request takes. */
	#metered = 0;
	#finished = false;

	constructor(
		sql: Sql,
		runId: string,
		model: { provider: RunProvider; model: string },
		now = Date.now(),
	) {
		this.#sql = sql;
		this.#model = model;
		this.runId = runId;
		this.correlation = crypto.randomUUID();
		sql`INSERT INTO trace_runs (id, status, started_at) VALUES (${runId}, 'running', ${now})`;
	}

	stepStarted(step: number, now = Date.now()): void {
		this.#step = step;
		const attributes: ModelAttributes = {
			model: this.#model.model,
			inputTokens: 0,
			outputTokens: 0,
			cachedInputTokens: 0,
			cost: 0,
			finishReason: null,
			firstTokenMs: null,
			gatewayLogId: null,
			error: null,
		};
		this.#insert("model", step, attributes, now);
	}

	stepEnded(result: StepResult<ToolSet>, now = Date.now()): void {
		const { usage } = result;
		this.requestEnded(
			result.stepNumber,
			{
				model: result.response.modelId || this.#model.model,
				tokens: {
					input: usage.inputTokens ?? 0,
					output: usage.outputTokens ?? 0,
					cacheRead: usage.inputTokenDetails.cacheReadTokens ?? 0,
					cacheWrite: usage.inputTokenDetails.cacheWriteTokens ?? 0,
				},
				finishReason: result.finishReason,
				firstTokenMs:
					result.performance.timeToFirstOutputMs === undefined
						? null
						: Math.round(result.performance.timeToFirstOutputMs),
				gatewayLogId: result.response.headers?.[GATEWAY_LOG_ID] ?? null,
			},
			now,
		);
	}

	/**
	 * A model request that answered, however the turn made it: through the AI SDK (`stepEnded`), or
	 * as an engine in the sandbox reports it (`./engines.ts`).
	 */
	requestEnded(step: number, request: EndedRequest, now = Date.now()): void {
		const { model, tokens } = request;
		const { provider } = this.#model;
		const attributes: ModelAttributes = {
			model,
			inputTokens: tokens.input,
			outputTokens: tokens.output,
			cachedInputTokens: tokens.cacheRead,
			cacheWriteInputTokens: tokens.cacheWrite,
			cost:
				provider === RELEASE_SCRIPT_PROVIDER
					? 0
					: (requestCost(provider, model, tokens, now, request.summed) ??
						requestCost(provider, this.#model.model, tokens, now, request.summed)),
			finishReason: request.finishReason,
			firstTokenMs: request.firstTokenMs,
			gatewayLogId: request.gatewayLogId,
			error: null,
		};
		this.#endStep(step, request.finishReason === "error" ? "error" : "ok", attributes, now);
	}

	/** A request that failed before the model answered, with why in the app's words. */
	stepFailed(step: number, error: string, now = Date.now()): void {
		this.#endStep(step, "error", { error }, now);
	}

	/**
	 * A request for the model that left the sandbox (`./meter.ts`). Each gets the next step, and
	 * the tools the engine calls after it belong to it. Returns the step.
	 */
	meteredStarted(now = Date.now()): number {
		const step = this.#metered++;
		this.stepStarted(step, now);
		return step;
	}

	/** The end of a request `meteredStarted` began, with what its answer reported. */
	meteredEnded(step: number, request: MeteredRequest, now = Date.now()): void {
		const ended: EndedRequest = {
			model: request.model ?? this.#model.model,
			tokens: request.tokens,
			finishReason: request.finishReason,
			firstTokenMs: request.firstTokenMs,
			gatewayLogId: request.gatewayLogId,
		};
		this.requestEnded(step, ended, now);
		// A failed request keeps what it used, which costs money too, and says why it failed.
		if (request.error !== null) this.#endStep(step, "error", { error: request.error }, now);
	}

	/** Starts connecting to an MCP server. Returns the span's id. */
	serverConnecting(server: string, now = Date.now()): string {
		const attributes: ConnectAttributes = { server, tools: null, error: null };
		return this.#insert("connect", 0, attributes, now);
	}

	serverConnected(
		span: string,
		tools: number,
		definitionBytes: number | null = null,
		now = Date.now(),
	): void {
		this.#end(span, "ok", { tools, definitionBytes }, now);
	}

	serverFailed(span: string, error: string, now = Date.now()): void {
		this.#end(span, "error", { error }, now);
	}

	/** A server the turn goes on without, as `problem` says, before trying to connect. */
	serverLeftOut(server: string, problem: string, now = Date.now()): void {
		this.serverFailed(this.serverConnecting(server, now), problem, now);
	}

	/** Starts a call to a tool, in the model request it came from. Returns the span's id. */
	toolStarted(
		server: string,
		tool: string,
		inputBytes: number,
		now = Date.now(),
		mcp = false,
	): string {
		const attributes: ToolAttributes = {
			server,
			tool,
			inputBytes,
			outputBytes: null,
			error: null,
			...(mcp ? { mcp: true } : {}),
		};
		return this.#insert("tool", this.#stepAt(now), attributes, now);
	}

	/**
	 * The model request a tool that started at `at` belongs to: the latest that had started by
	 * then. An engine can report a call late, once it has its result, as OpenCode does, by which
	 * time a subagent's requests may have started newer steps.
	 */
	#stepAt(at: number): number {
		const [latest] = this.#sql<{ step: number }>`
			SELECT step FROM trace_spans
			WHERE run_id = ${this.runId} AND kind = 'model' AND started_at <= ${at}
			ORDER BY started_at DESC, step DESC LIMIT 1`;
		if (latest) return latest.step;
		// A start set back past every request, as when its time is only an estimate: the first
		// request after it.
		const [next] = this.#sql<{ step: number }>`
			SELECT step FROM trace_spans
			WHERE run_id = ${this.runId} AND kind = 'model'
			ORDER BY started_at, step LIMIT 1`;
		return next?.step ?? this.#step;
	}

	toolEnded(
		span: string,
		outcome: {
			outputBytes?: number;
			error: string | null;
			target?: ToolSpan["target"];
			/** The rule that refused the call: id and effect only, never its conditions. */
			rule?: { id: string; effect: "refuse" | "allow" | "limit" };
		},
		now = Date.now(),
		taints = true,
	): void {
		this.targets.tainted ||= taints;
		const status =
			(outcome.target && this.targets.mode === "enforce") || outcome.rule !== undefined
				? "refused"
				: outcome.error === null
					? "ok"
					: "error";
		const { rule, ...rest } = outcome;
		this.#end(
			span,
			status,
			{ ...rest, ...(rule ? { ruleId: rule.id, ruleEffect: rule.effect } : {}) },
			now,
		);
	}

	/** Starts a call over a team's edge, in the model request under way. Returns the span's id. */
	edgeStarted(
		edge: TeamEdgeKind,
		to: string,
		now = Date.now(),
		target?: EdgeSpan["target"],
	): string {
		const attributes: EdgeAttributes = {
			edge,
			to,
			childRunId: null,
			error: null,
			...(target && { target }),
		};
		return this.#insert("edge", this.#step, attributes, now);
	}

	edgeRefused(span: string): void {
		this.#end(span, "refused", { error: "The target has no trusted source" }, Date.now());
	}

	/** Ends a call over an edge, with the run it started, and why it failed when it did. */
	edgeEnded(
		span: string,
		outcome: { childRunId: string | null; error: string | null },
		now = Date.now(),
	): void {
		this.targets.tainted = true;
		this.#end(span, outcome.error === null ? "ok" : "error", outcome, now);
	}

	/**
	 * Ends the run, once. Returns what the registry should record, or null when the run had ended
	 * already, since a turn can report its end through more than one callback.
	 */
	finish(status: Exclude<RunStatus, "running">, error: string | null, now = Date.now()) {
		if (this.#finished) return null;
		this.#finished = true;
		return closeRun(this.#sql, this.runId, status, error, now);
	}

	#endStep(
		step: number,
		status: "ok" | "error",
		attributes: Partial<ModelAttributes>,
		now: number,
	): void {
		const [span] = this.#sql<{ id: string }>`
			SELECT id FROM trace_spans WHERE run_id = ${this.runId} AND kind = 'model' AND step = ${step}`;
		if (span) this.#end(span.id, status, attributes, now);
	}

	#insert(kind: RunSpan["kind"], step: number, attributes: object, now: number): string {
		const id = crypto.randomUUID();
		this.#sql`INSERT INTO trace_spans (id, run_id, kind, step, status, started_at, attributes)
			VALUES (${id}, ${this.runId}, ${kind}, ${step}, 'running', ${now},
				${JSON.stringify(attributes)})`;
		return id;
	}

	/** Ends a span, merging `attributes` into what it recorded. */
	#end(
		id: string,
		status: Exclude<RunSpan["status"], "running">,
		attributes: object,
		now: number,
	): void {
		const [span] = this.#sql<{ attributes: string }>`
			SELECT attributes FROM trace_spans WHERE id = ${id}`;
		if (!span) return;
		const merged = { ...(JSON.parse(span.attributes) as object), ...attributes };
		this.#sql`UPDATE trace_spans
			SET status = ${status}, ended_at = ${now}, attributes = ${JSON.stringify(merged)}
			WHERE id = ${id}`;
	}
}

/**
 * Writes a run that has already ended, with its spans, as a recorder would have left them: for the
 * app's public demo, whose sample runs were never run. Nothing calls it on any other deployment.
 */
export function recordPastRun(
	sql: Sql,
	run: { id: string; status: Exclude<RunStatus, "running">; startedAt: number; endedAt: number },
	spans: readonly RunSpan[],
): void {
	sql`INSERT INTO trace_runs (id, status, started_at, ended_at)
		VALUES (${run.id}, ${run.status}, ${run.startedAt}, ${run.endedAt})`;
	for (const span of spans) {
		const { id, kind, step, status, startedAt, endedAt, ...attributes } = span;
		sql`INSERT INTO trace_spans (id, run_id, kind, step, status, started_at, ended_at, attributes)
			VALUES (${id}, ${run.id}, ${kind}, ${step}, ${status}, ${startedAt}, ${endedAt},
				${JSON.stringify(attributes)})`;
	}
}

type ClosedRun = Required<RunFinish> & { wouldRefuse: WouldRefuseCounts };

function toolCallReports(trace: RunSpan[]): ToolCallReport[] {
	return trace.flatMap((span) => {
		if (span.kind !== "tool" || span.mcp !== true) return [];
		if (
			span.status !== "ok" &&
			span.status !== "error" &&
			span.status !== "would_refuse" &&
			span.status !== "refused"
		)
			return [];
		return [
			{
				id: span.id,
				server: span.server,
				tool: span.tool,
				step: span.step,
				status:
					span.status === "ok" && span.target?.decision === "would_refuse"
						? "would_refuse"
						: span.status,
				startedAt: span.startedAt,
				endedAt: span.endedAt,
				inputBytes: span.inputBytes,
				outputBytes: span.outputBytes,
				...(span.ruleId ? { ruleId: span.ruleId, ruleEffect: span.ruleEffect ?? null } : {}),
			},
		];
	});
}

function queueToolCallReports(sql: Sql, runId: string, calls: readonly ToolCallReport[]): void {
	for (let index = 0; index < calls.length; index += TOOL_CALL_REPORT_CHUNK) {
		sql`INSERT OR IGNORE INTO trace_tool_call_outbox (run_id, chunk_index, calls)
			VALUES (${runId}, ${index / TOOL_CALL_REPORT_CHUNK},
				${JSON.stringify(calls.slice(index, index + TOOL_CALL_REPORT_CHUNK))})`;
	}
}

export interface PendingToolCallReport {
	runId: string;
	chunkIndex: number;
	calls: ToolCallReport[];
}

/** Chunks one wake uploads before yielding; each chunk is already bounded by the model schema. */
export const TOOL_CALL_REPORT_PAGE_CHUNKS = 8;

/** Registry chunks still waiting in this conversation, oldest run first, bounded to one page. */
export function pendingToolCallReports(
	sql: Sql,
	runId?: string,
	limit = TOOL_CALL_REPORT_PAGE_CHUNKS,
): PendingToolCallReport[] {
	const rows =
		runId === undefined
			? sql<{ run_id: string; chunk_index: number; calls: string }>`
				SELECT run_id, chunk_index, calls FROM trace_tool_call_outbox
				ORDER BY run_id, chunk_index LIMIT ${limit}`
			: sql<{ run_id: string; chunk_index: number; calls: string }>`
				SELECT run_id, chunk_index, calls FROM trace_tool_call_outbox
				WHERE run_id = ${runId} ORDER BY chunk_index LIMIT ${limit}`;
	return rows.map((row) => ({
		runId: row.run_id,
		chunkIndex: row.chunk_index,
		// Written by `queueToolCallReports` in this module only.
		calls: JSON.parse(row.calls) as ToolCallReport[],
	}));
}

/** Whether any registry chunk is waiting, without materializing or parsing the outbox. */
export function hasPendingToolCallReports(sql: Sql): boolean {
	return sql<{ run_id: string }>`SELECT run_id FROM trace_tool_call_outbox LIMIT 1`.length > 0;
}

/** Drops one chunk only after the registry has taken it; a retried upload is idempotent there. */
export function completeToolCallReport(sql: Sql, runId: string, chunkIndex: number): void {
	sql`DELETE FROM trace_tool_call_outbox WHERE run_id = ${runId} AND chunk_index = ${chunkIndex}`;
}

/** Closes a run and its open spans, and sums it up for the registry. */
function closeRun(
	sql: Sql,
	runId: string,
	status: Exclude<RunStatus, "running">,
	error: string | null,
	endedAt: number,
): ClosedRun {
	if (error === null) {
		sql`UPDATE trace_spans SET status = 'error', ended_at = ${endedAt}
			WHERE run_id = ${runId} AND status = 'running'`;
	} else {
		sql`UPDATE trace_spans SET status = 'error', ended_at = ${endedAt},
			attributes = json_set(attributes, '$.error', ${error})
			WHERE run_id = ${runId} AND status = 'running'`;
	}
	sql`UPDATE trace_runs SET status = ${status}, ended_at = ${endedAt} WHERE id = ${runId}`;
	const trace = readTrace(sql, runId);
	queueToolCallReports(sql, runId, toolCallReports(trace));
	// Only model requests use tokens and cost money.
	const spans = trace.filter((span) => span.kind === "model");
	const sum = (pick: (span: ModelSpan) => number) =>
		spans.reduce((total, span) => total + pick(span), 0);
	return {
		status,
		error,
		steps: spans.length,
		wouldRefuse: countWouldRefuse(trace),
		inputTokens: sum((span) => span.inputTokens),
		outputTokens: sum((span) => span.outputTokens),
		cachedInputTokens: sum((span) => span.cachedInputTokens),
		// One request without prices leaves the whole run without an estimate.
		cost: spans.some((span) => span.cost === null) ? null : sum((span) => span.cost ?? 0),
		endedAt,
	};
}

/** What a run a restart cut short says on its page: true for a person's chat and for the others. */
export const CUT_BY_RESTART =
	"Cut off when the agent's server restarted. A person's chat goes on by itself; a run for a trigger, a check or a team is not run again, as what it had already done cannot be known.";

/**
 * Closes the runs a restart cut short, as interrupted, at the last moment the trace saw them
 * move. Returns each one's summary for the registry.
 */
export function closeInterruptedRuns(sql: Sql): { runId: string; finish: ClosedRun }[] {
	const open = sql<{ id: string; started_at: number }>`
		SELECT id, started_at FROM trace_runs WHERE status = 'running'`;
	return open.map(({ id, started_at }) => {
		const [last] = sql<{ at: number | null }>`
			SELECT max(coalesce(ended_at, started_at)) AS at FROM trace_spans WHERE run_id = ${id}`;
		const endedAt = Math.max(started_at, last?.at ?? started_at);
		return { runId: id, finish: closeRun(sql, id, "interrupted", CUT_BY_RESTART, endedAt) };
	});
}

/**
 * A run's spans in order, or none when this conversation has no such run: by model request, and
 * within one, connecting first, then the request, then the tools it called and the edges it took.
 */
export function readTrace(sql: Sql, runId: string): RunSpan[] {
	return sql<SpanRow>`
		SELECT id, kind, step, status, started_at, ended_at, attributes FROM trace_spans
		WHERE run_id = ${runId}
		ORDER BY step, CASE kind WHEN 'connect' THEN 0 WHEN 'model' THEN 1 ELSE 2 END, started_at`.map(
		(row) =>
			({
				id: row.id,
				kind: row.kind,
				step: row.step,
				status: row.status,
				startedAt: row.started_at,
				endedAt: row.ended_at,
				// Written by this module only, in the shape of the span's kind.
				...JSON.parse(row.attributes),
			}) as RunSpan,
	);
}
