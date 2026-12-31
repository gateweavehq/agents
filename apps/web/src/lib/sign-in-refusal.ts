const REFUSALS: Record<string, string> = {
	access_denied: "You chose not to sign in that way.",
	account_not_linked:
		"This address already has an account here, and we could not confirm it is yours. Sign in with your password. If you have not verified the address yet, do that first.",
	unable_to_link_account:
		"This address already belongs to an account with another sign-in. Sign in the way you did before, or ask whoever runs this server.",
	email_not_found: "We were not given an email address for you, and an account needs one.",
	TOKEN_EXPIRED: "That link to verify your email address has expired.",
	INVALID_TOKEN: "That link to verify your email address does not work.",
	SIGN_UP_CLOSED:
		"This server takes new accounts by invitation. Ask whoever runs it to invite you.",
};

/** Whether this code came back from a link that was to verify an address. */
export function isVerificationRefusal(code: string | undefined): boolean {
	return code === "TOKEN_EXPIRED" || code === "INVALID_TOKEN";
}

/**
 * What to tell someone whose sign-in through GitHub or another provider came back with this code.
 * Only ever words of ours, and never the `error_description` beside it: anyone can make a link, and
 * it would put their text on the sign-in page.
 */
export function signInRefusal(code: string | undefined): string | null {
	if (!code) return null;
	return Object.hasOwn(REFUSALS, code)
		? (REFUSALS[code] ?? null)
		: "That way of signing in did not work. Try again, or use your password.";
}
