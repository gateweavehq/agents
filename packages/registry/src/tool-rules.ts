/**
 * Rules on MCP tool calls. Owners and admins write them here; the runtime evaluates them in the
 * Worker (never in the sandbox) against the snapshot `beginTurn` already reads. They are a
 * guardrail, not a security boundary: a `prefix` condition is a plain string prefix, so
 * `https://a.com` also matches `https://a.com.evil.net`.
 */

import {
	TOOL_RULE_CAPS,
	TOOL_RULE_OPERATORS,
	type ToolLimitRequest,
	type ToolLimitVerdict,
	type ToolRule,
	type ToolRuleCondition,
	type ToolRuleEffect,
	utcDay,
} from "@gateweave/agents-model";
import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import {
	agents,
	assets,
	mcpToolPins,
	toolCallLimitCounters,
	toolCallLimitUses,
	toolCallRules,
} from "./db/schema";
import type { Db } from "./state";

export class ToolRuleError extends Error {}

export interface ToolRuleInput {
	agentId: string | null;
	serverAssetId: string | null;
	toolName: string | null;
	effect: ToolRuleEffect;
	/** For a `limit` rule, and no other: the calls a day it lets each agent make. */
	limit?: number | null;
	conditions: ToolRuleCondition[];
	message: string;
}

/** The operators that compare against a value; the other two only look at presence. */
const VALUED = new Set([
	"equals",
	"not_equals",
	"contains",
	"not_contains",
	"prefix",
	"not_prefix",
]);

/** What a rule may and may not carry; throws `ToolRuleError` with the reason. */
export function validateToolRule(input: ToolRuleInput): void {
	if (input.effect === "limit") {
		const limit = input.limit ?? 0;
		if (!Number.isInteger(limit) || limit < 1 || limit > TOOL_RULE_CAPS.limitPerDay)
			throw new ToolRuleError(
				`A limit rule lets through from 1 to ${TOOL_RULE_CAPS.limitPerDay} calls a day.`,
			);
	} else if (input.limit !== undefined && input.limit !== null)
		throw new ToolRuleError("Only a limit rule has a number of calls a day.");
	if (input.conditions.length > TOOL_RULE_CAPS.conditionsPerRule)
		throw new ToolRuleError(`A rule has at most ${TOOL_RULE_CAPS.conditionsPerRule} conditions.`);
	for (const condition of input.conditions) {
		if (!TOOL_RULE_OPERATORS.includes(condition.operator))
			throw new ToolRuleError(`Unknown operator ${String(condition.operator)}.`);
		if (condition.pointer.length > TOOL_RULE_CAPS.pointerChars)
			throw new ToolRuleError(`A pointer is at most ${TOOL_RULE_CAPS.pointerChars} characters.`);
		if (condition.pointer !== "" && !condition.pointer.startsWith("/"))
			throw new ToolRuleError("A pointer is a JSON Pointer: it starts with `/`.");
		if (VALUED.has(condition.operator)) {
			if (condition.value === undefined)
				throw new ToolRuleError(`${condition.operator} needs a value.`);
			if (JSON.stringify(condition.value).length > TOOL_RULE_CAPS.valueChars)
				throw new ToolRuleError(`A value is at most ${TOOL_RULE_CAPS.valueChars} characters.`);
			// The string operators compare strings only. A non-string value can never fire —
			// `contains` reads objects and arrays only on the INPUT side, never the value side —
			// so a refuse rule carrying one would save and silently never refuse. Fail at write
			// time instead; only `equals` and `not_equals` compare arbitrary JSON values.
			if (
				["contains", "not_contains", "prefix", "not_prefix"].includes(condition.operator) &&
				typeof condition.value !== "string"
			)
				throw new ToolRuleError(`${condition.operator} compares strings: its value is a string.`);
		} else if (condition.value !== undefined)
			throw new ToolRuleError(`${condition.operator} takes no value.`);
	}
	const message = input.message.trim();
	if (message.length === 0) throw new ToolRuleError("A rule needs a message for the model.");
	if (message.length > TOOL_RULE_CAPS.messageChars)
		throw new ToolRuleError(`A message is at most ${TOOL_RULE_CAPS.messageChars} characters.`);
}

