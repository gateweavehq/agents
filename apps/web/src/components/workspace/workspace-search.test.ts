// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Named } from "#/lib/names";
import { WorkspaceSearch } from "./workspace-search";

const page = vi.hoisted(() => ({
	slug: "first",
	answers: new Map<string, (names: Named[]) => void>(),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {} }));
vi.mock("./context", () => ({
	isAdmin: () => false,
	useMyRole: () => "member",
	useWorkspace: () => ({ slug: page.slug, demo: false }),
}));
vi.mock("#/lib/names", () => ({
	getNames: ({ data }: { data: string }) =>
		new Promise<Named[]>((resolve) => page.answers.set(data, resolve)),
}));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
Element.prototype.scrollIntoView ??= () => {};

it("offers no name of the last workspace while the next one's are loading", async () => {
	const root = createRoot(document.body.appendChild(document.createElement("div")));
	const show = () => act(async () => root.render(createElement(WorkspaceSearch, { onClose() {} })));
	const answer = (slug: string, name: string) =>
		act(async () => page.answers.get(slug)?.([{ kind: "project", id: slug, name }]));
	const shown = () => document.querySelector('[role="listbox"]')?.textContent;

	await show();
	await act(async () => {
		const input = document.querySelector<HTMLInputElement>("[cmdk-input]");
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "shop");
		input?.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await answer("first", "Shop one");
	expect(shown()).toContain("Shop one");

	page.slug = "second";
	await show();
	expect(shown()).not.toContain("Shop one");
	await answer("second", "Shop two");
	expect(shown()).toContain("Shop two");
	await act(async () => root.unmount());
});
