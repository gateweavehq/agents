/**
 * The cross-run ledger of MCP gateway calls. Rows are metadata only and idempotent by trace-span
 * id: the private trace still lives in the conversation, while this operational index outlives it.
 */
import {
	searchKey,
	TOOL_CALL_EXPORT_LIMIT,
	TOOL_CALLS_PER_PAGE,
	type ToolCall,
	type ToolCallCursor,
	type ToolCallFilter,
	type ToolCallReport,
} from "@gateweave/agents-model";
import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { agents, runs, toolCalls } from "./db/schema";
import type { Db } from "./state";

/** Records one chunk of a run's gateway calls. Returns false when there is no such run. */
export function recordToolCalls(db: Db, runId: string, calls: readonly ToolCallReport[]): boolean {
	const run = db.select({ id: runs.id }).from(runs).where(eq(runs.id, runId)).get();
	if (!run) return false;
	for (const call of calls) {
		db.insert(toolCalls)
			.values({
				id: call.id,
				runId,
				server: call.server,
				tool: call.tool,
				step: call.step,
				status: call.status,
				startedAt: call.startedAt,
				endedAt: call.endedAt,
				inputBytes: call.inputBytes,
				outputBytes: call.outputBytes,
				ruleId: call.ruleId ?? null,
				ruleEffect: call.ruleEffect ?? null,
			})
			.onConflictDoNothing()
			.run();
	}
	return true;
}

/**
 * Calls newest first. `startedBy` is the visibility restriction of the Runs page: owners and
 * admins omit it and see the workspace's calls; members always pass their own user id.
 */
export function listToolCalls(
	db: Db,
	{
		startedBy,
		filter = {},
		limit = TOOL_CALLS_PER_PAGE,
	}: { startedBy?: string; filter?: ToolCallFilter; limit?: number },
): ToolCall[] {
	const conditions = [
		startedBy === undefined ? undefined : eq(runs.startedBy, startedBy),
		filter.status === undefined ? undefined : eq(toolCalls.status, filter.status),
		filter.search ? searchCondition(db, filter.search) : undefined,
		filter.before === undefined ? undefined : beforeCursor(filter.before),
	];
	return db
		.select({
			id: toolCalls.id,
			runId: toolCalls.runId,
			agentId: runs.agentId,
			agentName: agents.name,
			server: toolCalls.server,
			tool: toolCalls.tool,
			step: toolCalls.step,
			status: toolCalls.status,
			startedAt: toolCalls.startedAt,
			endedAt: toolCalls.endedAt,
			inputBytes: toolCalls.inputBytes,
			outputBytes: toolCalls.outputBytes,
			ruleId: toolCalls.ruleId,
			ruleEffect: toolCalls.ruleEffect,
		})
		.from(toolCalls)
		.innerJoin(runs, eq(runs.id, toolCalls.runId))
		.innerJoin(agents, eq(agents.id, runs.agentId))
		.where(and(...conditions))
		.orderBy(desc(toolCalls.startedAt), desc(toolCalls.id))
		.limit(limit)
		.all();
}

/** The newest matching calls for export, bounded so one response cannot scan without end. */
export function exportToolCalls(
	db: Db,
	{ startedBy, filter = {} }: { startedBy?: string; filter?: Omit<ToolCallFilter, "before"> },
): ToolCall[] {
	return listToolCalls(db, { startedBy, filter, limit: TOOL_CALL_EXPORT_LIMIT });
}

function beforeCursor(before: ToolCallCursor) {
	return or(
		lt(toolCalls.startedAt, before.startedAt),
		and(eq(toolCalls.startedAt, before.startedAt), lt(toolCalls.id, before.id)),
	);
}

/** How many words of a search are looked for apart: a statement takes no more than 100 values. */
const SEARCH_WORDS = 20;

/** Every word typed is in the agent's name, the server or the tool, in any order. */
function searchCondition(db: Db, search: string) {
	const typed = search.trim().split(/\s+/);
	// Words past the limit stay together as one, so that a long search never finds more.
	const words =
		typed.length > SEARCH_WORDS
			? [...typed.slice(0, SEARCH_WORDS - 1), typed.slice(SEARCH_WORDS - 1).join(" ")]
			: typed;
	// Agents' names are matched here, folded (`searchKey`): SQLite's lower folds only ASCII, so
	// "isik" would miss "Işık" and "IŞIK" "ışık". A workspace has few agents.
	const names = db
		.select({ id: agents.id, name: agents.name })
		.from(agents)
		.all()
		.map(({ id, name }) => ({ id, key: searchKey(name) }));
	return and(
		...words.map((word) => {
			const sought = searchKey(word);
			const named = names.filter(({ key }) => key.includes(sought)).map(({ id }) => id);
			// Not LIKE: SQLite in a Durable Object refuses a pattern of more than 50 bytes.
			return or(
				sql`${agents.id} IN (SELECT value FROM json_each(${JSON.stringify(named)}))`,
				sql`instr(lower(${toolCalls.server}), lower(${word})) > 0`,
				sql`instr(lower(${toolCalls.tool}), lower(${word})) > 0`,
			);
		}),
	);
}
