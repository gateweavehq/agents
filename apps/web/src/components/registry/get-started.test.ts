// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GetStarted } from "./get-started";

vi.mock("@tanstack/react-router", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@tanstack/react-router")>();
	const { createElement: element } = await import("react");
	return {
		...actual,
		Link: ({ to, children }: { to: string; children?: ReactNode }) =>
			element("a", { href: to }, children),
	};
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
afterEach(() => {
	act(() => root?.unmount());
	root = undefined;
	document.body.innerHTML = "";
});

function show(props: Parameters<typeof GetStarted>[0]) {
	const container = document.body.appendChild(document.createElement("div"));
	root = createRoot(container);
	act(() => root?.render(createElement(GetStarted, props)));
	return {
		text: container.textContent ?? "",
		links: Object.fromEntries(
			[...container.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]),
		),
	};
}

// The quickstart's first run needs no repository: a model, an agent, a chat. The overview of a
// new workspace used to offer only GitHub and GitLab (AGT-365).
describe("GetStarted", () => {
	it("leads an admin of a new workspace to a model, an agent and Chat, and still to GitHub", () => {
		const { text, links } = show({ slug: "acme", admin: true, agents: 0 });
		expect(text).toContain("This needs no repository.");
		expect(links).toEqual({
			"Choose a model": "/$workspace/settings/models",
			"Define an agent": "/$workspace/agents",
			"Open Chat": "/$workspace/chat",
			"Connect GitHub": "/$workspace/settings/github",
			"Connect GitLab": "/$workspace/settings/gitlab",
		});
	});

	it("leads a member to Chat and says who defines agents and connects repositories", () => {
		const { text, links } = show({ slug: "acme", admin: false, agents: 0 });
		expect(text).toContain("Once an owner or admin defines an agent run by Gateweave");
		expect(text).toContain("An owner or admin can connect GitHub or GitLab.");
		expect(links).toEqual({ "Open Chat": "/$workspace/chat" });
	});

	it("does not ask for a first agent once the workspace has one", () => {
		const { text, links } = show({ slug: "acme", admin: true, agents: 2 });
		expect(text).toContain("Chat with your agents");
		expect(text).not.toContain("Talk to an agent");
		expect(links["Open Chat"]).toBe("/$workspace/chat");
		expect(links["Choose a model"]).toBeUndefined();
		expect(links["Define an agent"]).toBeUndefined();
	});
});
