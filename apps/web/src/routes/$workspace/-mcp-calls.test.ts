// @vitest-environment happy-dom
import type { ToolCall } from "@gateweave/agents-model";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpCallsLedgerScope, mcpCallsLedgerKey } from "./mcp-calls";

vi.mock("@tanstack/react-router", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@tanstack/react-router")>();
	const { createElement: element } = await import("react");
	return {
		...actual,
		useHydrated: () => true,
		Link: ({ children }: { children?: ReactNode }) => element("a", null, children),
	};
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Loaded = Parameters<typeof McpCallsLedgerScope>[0]["loaded"];

function call(tool: string): ToolCall {
	return {
		id: `span-${tool}`,
		runId: `run-${tool}`,
		agentId: "agent-1",
		agentName: "Reviewer",
		server: "tracker",
		tool,
		step: 0,
		status: "ok",
		startedAt: 1000,
		endedAt: 1010,
		inputBytes: 20,
		outputBytes: 30,
	};
}

function loaded(tool: string, overrides: Partial<Loaded> = {}): Loaded {
	return {
		calls: [call(tool)],
		everyone: true,
		more: false,
		loaderId: `loader-${tool}`,
		observedAt: 1000,
		...overrides,
	};
}

const roots: Root[] = [];

afterEach(async () => {
	await act(async () => {
		for (const root of roots.splice(0)) root.unmount();
	});
	document.body.replaceChildren();
});

async function render(scope: Parameters<typeof McpCallsLedgerScope>[0]) {
	const container = document.body.appendChild(document.createElement("div"));
	const root = createRoot(container);
	roots.push(root);
	await act(async () => {
		root.render(createElement(McpCallsLedgerScope, scope));
	});
	return { container, root };
}

async function rerender(root: Root, scope: Parameters<typeof McpCallsLedgerScope>[0]) {
	await act(async () => {
		root.render(createElement(McpCallsLedgerScope, scope));
	});
}

describe("mcpCallsLedgerKey", () => {
	it("changes when client navigation changes the workspace", () => {
		const page = loaded("search");
		expect(mcpCallsLedgerKey("alpha", page)).not.toBe(mcpCallsLedgerKey("beta", page));
	});

	it("changes when membership visibility changes", () => {
		const page = loaded("search");
		expect(mcpCallsLedgerKey("alpha", page)).not.toBe(
			mcpCallsLedgerKey("alpha", { ...page, everyone: false }),
		);
	});

	it("changes with the loader identity so a fresh result cannot reuse rows or paging", () => {
		const page = loaded("search");
		expect(mcpCallsLedgerKey("alpha", page)).not.toBe(
			mcpCallsLedgerKey("alpha", { ...page, loaderId: "loader-next" }),
		);
	});
});

describe("McpCallsLedgerScope", () => {
	it("drops the previous workspace's rows when client navigation changes the workspace", async () => {
		const { container, root } = await render({ slug: "alpha", loaded: loaded("search_alpha") });
		expect(container.textContent).toContain("search_alpha");

		await rerender(root, { slug: "beta", loaded: loaded("search_beta") });

		expect(container.textContent).toContain("search_beta");
		expect(container.textContent).not.toContain("search_alpha");
	});

	it("drops broader-role rows after a downgrade reloads the same workspace", async () => {
		const { container, root } = await render({ slug: "alpha", loaded: loaded("everyone_call") });
		expect(container.textContent).toContain("everyone_call");

		await rerender(root, {
			slug: "alpha",
			loaded: loaded("own_call", { everyone: false, loaderId: "loader-downgraded" }),
		});

		expect(container.textContent).toContain("own_call");
		expect(container.textContent).not.toContain("everyone_call");
	});
});
