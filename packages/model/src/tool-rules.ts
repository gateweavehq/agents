/**
 * Rules on MCP tool calls: guardrails against habitual or accidental misuse, cost control and
 * audit — never a security boundary. The model authors the arguments, so real enforcement of
 * network and file capabilities belongs in the egress proxy and the sandbox boundary, not here.
 *
 * This module is the whole evaluation semantics, pure and without I/O: what a rule is, which calls
 * it matches, how its conditions read the input, and how matching rules combine into a decision.
 * The runtime evaluates it in the Worker only; a rule's conditions and values never reach the
 * model context, the sandbox, the trace or the ledger.
 */

/** What a rule does to the calls it matches: refuses them, allows them, or counts them per day. */
export type ToolRuleEffect = "refuse" | "allow" | "limit";

export const TOOL_RULE_EFFECTS = ["refuse", "allow", "limit"] as const;

/** The operators of the condition language. AND-only; no regular expressions, ever. */
export const TOOL_RULE_OPERATORS = [
	"exists",
	"not_exists",
	"equals",
	"not_equals",
	"contains",
	"not_contains",
	"prefix",
	"not_prefix",
] as const;

export type ToolRuleOperator = (typeof TOOL_RULE_OPERATORS)[number];

/**
 * A JSON value, as one crosses the wire. `unknown` would be truer to what a tool receives, but
 * the runtime's RPC types cannot map it, and a rule's value is written as JSON anyway.
 */
export type JsonValue = string | number | boolean | null | JsonObject | JsonArray;
export interface JsonObject {
	[key: string]: JsonValue;
}
export interface JsonArray extends Array<JsonValue> {}

/** One condition: the value at `pointer` in the tool's input, read with `operator`. */
export interface ToolRuleCondition {
	/** A JSON Pointer (RFC 6901) into the input, such as `/url` or `/items/0/id`. */
	pointer: string;
	operator: ToolRuleOperator;
	/** The compared value; meaningless for `exists` and `not_exists`, which ignore it. */
	value?: JsonValue;
}

/** A rule as a turn's snapshot carries it. Ids and scope only, plus what evaluation needs. */
export interface ToolRule {
	id: string;
	/** The agent it selects; null is every agent. */
	agentId: string | null;
	/** The library server asset it selects; null is every server, including non-library ones. */
	serverAssetId: string | null;
	/** The exact raw tool name it selects; null is every tool on the selected servers. */
	toolName: string | null;
	effect: ToolRuleEffect;
	/** The most calls a `limit` rule lets each agent make in a UTC day; no other rule has one. */
	limit?: number | null;
	conditions: ToolRuleCondition[];
	/** The author-written words the model and the person may read when the rule refuses. */
	message: string;
	/** Creation order, which decides what an allowlist miss says: the oldest applicable allow. */
	createdAt: number;
}

/* The caps validation holds every rule to. They are part of the contract: the evaluator may
   assume them, and the management surface states them. */
export const TOOL_RULE_CAPS = {
	rulesPerWorkspace: 100,
	conditionsPerRule: 8,
	pointerChars: 256,
	/** String values compare at most this many characters; longer values never save. */
	valueChars: 512,
	messageChars: 500,
	/** The largest daily limit a rule may carry. */
	limitPerDay: 100_000,
} as const;

/**
 * The value a JSON Pointer names in a document, with a missing path told apart from a null one.
 * Objects and arrays only: anything else ends the walk as missing. Numeric keys read arrays,
 * exactly as RFC 6901 says; `01` is not `1`, and `-` (the append position) never exists.
 */
export function pointerGet(
	document: unknown,
	pointer: string,
): { present: boolean; value: unknown } {
	if (pointer === "") return { present: true, value: document };
	if (!pointer.startsWith("/")) return { present: false, value: undefined };
	let current = document;
	for (const segment of pointer.slice(1).split("/")) {
		const key = segment.replace(/~1/g, "/").replace(/~0/g, "~");
		if (Array.isArray(current)) {
			if (!/^(0|[1-9][0-9]*)$/.test(key)) return { present: false, value: undefined };
			const index = Number(key);
			if (index >= current.length) return { present: false, value: undefined };
			current = current[index];
		} else if (typeof current === "object" && current !== null) {
			if (!Object.hasOwn(current, key)) return { present: false, value: undefined };
			current = (current as Record<string, unknown>)[key];
		} else {
			return { present: false, value: undefined };
		}
	}
	return { present: true, value: current };
}

/** Strict JSON equality: no coercion, objects compared key by key without order. */
export function jsonEquals(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a === "number" && typeof b === "number") return Object.is(a, b);
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((item, index) => jsonEquals(item, b[index]));
	}
	// An array is never an object, however empty either side is: `[]` holds nothing in common
	// with `{}`, and `[1]` with `{ "0": 1 }`, however much their keys line up.
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
		const keysA = Object.keys(a);
		const keysB = Object.keys(b);
		return (
			keysA.length === keysB.length &&
			keysA.every(
				(key) =>
					Object.hasOwn(b, key) &&
					jsonEquals((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
			)
		);
	}
	return false;
}

