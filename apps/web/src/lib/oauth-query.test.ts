import { describe, expect, it } from "vitest";
import { signedOAuthQuery } from "./oauth-query";

describe("signedOAuthQuery", () => {
	it("drops parameters the issuer did not sign", () => {
		const signed = signedOAuthQuery(
			"?response_type=code&utm_source=share&ba_param=response_type&ba_param=ba_param&sig=abc",
		);
		expect(signed).toBe("response_type=code&ba_param=response_type&ba_param=ba_param&sig=abc");
	});

	it("keeps repeated signed values", () => {
		const signed = signedOAuthQuery(
			"?resource=one&resource=two&ba_param=resource&ba_param=ba_param&sig=abc&utm_source=share",
		);
		const params = new URLSearchParams(signed ?? "");
		expect(params.getAll("resource")).toEqual(["one", "two"]);
		expect(params.has("utm_source")).toBe(false);
	});

	it("has no signed query without a signature and parameter list", () => {
		expect(signedOAuthQuery("?response_type=code&sig=abc")).toBeNull();
		expect(signedOAuthQuery("?response_type=code&ba_param=response_type")).toBeNull();
		expect(signedOAuthQuery("")).toBeNull();
	});
});
