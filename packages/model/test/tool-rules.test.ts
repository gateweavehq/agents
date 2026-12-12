import { describe, expect, it } from "vitest";
import {
	conditionsHold,
	evaluateToolRules,
	jsonEquals,
	pointerGet,
	scopeMatches,
	type ToolRule,
} from "../src/tool-rules";

// The pure contract of rules on MCP tool calls: the pointer language, strict typing, the
// negative operators, and the deterministic combination — refuse wins, the oldest applicable
// allow answers a miss, and a server outside the library flow is matched only by a wildcard.

function rule(partial: Partial<ToolRule> & { id: string }): ToolRule {
	return {
		agentId: null,
		serverAssetId: null,
		toolName: null,
		effect: "refuse",
		conditions: [],
		message: "Not allowed",
		createdAt: 1,
		...partial,
	};
}

describe("pointerGet", () => {
	it("reads nested object and array paths, and tells missing apart from null", () => {
		const document = { a: { b: [null, { c: 1 }] }, "x/y": { "~": 2 } };
		expect(pointerGet(document, "")).toEqual({ present: true, value: document });
		expect(pointerGet(document, "/a/b/1/c")).toEqual({ present: true, value: 1 });
		expect(pointerGet(document, "/a/b/0")).toEqual({ present: true, value: null });
		expect(pointerGet(document, "/a/b/2")).toEqual({ present: false, value: undefined });
		expect(pointerGet(document, "/a/nope")).toEqual({ present: false, value: undefined });
		// RFC 6901 escaping: ~1 is / and ~0 is ~.
		expect(pointerGet(document, "/x~1y/~0")).toEqual({ present: true, value: 2 });
	});

	it("never walks into scalars, and array keys are exact", () => {
		expect(pointerGet({ a: "text" }, "/a/x").present).toBe(false);
		expect(pointerGet({ a: null }, "/a/x").present).toBe(false);
		expect(pointerGet([1, 2], "/01").present).toBe(false);
		expect(pointerGet([1, 2], "/-").present).toBe(false);
		expect(pointerGet([1, 2], "/1")).toEqual({ present: true, value: 2 });
		// A pointer that does not start with / is not a pointer at all.
		expect(pointerGet({ a: 1 }, "a").present).toBe(false);
	});
});

describe("jsonEquals", () => {
	it("is strict: no coercion, no numeric fuzz, objects unordered, arrays ordered", () => {
		expect(jsonEquals(1, 1)).toBe(true);
		expect(jsonEquals(1, "1")).toBe(false);
		expect(jsonEquals(0, -0)).toBe(true);
		expect(jsonEquals(Number.NaN, Number.NaN)).toBe(true);
		expect(jsonEquals(null, undefined)).toBe(false);
		expect(jsonEquals({ a: 1, b: [2] }, { b: [2], a: 1 })).toBe(true);
		expect(jsonEquals([1, 2], [2, 1])).toBe(false);
		expect(jsonEquals({ a: 1 }, { a: 1, b: 2 })).toBe(false);
	});

	it("never holds across the array and object line, however their keys line up", () => {
		expect(jsonEquals([], {})).toBe(false);
		expect(jsonEquals({}, [])).toBe(false);
		expect(jsonEquals([1], { "0": 1 })).toBe(false);
		expect(jsonEquals({ "0": 1 }, [1])).toBe(false);
		expect(jsonEquals([], { length: 0 })).toBe(false);
		expect(jsonEquals([[]], [{}])).toBe(false);
	});
});

