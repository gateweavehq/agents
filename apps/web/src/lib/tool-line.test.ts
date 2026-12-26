import type { RunSpan } from "@gateweave/agents-model";
import { describe, expect, it } from "vitest";
import { toolLine } from "./tool-line";

type ToolSpan = Extract<RunSpan, { kind: "tool" }>;

const span = (overrides: Partial<ToolSpan>): ToolSpan => ({
	id: "s1",
	kind: "tool",
	step: 0,
	status: "ok",
	startedAt: 0,
	endedAt: 1,
	error: null,
	server: "web",
	tool: "fetch",
	inputBytes: 10,
	outputBytes: 20,
	...overrides,
});

describe("a tool span's line", () => {
	it("keeps a report-only refusal visible instead of reading it as plain success", () => {
		expect(toolLine(span({ status: "would_refuse" }))).toEqual({
			status: "ok",
			warning: "The target policy would refuse this call (report only, not enforced)",
		});
	});

	it("warns on a target the policy would refuse even when the call itself is ok", () => {
		const line = toolLine(
			span({
				status: "ok",
				target: { kind: "url", host: "example.test", decision: "would_refuse" },
			}),
		);
		expect(line.status).toBe("ok");
		expect(line.warning).toMatch(/would refuse/);
	});

	it("adds nothing to a plain call, and keeps an enforced refusal a refusal", () => {
		expect(toolLine(span({}))).toEqual({ status: "ok" });
		expect(toolLine(span({ status: "refused" }))).toEqual({ status: "refused" });
		expect(toolLine(span({ status: "error" }))).toEqual({ status: "error" });
	});
});
