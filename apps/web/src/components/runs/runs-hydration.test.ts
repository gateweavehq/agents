// @vitest-environment happy-dom

import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { act, createElement, type ReactNode, useLayoutEffect } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { RunEntry } from "#/lib/runs";

const getRuns = vi.fn();
vi.mock("#/lib/runs", () => ({ getRuns }));

const startedAt = Date.UTC(2026, 0, 2, 0, 30);
const run: RunEntry = {
	id: "run",
	agentId: "agent",
	agentName: "Reviewer",
	conversationId: null,
	startedBy: "user",
	startedByName: "Reviewer",
	provider: "anthropic",
	model: "test",
	status: "running",
	error: null,
	steps: 0,
	inputTokens: 0,
	outputTokens: 0,
	cachedInputTokens: 0,
	cost: null,
	costReported: false,
	sandboxSeconds: null,
	startedAt,
	endedAt: null,
	parentRunId: null,
	parentSpanId: null,
	rootRunId: null,
	edge: null,
	depth: 0,
	teamPath: null,
	triggerId: null,
	triggerName: null,
	pullRequest: null,
	replayOf: null,
	checkStart: null,
	total: {
		runs: 1,
		running: 1,
		succeeded: 0,
		pricedSuccesses: 0,
		succeededCost: 0,
		inputTokens: 0,
		outputTokens: 0,
		cost: 0,
		unpriced: 0,
		sandboxSeconds: 0,
		sandboxCost: 0,
	},
};

type RunsRoute = typeof import("#/routes/$workspace/runs.index").Route;
type PageData = RunsRoute["types"]["loaderData"];

function OnCommit({ content, observe }: { content: ReactNode; observe: () => void }) {
	useLayoutEffect(observe, [observe]);
	return content;
}

async function loadRoute(hydration?: { data: PageData; observe: () => void }) {
	// The local date formatter captures the time zone when its module loads.
	vi.resetModules();
	const { Route } = await import("#/routes/$workspace/runs.index");
	const { WorkspaceProvider } = await import("#/components/workspace/context");
	const providerProps = {
		workspace: {
			id: "workspace",
			slug: "example",
			name: "Example",
			role: "owner" as const,
			userId: "user",
			user: { id: "user", name: "Reviewer", email: "reviewer@example.test", image: null },
			legal: undefined,
			demo: false,
			exportEnabled: false,
			flows: false,
			demoCreatedAt: undefined,
		},
		children: createElement(Outlet),
	};
	const root = createRootRoute();
	const workspace = createRoute({
		getParentRoute: () => root,
		path: "$workspace",
		component: () => createElement(WorkspaceProvider, providerProps),
	});
	Object.assign(Route.options, { id: "/runs/", path: "/runs/", getParentRoute: () => workspace });
	if (hydration) {
		const RunsPage = Route.options.component;
		if (!RunsPage) throw new Error("No Runs component");
		// Give the browser the loader data it would receive in the document.
		Route.options.loader = () => hydration.data;
		Route.update({
			component: () =>
				createElement(OnCommit, { observe: hydration.observe, content: createElement(RunsPage) }),
		});
	}
	const router = createRouter({
		routeTree: root.addChildren([workspace.addChildren([Route])]),
		history: createMemoryHistory({ initialEntries: ["/example/runs"] }),
		isServer: !hydration,
	});
	await router.load();
	// Use the router's SSR mode so the browser expects the server's Suspense boundaries.
	if (hydration) router.ssr = { manifest: undefined };
	return router;
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

it.each([
	["America/Los_Angeles", "Jan 1, 2026, 4:30 PM"],
	["Asia/Tokyo", "Jan 2, 2026, 9:30 AM"],
])("hydrates the same run and then uses the browser clock in %s", async (zone, localTitle) => {
	vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
	vi.stubEnv("TZ", "UTC");
	const now = vi.spyOn(Date, "now").mockReturnValue(startedAt + 59_999);
	getRuns.mockResolvedValue({ runs: [run], more: false, everyone: true });
	const server = await loadRoute();
	const container = document.createElement("div");
	container.innerHTML = renderToString(createElement(RouterProvider, { router: server }));

	const row = () => container.querySelector("li");
	const readTime = () => {
		const start = row()?.querySelector("[title]");
		return { relative: start?.textContent, title: start?.getAttribute("title") };
	};
	const initial = { relative: "just now", title: "Fri, Jan 2, 12:30 AM UTC" };
	expect(readTime()).toEqual(initial);
	expect(row()?.textContent).toContain("60.0 s");

	const snapshot = server.state.matches.at(-1)?.loaderData;
	if (!snapshot) throw new Error("No Runs loader data");
	vi.stubEnv("TZ", zone);
	now.mockReturnValue(startedAt + 60_000);
	const firstCommit = vi.fn();
	const browser = await loadRoute({
		data: JSON.parse(JSON.stringify(snapshot)),
		observe: () => firstCommit(readTime(), row()?.textContent),
	});

	const warnings = vi.spyOn(console, "error").mockImplementation(() => {});
	const errors: unknown[] = [];
	const serverRow = row();
	let root: ReturnType<typeof hydrateRoot> | undefined;
	try {
		await act(() => {
			root = hydrateRoot(container, createElement(RouterProvider, { router: browser }), {
				onRecoverableError: (error) => errors.push(error),
			});
		});
		expect(errors).toEqual([]);
		expect(warnings).not.toHaveBeenCalled();
		expect(firstCommit).toHaveBeenCalledExactlyOnceWith(initial, expect.stringContaining("60.0 s"));
		expect(row()).toBe(serverRow);
		expect(readTime()).toEqual({ relative: "1 minute ago", title: localTitle });
		expect(row()?.textContent).toContain("1 min 0 s");
	} finally {
		await act(() => root?.unmount());
	}
});
