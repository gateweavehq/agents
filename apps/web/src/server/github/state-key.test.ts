import { expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: { BETTER_AUTH_SECRET: "test-secret" } }));

import { readState, signState } from "./state";

it("signs for the next request when the first one never finished", async () => {
	const state = {
		step: "install" as const,
		workspaceId: "ws-1",
		userId: "user-1",
		expiresAt: Date.now() + 60_000,
	};
	const importKey = vi.spyOn(crypto.subtle, "importKey");
	// A cancelled request's promise never settles.
	importKey.mockReturnValueOnce(new Promise<never>(() => {}));
	void signState(state);

	const token = await signState(state);
	expect(await readState(token, "install")).toEqual(state);
	// The finished key is kept.
	expect(importKey).toHaveBeenCalledTimes(2);
});