function holds(
	condition: ToolRuleCondition,
	input: unknown,
	effect: ToolRuleEffect = "refuse",
): boolean {
	const { present, value } = pointerGet(input, condition.pointer);
	switch (condition.operator) {
		case "exists":
			return present;
		case "not_exists":
			return !present;
		case "equals":
			return present && jsonEquals(value, condition.value);
		case "not_equals":
			// A missing path is not equal to anything: the negative holds, as an allowlist needs it to.
			return !present || !jsonEquals(value, condition.value);
		case "contains":
			return (
				present &&
				((typeof value === "string" &&
					typeof condition.value === "string" &&
					value.includes(condition.value)) ||
					(Array.isArray(value) && value.some((item) => jsonEquals(item, condition.value))))
			);
		case "not_contains":
			return !(
				present &&
				((typeof value === "string" &&
					typeof condition.value === "string" &&
					value.includes(condition.value)) ||
					(Array.isArray(value) && value.some((item) => jsonEquals(item, condition.value))))
			);
		case "prefix":
			return (
				present &&
				typeof value === "string" &&
				typeof condition.value === "string" &&
				value.startsWith(condition.value)
			);
		case "not_prefix":
			return !(
				present &&
				typeof value === "string" &&
				typeof condition.value === "string" &&
				value.startsWith(condition.value)
			);
	}
	// An unknown operator — only reachable past validation, such as a damaged stored row —
	// fails closed in both directions: a refuse rule's condition holds, so the call is
	// refused; an allow rule's condition does not, so the allowlist stays closed. Defence in
	// depth: validation refuses such operators before a rule ever saves.
	return effect === "refuse";
}

/**
 * Whether every condition of a rule holds for one input. No conditions is vacuously true.
 * The effect is the rule's own and matters only for the fail-closed default: an unknown
 * operator holds for a refuse rule and does not hold for an allow rule.
 */
export function conditionsHold(
	conditions: readonly ToolRuleCondition[],
	input: unknown,
	effect: ToolRuleEffect = "refuse",
): boolean {
	return conditions.every((condition) => holds(condition, input, effect));
}

/** What one call is, for matching: the raw tool name and the asset of its server, if it has one. */
export interface ToolCallScope {
	agentId: string;
	/** The library asset of the server; null for a server outside the library flow. */
	serverAssetId: string | null;
	/** The raw tool name as the server offers it, never the exposed `toolNameOf` form. */
	toolName: string;
}

/**
 * Whether a rule's scope selects this call. A server outside the library flow carries no asset id,
 * so only an every-server rule can match it; an exact-server rule never does, whatever its name.
 */
export function scopeMatches(rule: ToolRule, call: ToolCallScope): boolean {
	if (rule.agentId !== null && rule.agentId !== call.agentId) return false;
	if (rule.serverAssetId !== null && rule.serverAssetId !== call.serverAssetId) return false;
	if (rule.toolName !== null && rule.toolName !== call.toolName) return false;
	return true;
}

/** What evaluation settles, or null when nothing refuses the call. */
/**
 * A rule's lifecycle event for the audit log. It carries the rule's id and effect only: an
 * audit reader never learns its conditions, which members may not see.
 */
export interface ToolRuleEvent {
	action: "created" | "edited" | "deleted";
	ruleId: string;
	effect: ToolRuleEffect;
	by: string;
}

/** The UTC day a moment falls on, as limits count it: a new count starts at midnight UTC. */
export function utcDay(now: number): string {
	return new Date(now).toISOString().slice(0, 10);
}

/** One call asking to be counted under every limit rule that matched it. */
export interface ToolLimitRequest {
	runId: string;
	/** The call's trace span: asked again about the same call, the registry counts it once. */
	spanId: string;
	agentId: string;
	/** From the turn's snapshot, which decides even if a rule changes or goes in the meantime. */
	limits: { ruleId: string; limit: number }[];
}

/** Counted under all of them, or under none and the first rule whose day is used up. */
export type ToolLimitVerdict = { admitted: true } | { admitted: false; ruleId: string };

/** The limit rules that count this call, oldest first. */
export function limitRulesFor(
	rules: readonly ToolRule[],
	call: ToolCallScope,
	input: unknown,
): ToolRule[] {
	return rules
		.filter(
			(rule) =>
				rule.effect === "limit" &&
				scopeMatches(rule, call) &&
				conditionsHold(rule.conditions, input),
		)
		.sort((a, b) => a.createdAt - b.createdAt);
}

export type ToolRuleDecision =
	| { outcome: "refused"; rule: ToolRule; effect: "refuse" }
	| { outcome: "refused"; rule: ToolRule; effect: "allow" }
	| null;

/**
 * The deterministic semantics: refuse wins, then the positive allowlist. A `refuse` rule refuses
 * when its scope matches and its conditions hold — no ordering, no exceptions. Where at least one
 * `allow` rule's scope matches, the call must satisfy the conditions of one of them; a miss is
 * refused, and what the model reads comes from the oldest applicable allow rule, deterministically.
 * `limit` rules decide nothing here: they count, which needs the registry, so the caller asks it
 * about `limitRulesFor` only after this has let the call through.
 */
export function evaluateToolRules(
	rules: readonly ToolRule[],
	call: ToolCallScope,
	input: unknown,
): ToolRuleDecision {
	const applicable = rules.filter((rule) => rule.effect !== "limit" && scopeMatches(rule, call));
	for (const rule of applicable) {
		if (rule.effect === "refuse" && conditionsHold(rule.conditions, input, "refuse")) {
			return { outcome: "refused", rule, effect: "refuse" };
		}
	}
	const allows = applicable
		.filter((rule) => rule.effect === "allow")
		.sort((a, b) => a.createdAt - b.createdAt);
	if (
		allows.length > 0 &&
		!allows.some((rule) => conditionsHold(rule.conditions, input, "allow"))
	) {
		return { outcome: "refused", rule: allows[0] as ToolRule, effect: "allow" };
	}
	return null;
}
