import type { FlowStep } from "@gateweave/agents-model";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { FlowApprovalView, FlowRunPage } from "#/lib/flows";

vi.mock("@tanstack/react-router", () => ({
	Link: () => "a link to the agent's run",
	useHydrated: () => false,
}));
const { FlowApprovalCard, FlowRunSteps, resultOf } = await import("./flow-run");

const choices = { agents: [], secrets: [], servers: [{ id: "track", name: "Our Track" }] };
const then: FlowStep[] = [
	{
		id: "issue",
		kind: "create_issue",
		serverId: "track",
		team: "WEB",
		title: "<b>Release</b>",
		description: "All of it",
	},
	{
		id: "send",
		kind: "http",
		method: "POST",
		url: "https://example.com/hook",
		headers: [
			{ name: "Authorization", value: { secret: { envSetId: "set", name: "HOOK_TOKEN" } } },
		],
		body: '{"text": "hello"}',
		timeoutSeconds: 30,
	},
];
const approval: FlowApprovalView = {
	stepId: "ask",
	digest: "d",
	approver: "admin",
	state: "pending",
	expiresAt: 1_800_000_000_000,
	decidedAt: null,
	decidedByName: null,
	mayAnswer: true,
	action: { message: "Send it?", then },
};
const card = (changed: Partial<FlowApprovalView> = {}) =>
	renderToStaticMarkup(
		createElement(FlowApprovalCard, {
			approval: { ...approval, ...changed },
			choices,
			onAnswer: async () => {},
		}),
	);

describe("an approval", () => {
	it("shows everything that an answer lets happen", () => {
		const shown = card();
		for (const text of [
			"Our Track",
			"WEB",
			"All of it",
			"POST https://example.com/hook",
			"Authorization: the secret HOOK_TOKEN",
			"{&quot;text&quot;: &quot;hello&quot;}",
			"Approve",
			"Refuse",
		]) {
			expect(shown).toContain(text);
		}
		// What came from outside is text on the page.
		expect(shown).toContain("&lt;b&gt;Release&lt;/b&gt;");
	});

	it("has no buttons for someone who may not answer", () => {
		const shown = card({ mayAnswer: false });
		expect(shown).not.toContain("<button");
		expect(shown).toContain("Ask an owner or admin");
	});
});

const run: FlowRunPage["run"] = {
	id: "run",
	flowId: "flow",
	version: 1,
	state: "waiting",
	startedByName: "Ada",
	startedAt: 1_800_000_000_000,
	endedAt: null,
	definition: {
		format: 1,
		name: "Flow",
		trigger: { kind: "manual" },
		steps: [
			{ id: "pause", kind: "wait", seconds: 7200 },
			{ id: "draft", kind: "agent", agentId: "a", prompt: "Go" },
		],
	},
	steps: [
		{
			stepId: "pause",
			state: "waiting",
			startedAt: 1_800_000_000_000,
			endedAt: null,
			result: null,
			error: null,
		},
		{
			stepId: "draft",
			state: "pending",
			startedAt: null,
			endedAt: null,
			result: null,
			error: null,
		},
	],
};

it("says until when a wait goes on", () => {
	const data = {
		run,
		flowName: "Flow",
		approvals: [],
		choices,
		everything: true,
		agentRuns: true,
		mayStop: true,
	};
	const shown = renderToStaticMarkup(createElement(FlowRunSteps, { slug: "ws", data }));
	expect(shown).toContain("Waits 2 hours");
	expect(shown).toContain(new Date(1_800_000_000_000 + 7_200_000).toISOString());
});

it("reads each kind of result as what a person looks for", () => {
	expect(resultOf("agent", '{"text":"Done","runId":"r"}')).toEqual({ text: "Done", runId: "r" });
	expect(resultOf("create_issue", '{"key":"WEB-1","url":"javascript:alert(1)"}')).toEqual({
		text: "WEB-1",
	});
	expect(resultOf("http", '{"status":200,"body":"ok"}').text).toBe("Answered 200\n\nok");
	expect(resultOf("wait", "{}").text).toBe("");
});