describe("conditionsHold", () => {
	const input = { url: "https://api.github.com/repos/x", tags: ["read", "fast"], n: 3 };

	it("exists and not_exists tell missing apart from null", () => {
		expect(conditionsHold([{ pointer: "/url", operator: "exists" }], input)).toBe(true);
		expect(conditionsHold([{ pointer: "/missing", operator: "not_exists" }], input)).toBe(true);
		expect(conditionsHold([{ pointer: "/missing", operator: "exists" }], input)).toBe(false);
		expect(conditionsHold([{ pointer: "/n", operator: "exists" }], { n: null })).toBe(true);
	});

	it("equals is strict, and not_equals holds for a missing path", () => {
		expect(conditionsHold([{ pointer: "/n", operator: "equals", value: 3 }], input)).toBe(true);
		expect(conditionsHold([{ pointer: "/n", operator: "equals", value: "3" }], input)).toBe(false);
		expect(conditionsHold([{ pointer: "/missing", operator: "not_equals", value: 1 }], input)).toBe(
			true,
		);
		expect(conditionsHold([{ pointer: "/n", operator: "not_equals", value: 3 }], input)).toBe(
			false,
		);
	});

	it("compares nothing across the array and object line", () => {
		// An empty array in the input is not the empty object a rule carries, and the other way.
		expect(
			conditionsHold([{ pointer: "/list", operator: "equals", value: {} }], { list: [] }),
		).toBe(false);
		expect(conditionsHold([{ pointer: "/obj", operator: "equals", value: [] }], { obj: {} })).toBe(
			false,
		);
		// Negation holds across the line: not equal, because never comparable.
		expect(
			conditionsHold([{ pointer: "/list", operator: "not_equals", value: {} }], { list: [] }),
		).toBe(true);
		// Membership compares items strictly too: an array item that is an array never
		// matches an object the rule carries, however their keys line up.
		expect(
			conditionsHold([{ pointer: "/list", operator: "contains", value: {} }], { list: [[]] }),
		).toBe(false);
		expect(
			conditionsHold([{ pointer: "/list", operator: "contains", value: { "0": 1 } }], {
				list: [[1]],
			}),
		).toBe(false);
		expect(
			conditionsHold([{ pointer: "/list", operator: "contains", value: [] }], { list: [[]] }),
		).toBe(true);
	});

	it("contains reads strings as substrings and arrays as exact membership", () => {
		expect(
			conditionsHold([{ pointer: "/url", operator: "contains", value: "github" }], input),
		).toBe(true);
		expect(conditionsHold([{ pointer: "/tags", operator: "contains", value: "read" }], input)).toBe(
			true,
		);
		// Exact membership: no substring matching inside array items.
		expect(conditionsHold([{ pointer: "/tags", operator: "contains", value: "rea" }], input)).toBe(
			false,
		);
		expect(
			conditionsHold([{ pointer: "/url", operator: "not_contains", value: "evil" }], input),
		).toBe(true);
	});

	it("prefix is a string-only check, which is not a host check", () => {
		expect(
			conditionsHold(
				[{ pointer: "/url", operator: "prefix", value: "https://api.github.com" }],
				input,
			),
		).toBe(true);
		// Documented in the UI: the same prefix matches a look-alike host, and that is accepted.
		expect(
			conditionsHold([{ pointer: "/url", operator: "prefix", value: "https://a.com" }], {
				url: "https://a.com.evil.net/x",
			}),
		).toBe(true);
		expect(
			conditionsHold([{ pointer: "/url", operator: "not_prefix", value: "https://a.com" }], input),
		).toBe(true);
		expect(conditionsHold([{ pointer: "/n", operator: "prefix", value: "" }], input)).toBe(false);
	});

	it("ANDs the conditions of one rule", () => {
		const both = [
			{ pointer: "/url", operator: "prefix" as const, value: "https://" },
			{ pointer: "/n", operator: "equals" as const, value: 3 },
		];
		expect(conditionsHold(both, input)).toBe(true);
		expect(conditionsHold(both, { ...input, n: 4 })).toBe(false);
		expect(conditionsHold([], input)).toBe(true);
	});
});

describe("scopeMatches", () => {
	const call = { agentId: "agent-1", serverAssetId: "asset-1", toolName: "get_thing" };

	it("matches on the raw tool name and the asset id, never the exposed name", () => {
		expect(scopeMatches(rule({ id: "r1", toolName: "get_thing" }), call)).toBe(true);
		expect(scopeMatches(rule({ id: "r1", toolName: "get-thing" }), call)).toBe(false);
		// Two raw names that sanitize to the same exposed name stay distinct.
		expect(scopeMatches(rule({ id: "r1", toolName: "get.thing" }), call)).toBe(false);
		expect(scopeMatches(rule({ id: "r1", serverAssetId: "asset-1" }), call)).toBe(true);
		expect(scopeMatches(rule({ id: "r1", serverAssetId: "asset-2" }), call)).toBe(false);
		expect(scopeMatches(rule({ id: "r1", agentId: "agent-2" }), call)).toBe(false);
	});

	it("matches a non-library server only through an every-server rule", () => {
		const foreign = { agentId: "agent-1", serverAssetId: null, toolName: "get_thing" };
		expect(scopeMatches(rule({ id: "r1" }), foreign)).toBe(true);
		expect(scopeMatches(rule({ id: "r1", serverAssetId: "asset-1" }), foreign)).toBe(false);
		expect(scopeMatches(rule({ id: "r1", toolName: "get_thing" }), foreign)).toBe(true);
	});
});

