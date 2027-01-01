/** A new value for every response, so a script tag injected into a page cannot guess it. */
export function newNonce(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return btoa(String.fromCharCode(...bytes));
}

/** The pages a search should find: the start page and sign-in. */
const FOUND_IN_SEARCH = new Set(["/", "/login"]);

/**
 * Whether search engines are asked to leave an answer out: everything for signed-in people or with
 * something secret in its address, and all of a staging copy. The public demo is left as it is.
 * A header, not a `robots.txt` rule, which would keep a crawler from ever reading it.
 */
export function keptOutOfSearch(url: URL, demo: boolean): boolean {
	if (demo) return false;
	const staging = /(^|-)staging(-|$)/.test(url.hostname.split(".")[0] ?? "");
	// A query on a public page can carry an address to return to, an invitation's among them.
	return staging || !FOUND_IN_SEARCH.has(url.pathname) || url.search !== "";
}

/** Where GitHub keeps the pictures it gives at sign-in. */
const GITHUB_PICTURES = "https://avatars.githubusercontent.com";

/** Whether a host can go in a policy as it is. A URL may hold a semicolon, which ends a directive. */
function isPlainHost(host: string): boolean {
	return /^[\w.:[\]-]+$/.test(host);
}

/** The origin of a configured address, or nothing for one that is not a web address. */
function webOrigin(address: string | undefined): string | undefined {
	if (!address) return undefined;
	try {
		const url = new URL(address);
		const isWeb = url.protocol === "https:" || url.protocol === "http:";
		return isWeb && isPlainHost(url.host) ? url.origin : undefined;
	} catch {
		return undefined;
	}
}

export interface PagePolicyOptions {
	/** The address of the page, whose host its chat socket opens on. */
	url: URL;
	/** The OpenID Connect provider this deployment signs in through, if any. */
	oidcIssuer?: string | undefined;
}

/**
 * What a page of Agents may load. A conversation shows what a model wrote and acts for the person
 * reading it, and a model can be led into writing anything, so a script that got in would be the
 * worst thing that could happen here, and nothing but Agents may frame these pages.
 *
 * Styles stay at `'unsafe-inline'`: Radix sets `style` attributes and Sonner adds a style tag, and a
 * style cannot run code the way a script can.
 *
 * Images are the one thing a page shows from elsewhere: a member's picture, from where their sign-in
 * got it. Allowing every host would let a script that got in carry a conversation out in an image's
 * address, so a picture from any other host shows the member's initials instead.
 */
export function contentSecurityPolicy(nonce: string, { url, oidcIssuer }: PagePolicyOptions) {
	const pictures = [GITHUB_PICTURES, webOrigin(oidcIssuer)].filter(Boolean).join(" ");
	// `'self'` covers the socket in the specification, but browsers came to that at different times.
	const scheme = url.protocol === "https:" ? "wss:" : "ws:";
	const socket = isPlainHost(url.host) ? ` ${scheme}//${url.host}` : "";
	return [
		"default-src 'none'",
		`script-src 'self' 'nonce-${nonce}'`,
		"style-src 'self' 'unsafe-inline'",
		`img-src 'self' data: ${pictures}`,
		"font-src 'self'",
		`connect-src 'self'${socket}`,
		"frame-ancestors 'none'",
		"base-uri 'none'",
		"form-action 'self'",
	].join("; ");
}

/**
 * Adds the headers every response gets, and the ones a page gets, to what the app answered. A
 * response with a stricter rule for referrers keeps it.
 */
export function withSecurityHeaders(
	request: Request,
	response: Response,
	{
		nonce,
		oidcIssuer,
		demo = false,
	}: { nonce: string; oidcIssuer?: string | undefined; demo?: boolean },
): Response {
	// A socket's upgrade. It has no headers a browser reads, and a copy would lose the socket.
	if (response.status === 101) return response;

	const secured = new Response(response.body, response);
	const { headers } = secured;
	const url = new URL(request.url);
	headers.set("X-Content-Type-Options", "nosniff");
	if (keptOutOfSearch(url, demo)) headers.set("X-Robots-Tag", "noindex");
	// An invitation's id and a reset's token are in their pages' addresses. This keeps paths and
	// queries from other sites.
	if (!headers.has("Referrer-Policy")) {
		headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
	}
	if (url.protocol === "https:") {
		// Not `includeSubDomains`: on a self-hosted deployment those hosts are someone else's.
		headers.set("Strict-Transport-Security", "max-age=31536000");
	}
	if (
		headers.get("Content-Type")?.startsWith("text/html") &&
		!headers.has("Content-Security-Policy")
	) {
		headers.set("Content-Security-Policy", contentSecurityPolicy(nonce, { url, oidcIssuer }));
		// For browsers that predate `frame-ancestors`.
		headers.set("X-Frame-Options", "DENY");
		// Agents uses none of these, so a script that got into a page cannot ask for them.
		headers.set(
			"Permissions-Policy",
			"camera=(), microphone=(), geolocation=(), payment=(), usb=()",
		);
		// The page carries this response's nonce, and what it shows depends on who is signed in.
		headers.set("Cache-Control", "private, no-store");
	}
	return secured;
}
