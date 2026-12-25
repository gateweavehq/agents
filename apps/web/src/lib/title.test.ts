// @vitest-environment happy-dom

import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { PRODUCT_TITLE, useDocumentTitle } from "./title";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

function Titled({ title }: { title: string | undefined }) {
	useDocumentTitle(title);
	return createElement("p", null, title ?? "untitled");
}

let root: Root | undefined;
afterEach(() => {
	act(() => root?.unmount());
	root = undefined;
	document.title = "";
});

/** A router with one page per title, and one page that names nothing, as the workspace list. */
async function start(path: string) {
	const top = createRootRoute({ component: Outlet });
	const page = (to: string, title: string | undefined) =>
		createRoute({
			getParentRoute: () => top,
			path: to,
			component: () => createElement(Titled, { title }),
		});
	const router = createRouter({
		routeTree: top.addChildren([
			page("/repositories", "Repositories"),
			page("/runs", "Runs"),
			page("/loading", undefined),
			createRoute({
				getParentRoute: () => top,
				path: "/",
				component: () => createElement("p", null, "workspaces"),
			}),
		]),
		history: createMemoryHistory({ initialEntries: [path] }),
	});
	document.title = PRODUCT_TITLE;
	root = createRoot(document.body.appendChild(document.createElement("div")));
	await act(async () => {
		root?.render(createElement(RouterProvider, { router }));
		await router.load();
	});
	return async (to: string) => {
		await act(async () => {
			await router.navigate({ to });
		});
	};
}

it("names the tab after the page", async () => {
	await start("/repositories");
	expect(document.title).toBe("Repositories · Gateweave Agents");
});

it("gives a page without a title the product's name, not the page before it's", async () => {
	const go = await start("/repositories");
	await go("/");
	expect(document.body.textContent).toContain("workspaces");
	expect(document.title).toBe(PRODUCT_TITLE);
});

it("moves from one titled page to the next", async () => {
	const go = await start("/repositories");
	await go("/runs");
	expect(document.title).toBe("Runs · Gateweave Agents");
});

it("shows the product's name while a page has no title yet", async () => {
	const go = await start("/repositories");
	await go("/loading");
	expect(document.title).toBe(PRODUCT_TITLE);
});
