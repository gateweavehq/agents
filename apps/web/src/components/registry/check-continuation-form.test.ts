// @vitest-environment happy-dom
import type { CheckContinuationSettings } from "@gateweave/agents-model";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { CheckContinuation } from "./check-continuation";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const settings = (enabled: boolean, name = "test"): CheckContinuationSettings => ({
	enabled,
	checks: [{ appId: 15368, name }],
	maxTurnsPerPr: 3,
});

let root: Root | undefined;
let page: HTMLElement;
afterEach(() => {
	act(() => root?.unmount());
	document.body.innerHTML = "";
});

type Save = (settings: CheckContinuationSettings, revision: string | null) => Promise<void>;

/** Draws the form, or redraws it with what a refresh of the page brought. */
function show(saved: CheckContinuationSettings, revision: string, onSave: Save = async () => {}) {
	if (!page?.isConnected) {
		page = document.body.appendChild(document.createElement("div"));
		root = createRoot(page);
	}
	act(() =>
		root?.render(
			createElement(CheckContinuation, {
				settings: saved,
				revision,
				on: true,
				admin: true,
				onSave,
			}),
		),
	);
}

const element = <T extends Element>(selector: string) => {
	const found = page.querySelector<T>(selector);
	if (!found) throw new Error(`No ${selector}`);
	return found;
};
const name = () => element<HTMLInputElement>('[aria-label="Name of check 1"]');
const allowed = () => element('[role="checkbox"]').getAttribute("aria-checked");
const type = (value: string) =>
	act(() => {
		const input = name();
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
const submit = () =>
	act(async () => {
		element("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
	});

it("takes over another admin's change when the person changed nothing", async () => {
	const sent: unknown[] = [];
	const onSave: Save = async (made, revision) => void sent.push([made.enabled, revision]);
	show(settings(true), "r1", onSave);
	show(settings(false), "r2", onSave);
	expect(allowed()).toBe("false");
	expect(page.textContent).not.toContain("Somebody else changed");
	await submit();
	expect(sent).toEqual([[false, "r2"]]);
});

it("keeps what the person typed, says so, and saves under the revision it was loaded with", async () => {
	const sent: unknown[] = [];
	const onSave: Save = async (_, revision) => {
		sent.push(revision);
		throw new Error(
			"Somebody else changed this setting. Nothing was saved. The form now shows what is saved.",
		);
	};
	show(settings(true), "r1", onSave);
	type("lint");
	show(settings(false), "r2", onSave);
	expect(name().value).toBe("lint");
	expect(page.textContent).toContain("Somebody else changed this setting.");
	await submit();
	expect(sent).toEqual(["r1"]);
	// Refused: the form shows what is saved now.
	expect(name().value).toBe("test");
	expect(allowed()).toBe("false");
	expect(page.textContent).not.toContain("Somebody else changed");
});

it("keeps what the person typed when a save fails for another reason", async () => {
	const onSave: Save = async () => {
		throw new Error("No network");
	};
	show(settings(true), "r1", onSave);
	type("lint");
	await submit();
	expect(name().value).toBe("lint");
});

it("locks the whole form while it saves", async () => {
	let done = () => {};
	const onSave: Save = () =>
		new Promise<void>((resolve) => {
			done = resolve;
		});
	show(settings(true), "r1", onSave);
	type("lint");
	await submit();
	const controls = [...page.querySelectorAll("form input, form button")];
	// The checkbox, both fields of the check, its removal, adding one, the turns and Save.
	expect(controls.length).toBeGreaterThanOrEqual(7);
	for (const control of controls) expect(control.closest("fieldset[disabled]")).not.toBeNull();
	await act(async () => done());
	expect(page.querySelector("fieldset[disabled]")).toBeNull();
	show(settings(true, "lint"), "r2", onSave);
	expect(name().value).toBe("lint");
	expect(page.textContent).not.toContain("Somebody else changed");
});
