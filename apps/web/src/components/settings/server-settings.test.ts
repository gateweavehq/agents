import { beforeEach, describe, expect, it, vi } from "vitest";

const { $fetch } = vi.hoisted(() => ({ $fetch: vi.fn() }));
vi.mock("#/lib/auth-client", () => ({ authClient: { $fetch } }));

const { ask, change, send, UNCONFIRMED, UNREACHABLE } = await import("./server-settings");

describe("asking the server from This server's settings", () => {
	beforeEach(() => {
		$fetch.mockReset();
	});

	it("says the server could not be reached when no answer comes, instead of throwing", async () => {
		// better-fetch rejects on a dropped connection; a rejection left the form's button disabled.
		$fetch.mockRejectedValue(new TypeError("Failed to fetch"));
		await expect(ask("/deployment/get", {})).resolves.toEqual({ error: UNREACHABLE });
	});

	it("says a change that got no answer may or may not be saved, and reloads what the server has", async () => {
		// A POST can be saved and still reject, when reading the successful answer fails, so a lost
		// answer is not proof the change was not made.
		$fetch.mockRejectedValue(new TypeError("Failed to fetch"));
		const reload = vi.fn(async () => {});
		await expect(change("/deployment/sign-up", { signUp: "open" }, reload)).resolves.toBe(
			UNCONFIRMED,
		);
		expect(reload).toHaveBeenCalledTimes(1);
		await expect(send("/deployment/allow/remove", { entry: "a.example" })).resolves.toBe(
			UNCONFIRMED,
		);
		expect(UNCONFIRMED).toMatch(/may or may not be saved/);
	});

	it("reloads after a refusal and after a saved change too", async () => {
		const reload = vi.fn(async () => {});
		$fetch.mockResolvedValueOnce({ data: null, error: { message: "Not allowed" } });
		await expect(change("/deployment/allow/add", { entry: "a.example" }, reload)).resolves.toBe(
			"Not allowed",
		);
		$fetch.mockResolvedValueOnce({ data: {}, error: null });
		await expect(change("/deployment/trust-provider", { trust: true }, reload)).resolves.toBeNull();
		expect(reload).toHaveBeenCalledTimes(2);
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
