// @vitest-environment happy-dom
import { act, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "./markdown";

// What a tab opened before a deploy gets: the file it asks for is no longer served.
vi.mock("./chat-part", () => {
	throw new Error("Failed to fetch dynamically imported module");
});

// Its text is passed as `createElement`'s third argument.
const Drawn = Markdown as unknown as FunctionComponent<{ parts: boolean }>;

afterEach(() => vi.unstubAllGlobals());

describe("a part whose code cannot be loaded", () => {
	it("shows as its code block, with the reply around it", async () => {
		vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
		const element = document.createElement("div");
		const root = createRoot(element);
		const reply = 'Before\n\n```gateweave-ui\n{"component":"Table"}\n```';
		await act(async () => root.render(createElement(Drawn, { parts: true }, reply)));
		await act(() => vi.dynamicImportSettled());
		expect(element.textContent).toContain("Before");
		expect(element.querySelector("pre")?.textContent).toContain('"component":"Table"');
		await act(async () => root.unmount());
	});
});
