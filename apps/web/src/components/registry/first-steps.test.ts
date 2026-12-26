// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FirstStepsFacts } from "#/lib/first-steps";
import { FirstSteps } from "./first-steps";

vi.mock("@tanstack/react-router", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@tanstack/react-router")>();
	const { createElement: element } = await import("react");
	return {
		...actual,
		Link: ({
			to,
			search,
			children,
		}: {
			to: string;
			search?: Record<string, string>;
			children?: ReactNode;
		}) => element("a", { href: to + (search ? `?${new URLSearchParams(search)}` : "") }, children),
	};
});

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const NEW: FirstStepsFacts = {
	hasModels: false,
	hasAgent: false,
	hasChatted: false,
	hasRepository: false,
	hasScanned: false,
	hasReview: false,
};

let root: Root | undefined;
let page: HTMLElement;
beforeEach(() => localStorage.clear());
afterEach(close);

function close() {
	act(() => root?.unmount());
	root = undefined;
	document.body.innerHTML = "";
}

/** A visit to the overview, with nothing kept from the last one but the browser's storage. */
function visit(facts: Partial<FirstStepsFacts> = {}, admin = true) {
	close();
	page = document.body.appendChild(document.createElement("div"));
	root = createRoot(page);
	act(() =>
		root?.render(createElement(FirstSteps, { slug: "acme", admin, facts: { ...NEW, ...facts } })),
	);
}

const press = (name: string) =>
	act(() => {
		const button = [...page.querySelectorAll("button")].find((b) => b.textContent?.includes(name));
		if (!button) throw new Error(`No button ${name}`);
		button.click();
	});
const links = () =>
	[...page.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
const opened = () =>
	[...page.querySelectorAll("button[aria-expanded=true]")].map((b) => b.textContent ?? "");
const ticked = () =>
	[...page.querySelectorAll("li li")].map((li) => li.textContent?.includes("(done)") ?? false);

describe("the first steps of a workspace", () => {
	it("ask what to do first, and open nothing before the person chose", () => {
		visit();
		expect(page.textContent).toContain("What do you want to do first?");
		expect(opened()).toEqual([]);
		expect(links()).toEqual([]);
	});

	it("lead to the next step only, and move on as the workspace fills", () => {
		visit();
		press("Talk to an agent");
		expect(ticked()).toEqual([false, false, false]);
		expect(links()).toEqual([["Choose a model", "/$workspace/settings/models"]]);

		visit({ hasModels: true });
		expect(ticked()).toEqual([true, false, false]);
		expect(links()).toEqual([["Define an agent", "/$workspace/agents?open=agent"]]);

		visit({ hasModels: true, hasAgent: true });
		expect(links()).toEqual([["Open Chat", "/$workspace/chat"]]);

		visit({ hasModels: true, hasAgent: true, hasChatted: true });
		expect(ticked()).toEqual([true, true, true]);
		expect(page.textContent).toMatch(/Talk to an agent.*Done.*See how/);
		expect(links()).toEqual([]);
	});

	it("untick a step whose thing is gone again", () => {
		visit({ hasModels: false, hasAgent: true });
		expect(ticked()).toEqual([false, true, false]);
		expect(links()).toEqual([["Choose a model", "/$workspace/settings/models"]]);
	});

	it("offer both hosts for a repository, and wait for the reading without a button", () => {
		visit();
		press("See how my repositories");
		expect(links()).toEqual([
			["Connect GitHub", "/$workspace/settings/github"],
			["Connect GitLab", "/$workspace/settings/gitlab"],
		]);
		visit({ hasRepository: true });
		expect(page.textContent).toContain("This happens by itself");
		expect(links()).toEqual([]);
	});

	it("offer the review only where the server does", () => {
		visit({ hasReview: null });
		expect(page.textContent).not.toContain("Have pull requests reviewed");
		visit({ hasRepository: true, hasModels: true });
		press("Have pull requests reviewed");
		expect(links()).toEqual([["Turn on the review", "/$workspace/agents?open=review"]]);
	});

	it("tell a member who does a step, and still lead them to Chat", () => {
		visit({}, false);
		press("Talk to an agent");
		expect(page.textContent).toContain("An owner or admin does this step.");
		expect(links()).toEqual([]);
		visit({ hasModels: true, hasAgent: true }, false);
		expect(links()).toEqual([["Open Chat", "/$workspace/chat"]]);
	});

	it("remember what is open, closed or hidden, for this workspace", () => {
		visit({ hasModels: true });
		expect(opened()).toHaveLength(1);
		press("Talk to an agent");
		visit({ hasModels: true });
		expect(opened()).toEqual([]);

		press("Hide");
		visit();
		expect(page.textContent).toBe("Show first steps");
		press("Show first steps");
		expect(page.textContent).toContain("What do you want to do first?");
	});

	it("leave once a workspace talks to agents and has its repositories, unless a review was chosen", () => {
		const settled = { hasModels: true, hasAgent: true, hasChatted: true, hasRepository: true };
		visit({ ...settled, hasScanned: true });
		expect(page.textContent).toBe("");

		visit({ ...settled });
		press("Have pull requests reviewed");
		visit({ ...settled, hasScanned: true });
		expect(links()).toEqual([["Turn on the review", "/$workspace/agents?open=review"]]);
		visit({ ...settled, hasScanned: true, hasReview: true });
		expect(page.textContent).toBe("");
	});

	it("work in a browser that refuses its storage", () => {
		const refused = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("denied");
		});
		const kept = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("denied");
		});
		visit();
		press("Talk to an agent");
		expect(opened()).toHaveLength(1);
		refused.mockRestore();
		kept.mockRestore();
	});
});
