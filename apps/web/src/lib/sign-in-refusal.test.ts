import { describe, expect, it } from "vitest";
import { signInRefusal } from "./sign-in-refusal";

describe("signInRefusal", () => {
	it("says nothing when nothing was refused", () => {
		expect(signInRefusal(undefined)).toBeNull();
		expect(signInRefusal("")).toBeNull();
	});

	it("explains an address that cannot be linked to its account", () => {
		expect(signInRefusal("account_not_linked")).toContain("already has an account");
	});

	it("says what to do where the address belongs to another sign-in", () => {
		expect(signInRefusal("unable_to_link_account")).toContain("Sign in the way you did before");
	});

	it("says a closed server takes accounts by invitation, as the page that refuses does", () => {
		expect(signInRefusal("SIGN_UP_CLOSED")).toBe(
			"This server takes new accounts by invitation. Ask whoever runs it to invite you.",
		);
	});

	it("says a verification link failed, not a way of signing in", () => {
		expect(signInRefusal("TOKEN_EXPIRED")).toContain("has expired");
		expect(signInRefusal("INVALID_TOKEN")).toContain("does not work");
	});

	it("answers anything else in its own words, whatever the link says", () => {
		const message = signInRefusal("<script>alert(1)</script>");
		expect(message).toContain("did not work");
		expect(message).not.toContain("script");
		// Not the prototype's, which a lookup on a plain object would find.
		expect(signInRefusal("constructor")).toBe(message);
	});
});
