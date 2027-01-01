import { afterEach, describe, expect, it, vi } from "vitest";
import { CODE_TOKEN_LIFETIME_MS, readCodeToken, signCodeToken } from "./code-token";

const SECRET = "test-secret";
const bound = {
	aud: "read_pull_request_diff" as const,
	uid: "user-1",
	cid: "client-1",
	cons: "consent-1",
	inst: "100",
	repo: "repo-1",
	ext: "7",
	grant: "grant-1",
	pr: 5,
	head: "a".repeat(40),
	base: "b".repeat(40),
	opts: "",
};

afterEach(() => vi.restoreAllMocks());

describe("code tokens", () => {
	it("read back what they were signed for, with where to go on", async () => {
		const token = await signCodeToken(SECRET, { ...bound, at: 7 });
		expect(await readCodeToken(SECRET, token, bound)).toEqual({ ...bound, at: 7 });
	});

	it("are refused for any other caller, client, approval, grant, repository, tool, PR, head, base or option", async () => {
		const token = await signCodeToken(SECRET, { ...bound, at: 0 });
		for (const change of [
			{ uid: "user-2" },
			{ cid: "client-2" },
			// The same person and client after approving again: a new consent, not this token's.
			{ cons: "consent-2" },
			{ inst: "101" },
			{ repo: "repo-2" },
			// A link to another GitHub repository under the same registry id.
			{ ext: "8" },
			{ grant: "grant-2" },
			{ aud: "read_file" as const },
			{ pr: 6 },
			{ head: "c".repeat(40) },
			{ base: "d".repeat(40) },
			{ opts: "src/" },
		]) {
			expect(await readCodeToken(SECRET, token, { ...bound, ...change })).toBeNull();
		}
	});

	it("are refused once expired, under another secret, or altered", async () => {
		const now = Date.now();
		const token = await signCodeToken(SECRET, { ...bound, at: 0 }, now);
		expect(await readCodeToken(SECRET, token, bound, now + CODE_TOKEN_LIFETIME_MS + 1)).toBeNull();
		expect(await readCodeToken("other", token, bound)).toBeNull();
		const [payload = "", signature = ""] = token.split(".");
		const forged = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
		forged.at = 999;
		const altered = `${btoa(JSON.stringify(forged)).replace(/=+$/, "")}.${signature}`;
		expect(await readCodeToken(SECRET, altered, bound)).toBeNull();
		expect(await readCodeToken(SECRET, "not-a-token", bound)).toBeNull();
	});

	it("are signed for the next request when the one that first made the key never finished", async () => {
		const secret = "a secret whose first request is cancelled";
		const importKey = vi.spyOn(crypto.subtle, "importKey");
		// A cancelled request's promise never settles.
		importKey.mockReturnValueOnce(new Promise<never>(() => {}));
		void signCodeToken(secret, { ...bound, at: 0 });

		const token = await signCodeToken(secret, { ...bound, at: 7 });
		expect(await readCodeToken(secret, token, bound)).toEqual({ ...bound, at: 7 });
		// The finished key is kept.
		expect(importKey).toHaveBeenCalledTimes(2);
	});
});
