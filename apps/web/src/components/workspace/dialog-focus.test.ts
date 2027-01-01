// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "#/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "#/components/ui/dropdown-menu";

// Every dialog of the app is opened by state, with no trigger to give the focus back to.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

interface Case {
	/** Opens it from a menu rather than from a button. */
	menu?: boolean;
	/** Takes the row with its button away as the dialog closes, as deleting does. */
	remove?: boolean;
	/** The row goes only a moment later, once the list was read again. */
	late?: boolean;
	/** The button has the focus again before the dialog gives it back, as a closing menu does. */
	taken?: boolean;
	/** Puts the row in a section with a heading of its own. */
	section?: boolean;
	/** The dialog's field takes the focus as it is drawn. */
	autoFocus?: boolean;
	/** The button is off by the time the dialog closes. */
	switchOff?: boolean;
}

function Page({ menu, remove, late, taken, section, autoFocus, switchOff }: Case) {
	const [open, setOpen] = useState(false);
	const [gone, setGone] = useState(false);
	const [used, setUsed] = useState(false);
	const close = () => {
		if (taken) setTimeout(() => document.querySelector<HTMLElement>("#opener")?.focus(), 0);
		if (remove && late) setTimeout(() => act(() => setGone(true)), 10);
		else if (remove) setGone(true);
		setUsed(true);
		setOpen(false);
	};
	const button = (more: object) =>
		createElement("button", { type: "button", id: "opener", ...more }, "Rule one");
	const row = menu
		? createElement(
				DropdownMenu,
				null,
				createElement(DropdownMenuTrigger, { asChild: true }, button({})),
				createElement(
					DropdownMenuContent,
					null,
					createElement(DropdownMenuItem, { onSelect: () => setOpen(true) }, "Delete"),
				),
			)
		: button({ onClick: () => setOpen(true), disabled: switchOff && used });
	const dialog =
		open &&
		createElement(
			Dialog,
			{ open: true, onOpenChange: (next: boolean) => !next && close() },
			createElement(
				DialogContent,
				null,
				createElement(DialogTitle, null, "Delete rule one?"),
				createElement(DialogDescription, null, "It goes for good."),
				createElement("input", { autoFocus }),
			),
		);
	return createElement(
		"main",
		null,
		createElement("h1", null, "Servers"),
		createElement(
			section ? "section" : "div",
			null,
			createElement("h2", null, "Rules"),
			!gone && row,
			dialog,
		),
	);
}

let root: Root | undefined;
afterEach(async () => {
	act(() => root?.unmount());
	// The focus goes back a moment after the dialog is gone, while there is still a page.
	await new Promise((resolve) => setTimeout(resolve, 0));
	root = undefined;
	document.body.innerHTML = "";
});

const later = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const press = async (key: string) => {
	await act(async () => {
		(document.activeElement ?? document.body).dispatchEvent(
			new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
		);
	});
	await later();
};
const dialog = () => document.querySelector('[role="dialog"]');

/** Opens the dialog with the keyboard, closes it with Escape, and says what has the focus. */
async function focusAfter(how: Case) {
	const made = createRoot(document.body.appendChild(document.createElement("div")));
	root = made;
	await act(async () => made.render(createElement(Page, how)));
	const opener = document.querySelector<HTMLButtonElement>("#opener");
	opener?.focus();
	if (how.menu) {
		await press("Enter");
		expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
		await press("Enter");
	} else {
		await act(async () => opener?.click());
		await later();
	}
	expect(dialog()?.contains(document.activeElement)).toBe(true);
	await press("Escape");
	expect(dialog()).toBeNull();
	return document.activeElement?.textContent;
}

describe("when a dialog closes, the focus", () => {
	it("goes back to the button that opened it", async () => {
		expect(await focusAfter({})).toBe("Rule one");
	});

	it("goes back to it when a field of the dialog had asked for the focus", async () => {
		expect(await focusAfter({ autoFocus: true })).toBe("Rule one");
	});

	it("goes back to the menu's button when it was opened from a menu", async () => {
		expect(await focusAfter({ menu: true })).toBe("Rule one");
		act(() => root?.unmount());
		expect(await focusAfter({ menu: true, autoFocus: true })).toBe("Rule one");
	});

	it("goes to the section's heading when what opened it is gone", async () => {
		expect(await focusAfter({ remove: true, section: true })).toBe("Rules");
		act(() => root?.unmount());
		expect(await focusAfter({ remove: true, section: true, menu: true })).toBe("Rules");
	});

	it("goes to the section's heading when what opened it goes a moment later", async () => {
		expect(await focusAfter({ remove: true, late: true, section: true })).toBe("Rules");
		act(() => root?.unmount());
		const taken = { remove: true, late: true, taken: true, section: true };
		expect(await focusAfter(taken)).toBe("Rules");
	});

	it("goes to the page's heading when there is no section, or the button is off", async () => {
		expect(await focusAfter({ remove: true })).toBe("Servers");
		act(() => root?.unmount());
		expect(await focusAfter({ switchOff: true })).toBe("Servers");
	});
});
