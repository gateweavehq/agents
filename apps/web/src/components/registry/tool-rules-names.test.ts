// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { type ToolRuleItem, ToolRules } from "./tool-rules";

const rule = (id: string, toolName: string): ToolRuleItem => ({
	id,
	agentId: null,
	serverAssetId: null,
	toolName,
	effect: "refuse",
	conditions: [{ pointer: "/url", operator: "exists" }],
	message: "No.",
	inert: false,
});

it("names the rule and the condition each button is for", async () => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	const element = document.body.appendChild(document.createElement("div"));
	const root = createRoot(element);
	const nothing = async () => {};
	await act(async () =>
		root.render(
			createElement(ToolRules, {
				rules: [rule("one", "send_mail"), rule("two", "open_page")],
				agents: [],
				servers: [],
				onCreate: nothing,
				onEdit: nothing,
				onDelete: nothing,
			}),
		),
	);
	const names = () =>
		[...document.querySelectorAll("button[aria-label]")].map((one) =>
			one.getAttribute("aria-label"),
		);
	expect(names()).toEqual([
		"Edit: refuse, every agent · every server · the tool send_mail",
		"Delete: refuse, every agent · every server · the tool send_mail",
		"Edit: refuse, every agent · every server · the tool open_page",
		"Delete: refuse, every agent · every server · the tool open_page",
	]);
	await act(async () => document.querySelector<HTMLElement>('[aria-label^="Edit: "]')?.click());
	expect(names()).toContain("Remove condition 1");
	await act(async () => root.unmount());
	await new Promise((resolve) => setTimeout(resolve, 0));
	vi.unstubAllGlobals();
});
