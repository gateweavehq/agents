// A GitHub that never answers: only the caller's time limit ends the request.
import { afterEach, describe, expect, it, vi } from "vitest";
import { exchangeCode } from "../src";
import { request } from "../src/app";

const limits: number[] = [];
const real = AbortSignal.timeout.bind(AbortSignal);

function silent() {
	limits.length = 0;
	vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
		limits.push(ms);
		return real(5);
	});
	vi.stubGlobal("fetch", (_input: string, init?: RequestInit) => {
		return new Promise((_, reject) => {
			init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
		});
	});
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("time limits", () => {
	it("gives up on an API call", async () => {
		silent();
		await expect(request("/user", "token")).rejects.toMatchObject({ status: 0 });
		expect(limits).toEqual([30_000]);
	}, 2_000);

	it("gives up on the code exchange, which a person waits for", async () => {
		silent();
		const client = { clientId: "id", clientSecret: "secret" };
		const input = { code: "c", redirectUri: "https://agents.test/back", verifier: "v" };
		await expect(exchangeCode(client, input)).rejects.toThrow(/time/i);
		expect(limits).toEqual([10_000]);
	}, 2_000);
});
