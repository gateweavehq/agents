import { beforeEach, describe, expect, it, vi } from "vitest";

const { $fetch } = vi.hoisted(() => ({ $fetch: vi.fn() }));
vi.mock("#/lib/auth-client", () => ({ authClient: { $fetch } }));

const { ask, send, UNREACHABLE } = await import("./server-settings");

describe("asking the server from This server's settings", () => {
	beforeEach(() => {
		$fetch.mockReset();
	});

	it("says the server could not be reached when no answer comes, instead of throwing", async () => {
		// better-fetch rejects on a dropped connection; a rejection left the form's button disabled.
		$fetch.mockRejectedValue(new TypeError("Failed to fetch"));
		await expect(send("/deployment/sign-up", { signUp: "open" })).resolves.toBe(UNREACHABLE);
		await expect(ask("/deployment/get", {})).resolves.toEqual({ error: UNREACHABLE });
	});

	it("passes on the server's refusal and its answer", async () => {
		$fetch.mockResolvedValueOnce({ data: null, error: { code: "SESSION_NOT_FRESH" } });
		await expect(send("/deployment/allow/add", { entry: "a.example" })).resolves.toMatch(
			/^You signed in a while ago/,
		);
		$fetch.mockResolvedValueOnce({ data: { total: 1 }, error: null });
		await expect(ask("/deployment/get", {})).resolves.toEqual({ data: { total: 1 } });
		$fetch.mockResolvedValueOnce({ data: {}, error: null });
		await expect(send("/deployment/trust-provider", { trust: true })).resolves.toBeNull();
	});
});