function ruleOf(row: typeof toolCallRules.$inferSelect): ToolRule {
	return {
		id: row.id,
		agentId: row.agentId,
		serverAssetId: row.serverAssetId,
		toolName: row.toolName,
		effect: row.effect,
		limit: row.dailyLimit,
		conditions: row.conditions,
		message: row.message,
		createdAt: row.createdAt,
	};
}

/** Every rule of the workspace, oldest first, as the turn snapshot and the page list them. */
export function listToolRules(db: Db): ToolRule[] {
	return db
		.select()
		.from(toolCallRules)
		.all()
		.map(ruleOf)
		.sort((a, b) => a.createdAt - b.createdAt);
}

/** Writes a rule, enforcing the workspace's cap; returns its id. */
export function createToolRule(db: Db, input: ToolRuleInput, now: number, by: string): string {
	validateToolRule(input);
	const count = db.select({ id: toolCallRules.id }).from(toolCallRules).all().length;
	if (count >= TOOL_RULE_CAPS.rulesPerWorkspace)
		throw new ToolRuleError(`A workspace has at most ${TOOL_RULE_CAPS.rulesPerWorkspace} rules.`);
	const id = crypto.randomUUID();
	db.insert(toolCallRules)
		.values({
			id,
			agentId: input.agentId,
			serverAssetId: input.serverAssetId,
			toolName: input.toolName,
			effect: input.effect,
			dailyLimit: input.limit ?? null,
			conditions: input.conditions,
			message: input.message.trim(),
			createdAt: now,
			createdBy: by,
		})
		.run();
	return id;
}

/** Rewrites a rule in place; the creation time stands, so its allow precedence does not move. */
export function editToolRule(db: Db, id: string, input: ToolRuleInput): void {
	validateToolRule(input);
	const existing = db
		.select({ id: toolCallRules.id })
		.from(toolCallRules)
		.where(eq(toolCallRules.id, id))
		.get();
	if (!existing) throw new ToolRuleError("That rule does not exist.");
	db.update(toolCallRules)
		.set({
			agentId: input.agentId,
			serverAssetId: input.serverAssetId,
			toolName: input.toolName,
			effect: input.effect,
			dailyLimit: input.limit ?? null,
			conditions: input.conditions,
			message: input.message.trim(),
		})
		.where(eq(toolCallRules.id, id))
		.run();
}

/** Drops a rule. Deleting one that does not exist is not an error: the end state is the same. */
export function deleteToolRule(db: Db, id: string): void {
	db.delete(toolCallRules).where(eq(toolCallRules.id, id)).run();
}

/** How long counts are kept: a retry of a call cannot outlive its run, so two days is ample. */
const LIMIT_RETENTION_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * Counts one call under its limit rules, or under none of them when any has used up its day for
 * this agent. The caller runs it in one synchronous transaction, so of two calls at once for the
 * last place, one gets it. It counts before the call runs: a tool that then fails may still have
 * acted, so that counts, while a call refused here never does.
 */
