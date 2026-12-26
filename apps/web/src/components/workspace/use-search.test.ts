// @vitest-environment happy-dom
import { Bot } from "lucide-react";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matching, SearchDialog, type SearchEntry, type SearchGroup } from "./search-dialog";
import { useSearch } from "./use-search";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
Element.prototype.scrollIntoView ??= () => {};

const run = vi.fn<(id: string) => void>();
const entry = (id: string, label: string, more: Partial<SearchEntry> = {}): SearchEntry => ({
	id,
	label,
	icon: Bot,
	run: () => run(id),
	...more,
});
const GROUPS: SearchGroup[] = [
	{ heading: "Pages", entries: [entry("chat", "Chat"), entry("runs", "Runs")] },
	{
		heading: "Agents",
		whenTyped: true,
		entries: [
			...Array.from({ length: 10 }, (_, i) =>
				entry(`r${i}`, `Reviewer ${i}`, { hint: "acme/web" }),
			),
			entry("late", "Runs keeper"),
		],
	},
];

const Dialog = ({ onClose }: { onClose: () => void }) =>
	createElement(SearchDialog, {
		placeholder: "Search",
		description: "Go somewhere.",
		groups: GROUPS,
		forText: (text) => entry("text", `Search findings for “${text}”`),
		onClose,
	});

let load = vi.fn(async () => Dialog);
let open: () => void;
function Page() {
	const search = useSearch(load);
	open = search.open;
	return createElement("main", null, createElement("input", { id: "own" }), search.dialog);
}

let root: Root;
const start = async () => {
	root = createRoot(document.body.appendChild(document.createElement("div")));
	await act(async () => root.render(createElement(Page)));
};
beforeEach(() => {
	run.mockReset();
	toastError.mockReset();
	load = vi.fn(async () => Dialog);
});
afterEach(() => {
	act(() => root.unmount());
	document.body.innerHTML = "";
});

const press = (key: string, more: KeyboardEventInit = {}) =>
	act(async () => {
		(document.activeElement ?? document.body).dispatchEvent(
			new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }),
		);
	});
const ctrlK = () => press("k", { ctrlKey: true });
const dialog = () => document.querySelector('[role="dialog"]');
const items = () => [...document.querySelectorAll("[cmdk-item]")].map((item) => item.textContent);
const type = (text: string) =>
	act(async () => {
		const input = document.querySelector<HTMLInputElement>("[cmdk-input]");
		if (!input) throw new Error("No search field");
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});

describe("the search on Ctrl K", () => {
	it("opens and closes with the keys, also from a text field", async () => {
		await start();
		document.querySelector<HTMLInputElement>("#own")?.focus();
		await ctrlK();
		expect(dialog()).not.toBeNull();
		await ctrlK();
		expect(dialog()).toBeNull();
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("leaves another dialog alone", async () => {
		await start();
		const form = document.body.appendChild(document.createElement("div"));
		form.setAttribute("role", "dialog");
		await ctrlK();
		expect(document.querySelector("[cmdk-input]")).toBeNull();
		form.remove();
		await ctrlK();
		expect(document.querySelector("[cmdk-input]")).not.toBeNull();
	});

	it("begins with the short lists, and finds the long ones by name", async () => {
		await start();
		await act(async () => open());
		expect(items()).toEqual(["Chat", "Runs"]);
		await type("runs");
		expect(items()).toEqual(["Runs", "Runs keeper", "Search findings for “runs”"]);
		await type("review web");
		expect(items()).toHaveLength(9);
		expect(document.body.textContent).toContain("2 more. Type more of the name.");
	});

	it("goes to the entry chosen with the keyboard, and closes", async () => {
		await start();
		await ctrlK();
		await type("runs");
		await press("ArrowDown");
		await press("Enter");
		expect(run.mock.calls).toEqual([["late"]]);
		expect(dialog()).toBeNull();
	});

	it("says so when its code cannot be loaded, and tries again", async () => {
		load = vi.fn(async () => Dialog);
		load.mockRejectedValueOnce(new Error("gone")).mockRejectedValueOnce(new Error("gone"));
		await start();
		expect(toastError).not.toHaveBeenCalled();
		await ctrlK();
		expect(toastError).toHaveBeenCalledOnce();
		await ctrlK();
		expect(dialog()).not.toBeNull();
	});
});

describe("matching", () => {
	it("wants every word, in the name, the hint or the other words", () => {
		const entries = [
			entry("a", "Deploy helper", { hint: "acme/web" }),
			entry("b", "Web tester"),
			entry("c", "Models", { keywords: ["settings", "key"] }),
		];
		const ids = (text: string) => matching(entries, text).map(({ id }) => id);
		expect(ids("")).toEqual(["a", "b", "c"]);
		expect(ids(" WEB ")).toEqual(["b", "a"]);
		expect(ids("web deploy")).toEqual(["a"]);
		expect(ids("key")).toEqual(["c"]);
		expect(ids("nothing")).toEqual([]);
	});
});
