import { describe, expect, it } from "vitest";
import { passwordResetLink } from "./reset-link";

describe("passwordResetLink", () => {
	it("moves Better Auth's token from the path to the page's fragment", () => {
		expect(
			passwordResetLink(
				"https://agents.example.com/api/auth/reset-password/secret-token?callbackURL=%2Freset-password",
			),
		).toBe("https://agents.example.com/reset-password#secret-token");
	});

	it("keeps a relative callback's query on this server", () => {
		expect(
			passwordResetLink(
				"https://agents.example.com/api/auth/reset-password/secret-token?callbackURL=%2Freset-password%3Ffrom%3Demail",
			),
		).toBe("https://agents.example.com/reset-password?from=email#secret-token");
	});

	it.each([
		"https://agents.example.com/reset-password#secret-token",
		"https://agents.example.com/api/auth/reset-password/?callbackURL=%2Freset-password",
		"https://agents.example.com/api/auth/reset-password/extra/part?callbackURL=%2Freset-password",
		"https://agents.example.com/api/auth/reset-password/secret-token?callbackURL=https%3A%2F%2Felsewhere.example%2Freset-password",
	])("refuses a link it cannot make safe: %s", (url) => {
		expect(() => passwordResetLink(url)).toThrow();
	});
});
