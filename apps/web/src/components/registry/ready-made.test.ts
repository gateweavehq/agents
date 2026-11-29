import { REVIEW_GATE } from "@gateweave/agents-model";
import { createElement, type PropsWithChildren } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ReadyMade } from "./ready-made";

vi.mock("#/components/workspace/context", () => ({
	useWorkspace: () => ({ slug: "workspace" }),
}));
vi.mock("#/lib/providers", () => ({}));
vi.mock("./pull-request-review-dialog", () => ({}));
vi.mock("./track-triage-dialog", () => ({}));
vi.mock("./track-work-dialog", () => ({}));
vi.mock("#/components/ui/button", () => ({
	Button: ({ children }: PropsWithChildren) =>
		createElement("button", { type: "button" }, children),
}));

function render(gate?: Parameters<typeof ReadyMade>[0]["gate"]) {
	return renderToStaticMarkup(createElement(ReadyMade, gate === undefined ? {} : { gate }));
}

describe("the ready-made setups on the Agents page", () => {
	it("offers Review pull requests with the recorded gate", () => {
		expect(REVIEW_GATE.passed).not.toBeNull();
		const html = render();
		expect(html).toContain("Triage Track issues");
		expect(html).toContain("Work on Track issues");
		expect(html).toContain("Review pull requests");
	});

	it("hides Review pull requests for a gate with no passed run", () => {
		const html = render(null);
		expect(html).toContain("Triage Track issues");
		expect(html).toContain("Work on Track issues");
		expect(html).not.toContain("Review pull requests");
	});
});
