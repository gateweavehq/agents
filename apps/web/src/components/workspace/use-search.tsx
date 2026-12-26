import { type ComponentType, type ReactNode, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useHotkeys } from "#/lib/hotkeys";

type Search = ComponentType<{ onClose: () => void }>;

/** A form or a question on screen keeps the keyboard, so that nobody loses what they typed in it. */
const otherIsOpen = () =>
	document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null;

/**
 * Ctrl K, or Cmd K, opens and closes the search. Its code loads after the page and not with it.
 * `load` has to be the same function on every render.
 */
export function useSearch(load: () => Promise<Search>): { open: () => void; dialog: ReactNode } {
	// Kept in an object: React would call a bare component as an update of the state.
	const [loaded, setLoaded] = useState<{ Search: Search } | null>(null);
	const [isOpen, setIsOpen] = useState(false);

	const get = useCallback(() => load().then((Search) => setLoaded({ Search })), [load]);
	// A failure here is not worth a word: opening the search tries again.
	useEffect(() => void get().catch(() => undefined), [get]);

	const open = useCallback(() => {
		setIsOpen(true);
		if (loaded) return;
		get().catch(() => {
			setIsOpen(false);
			toast.error("The search could not be loaded. Reload the page.");
		});
	}, [get, loaded]);
	const close = useCallback(() => setIsOpen(false), []);

	useHotkeys({
		"mod+k": () => {
			if (isOpen) close();
			else if (!otherIsOpen()) open();
		},
	});

	return { open, dialog: isOpen && loaded ? <loaded.Search onClose={close} /> : null };
}
