import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("an auth request that gets no answer", () => {
	it("comes back as an error the form can show, instead of rejecting", async () => {
		vi.stubEnv("BETTER_AUTH_URL", "http://localhost:4720");
		const fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
		vi.stubGlobal("fetch", fetch);
		const { authClient } = await import("./auth-client");
		const { UNREACHABLE } = await import("./unreachable");

		const result = await authClient.requestPasswordReset({ email: "someone@example.com" });

		expect(fetch).toHaveBeenCalled();
		expect(result.error?.message).toBe(UNREACHABLE);
	});
});
