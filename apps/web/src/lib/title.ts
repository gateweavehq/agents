import { useEffect } from "react";

/** The tab title of a page that names nothing of its own, as the root route's `head` sets it. */
export const PRODUCT_TITLE = "Gateweave Agents";

/** The title a route's `head` gives, so that the server's answer and a shared link carry it. */
export function titleMeta(title: string) {
	return { title: `${title} · ${PRODUCT_TITLE}` };
}

/**
 * Names the browser tab after what is on screen, e.g. "Repositories · Gateweave Agents".
 * The router sets the root's title only once, so a title set here outlived its page: a page
 * without one, such as the workspace list, sign-in or "Page not found", kept the tab title of the
 * page before it. So the product's title comes back when the page goes, and when it has no title.
 */
export function useDocumentTitle(title: string | undefined): void {
	useEffect(() => {
		document.title = title ? `${title} · ${PRODUCT_TITLE}` : PRODUCT_TITLE;
		return () => {
			document.title = PRODUCT_TITLE;
		};
	}, [title]);
}