describe("evaluateToolRules", () => {
	const call = { agentId: "agent-1", serverAssetId: "asset-1", toolName: "deploy" };

	it("refuse wins over allow, whatever the conditions of the allow say", () => {
		const rules = [
			rule({ id: "allow-1", effect: "allow", createdAt: 1 }),
			rule({ id: "refuse-1", effect: "refuse", createdAt: 2 }),
		];
		const decision = evaluateToolRules(rules, call, {});
		expect(decision).toMatchObject({ outcome: "refused", effect: "refuse" });
		expect(decision?.rule.id).toBe("refuse-1");
	});

	it("a conditional refuse only bites when its conditions hold", () => {
		const rules = [
			rule({
				id: "refuse-1",
				effect: "refuse",
				conditions: [{ pointer: "/force", operator: "equals", value: true }],
			}),
		];
		expect(evaluateToolRules(rules, call, { force: true })).not.toBeNull();
		expect(evaluateToolRules(rules, call, { force: false })).toBeNull();
	});

	it("the first allow rule closes only its own scope; other tools stay open-world", () => {
		const rules = [
			rule({
				id: "allow-1",
				effect: "allow",
				toolName: "deploy",
				conditions: [{ pointer: "/env", operator: "equals", value: "staging" }],
			}),
		];
		// The tool in scope is closed-world now.
		expect(evaluateToolRules(rules, call, { env: "production" })).toMatchObject({
			outcome: "refused",
			effect: "allow",
		});
		expect(evaluateToolRules(rules, call, { env: "staging" })).toBeNull();
		// Another tool has no applicable allow rule, so it stays open.
		expect(evaluateToolRules(rules, { ...call, toolName: "status" }, {})).toBeNull();
	});

	it("an allowlist miss answers with the oldest applicable allow rule", () => {
		const failing = [{ pointer: "/env", operator: "equals" as const, value: "staging" }];
		const rules = [
			rule({
				id: "allow-new",
				effect: "allow",
				createdAt: 20,
				message: "newer",
				conditions: failing,
			}),
			rule({
				id: "allow-old",
				effect: "allow",
				createdAt: 5,
				message: "older",
				conditions: failing,
			}),
		];
		const decision = evaluateToolRules(rules, call, {});
		expect(decision).toMatchObject({ outcome: "refused", effect: "allow" });
		expect(decision?.rule.id).toBe("allow-old");
	});

	it("passes when any applicable allow's conditions hold", () => {
		const rules = [
			rule({
				id: "allow-1",
				effect: "allow",
				createdAt: 1,
				conditions: [{ pointer: "/env", operator: "equals", value: "staging" }],
			}),
			rule({
				id: "allow-2",
				effect: "allow",
				createdAt: 2,
				conditions: [{ pointer: "/env", operator: "equals", value: "development" }],
			}),
		];
		expect(evaluateToolRules(rules, call, { env: "development" })).toBeNull();
	});

	it("ignores limit rules entirely in this slice rather than enforcing them half-way", () => {
		const rules = [rule({ id: "limit-1", effect: "limit" })];
		expect(evaluateToolRules(rules, call, {})).toBeNull();
	});

	it("with no rules, nothing refuses", () => {
		expect(evaluateToolRules([], call, {})).toBeNull();
	});

	it("an unknown operator fails closed: a refuse rule refuses", () => {
		// Defence in depth past validation — for example a damaged stored row.
		const damaged = {
			pointer: "/force",
			operator: "regexp" as never,
			value: "x",
		};
		const rules = [rule({ id: "refuse-1", effect: "refuse", conditions: [damaged] })];
		expect(evaluateToolRules(rules, call, {})).toMatchObject({
			outcome: "refused",
			effect: "refuse",
		});
	});

	it("an unknown operator fails closed: an allow rule does not allow", () => {
		const damaged = {
			pointer: "/env",
			operator: "regexp" as never,
			value: "staging",
		};
		const rules = [rule({ id: "allow-1", effect: "allow", conditions: [damaged] })];
		// Whatever the input carries, a condition that cannot be evaluated never opens the list.
		expect(evaluateToolRules(rules, call, { env: "staging" })).toMatchObject({
			outcome: "refused",
			effect: "allow",
		});
	});

	it("a malformed stored condition shape fails closed the same way", () => {
		// A blob read back from storage is trusted only as far as evaluation can prove it:
		// an entry with no operator at all takes the same fail-closed default path.
		const garbled = { pointer: "/force" } as never;
		const rules = [rule({ id: "refuse-1", effect: "refuse", conditions: [garbled] })];
		expect(evaluateToolRules(rules, call, { force: true })).toMatchObject({
			outcome: "refused",
			effect: "refuse",
		});
	});

	it("a conditions blob that is not an array throws before any decision — fail closed", () => {
		// The runtime never reaches `execute` when evaluation itself throws, which the call
		// path treats as a refusal. Pinning it keeps that guarantee explicit.
		const rules = [rule({ id: "refuse-1", effect: "refuse", conditions: "not-an-array" as never })];
		expect(() => evaluateToolRules(rules, call, {})).toThrow();
	});
});

describe("matching exactness", () => {
	it("string matching is exact, case-sensitive and without Unicode normalisation", () => {
		const contains = [{ pointer: "/cmd", operator: "contains" as const, value: "rm -rf" }];
		// Case is significant: uppercase does not match.
		expect(conditionsHold(contains, { cmd: "RM -RF /" })).toBe(false);
		expect(conditionsHold(contains, { cmd: "rm -rf /" })).toBe(true);
		// No normalisation: NFC and NFD forms of the same text are different strings.
		const nfc = [{ pointer: "/name", operator: "equals" as const, value: "\u00e9" }];
		expect(conditionsHold(nfc, { name: "e\u0301" })).toBe(false);
		expect(conditionsHold(nfc, { name: "\u00e9" })).toBe(true);
		// Zero-width characters are significant: an invisible difference never matches.
		expect(conditionsHold(nfc, { name: "\u00e9\u200b" })).toBe(false);
		// And a prefix is exact bytes from the start, never a trimmed or squashed form.
		const prefix = [{ pointer: "/url", operator: "prefix" as const, value: "https://a.com" }];
		expect(conditionsHold(prefix, { url: " https://a.com/x" })).toBe(false);
	});
});
