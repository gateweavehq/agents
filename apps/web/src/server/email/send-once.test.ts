import { describe, expect, it } from "vitest";
import { sendOnce } from "./send-once";

describe("sendOnce", () => {
	it("tries only the address that failed the next time", async () => {
		const sent = new Map<string, boolean>();
		const mailed: string[] = [];
		let refuse = true;
		const owners = [{ email: "ada@example.com" }, { email: "bo@example.com" }];
		const tell = () =>
			sendOnce(
				{ get: (key) => sent.get(key), put: (key, value) => sent.set(key, value) },
				"alert:2026-12:80",
				owners,
				async ({ email }) => {
					if (refuse && email.startsWith("bo")) throw new Error("suppressed");
					mailed.push(email);
				},
			);

		await expect(tell()).rejects.toThrow("Not every address");
		refuse = false;
		await tell();

		expect(mailed).toEqual(["ada@example.com", "bo@example.com"]);
	});
});