export function consumeToolLimits(
	db: Db,
	request: ToolLimitRequest,
	now: number,
): ToolLimitVerdict {
	const before = now - LIMIT_RETENTION_MS;
	db.delete(toolCallLimitUses).where(lt(toolCallLimitUses.createdAt, before)).run();
	db.delete(toolCallLimitCounters)
		.where(lt(toolCallLimitCounters.day, utcDay(before)))
		.run();

	const day = utcDay(now);
	const counted = new Set(
		db
			.select({ ruleId: toolCallLimitUses.ruleId })
			.from(toolCallLimitUses)
			.where(eq(toolCallLimitUses.spanId, request.spanId))
			.all()
			.map((row) => row.ruleId),
	);
	const pending = request.limits.filter(({ ruleId }) => !counted.has(ruleId));
	for (const { ruleId, limit } of pending) {
		const row = db
			.select({ used: toolCallLimitCounters.used })
			.from(toolCallLimitCounters)
			.where(
				and(
					eq(toolCallLimitCounters.ruleId, ruleId),
					eq(toolCallLimitCounters.agentId, request.agentId),
					eq(toolCallLimitCounters.day, day),
				),
			)
			.get();
		if ((row?.used ?? 0) >= limit) return { admitted: false, ruleId };
	}
	for (const { ruleId } of pending) {
		db.insert(toolCallLimitCounters)
			.values({ ruleId, agentId: request.agentId, day, used: 1 })
			.onConflictDoUpdate({
				target: [
					toolCallLimitCounters.ruleId,
					toolCallLimitCounters.agentId,
					toolCallLimitCounters.day,
				],
				set: { used: sql`${toolCallLimitCounters.used} + 1` },
			})
			.run();
		db.insert(toolCallLimitUses)
			.values({ spanId: request.spanId, ruleId, runId: request.runId, createdAt: now })
			.run();
	}
	return { admitted: true };
}

/**
 * Whether a rule can still fire. A rule is inert when what it names is gone: its agent or its
 * server was removed, or it names a tool the server's current version does not offer (after a
 * rename, the old name fires nothing). A rule that never names a thing cannot go inert this way;
 * one naming a tool on every server stays live, since any server may offer it.
 */
export interface ToolRuleState extends ToolRule {
	inert: boolean;
	/** For a limit rule, what each agent has used of it today (UTC). */
	usedToday?: { agentId: string; used: number }[];
}

/**
 * The workspace's rules with their liveness, in one pass: the page shows inert rules as inert,
 * since a rule that can never fire again reads as a mistake otherwise. The turn snapshot does not
 * need this — an inert rule simply matches nothing — so it reads `listToolRules` as before.
 */
export function listToolRuleStates(db: Db, now: number): ToolRuleState[] {
	const rules = listToolRules(db);
	if (rules.length === 0) return [];
	const liveAgents = new Set(
		db
			.select({ id: agents.id })
			.from(agents)
			.where(isNull(agents.removedAt))
			.all()
			.map((row) => row.id),
	);
	const liveAssets = new Set(
		db
			.select({ id: assets.id })
			.from(assets)
			.where(isNull(assets.removedAt))
			.all()
			.map((row) => row.id),
	);
	const namedServers = [
		...new Set(rules.map((rule) => rule.serverAssetId).filter((id) => id !== null)),
	];
	const toolsByServer = new Map<string, string[] | null>();
	for (const assetId of namedServers) {
		const pin = db
			.select({ tools: mcpToolPins.tools })
			.from(mcpToolPins)
			.where(eq(mcpToolPins.assetId, assetId as string))
			.orderBy(desc(mcpToolPins.version))
			.limit(1)
			.get();
		toolsByServer.set(assetId as string, pin ? pin.tools.map((tool) => tool.name) : null);
	}
	const counts = db
		.select()
		.from(toolCallLimitCounters)
		.where(eq(toolCallLimitCounters.day, utcDay(now)))
		.all();
	return rules.map((rule) => {
		let inert = false;
		if (rule.agentId !== null && !liveAgents.has(rule.agentId)) inert = true;
		if (rule.serverAssetId !== null) {
			if (!liveAssets.has(rule.serverAssetId)) inert = true;
			else if (rule.toolName !== null) {
				const tools = toolsByServer.get(rule.serverAssetId) ?? null;
				// No pin yet is no verdict: the server may never have been observed.
				if (tools !== null && !tools.includes(rule.toolName)) inert = true;
			}
		}
		if (rule.effect !== "limit") return { ...rule, inert };
		const usedToday = counts
			.filter((count) => count.ruleId === rule.id)
			.map(({ agentId, used }) => ({ agentId, used }));
		return { ...rule, inert, usedToday };
	});
}
