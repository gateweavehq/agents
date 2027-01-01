import { describe, expect, it, vi } from "vitest";
import { watchMail } from "./watch";

const email = { to: "maya@example.com", subject: "Hi", text: "Hello", html: "<p>Hello</p>" };
const refusal = (code: string) => Object.assign(new Error("refused"), { code });

describe("watchMail", () => {
	it("notes a refused send and one that went out", async () => {
		const note = vi.fn(async () => {});
		const send = vi.fn(async () => {});
		send.mockRejectedValueOnce(refusal("E_DAILY_LIMIT_EXCEEDED"));
		const mailer = watchMail({ send }, note);
		await expect(mailer?.send(email)).rejects.toThrow("refused");
		await mailer?.send(email);
		expect(note.mock.calls).toEqual([[false], [true]]);
	});

	it("does not count the refusal of one address", async () => {
		const note = vi.fn(async () => {});
		const send = async () => {
			throw refusal("E_DELIVERY_FAILED");
		};
		await expect(watchMail({ send }, note)?.send(email)).rejects.toThrow("refused");
		expect(note).not.toHaveBeenCalled();
	});

	it("counts a suppressed address, which may be the sender's own", async () => {
		const note = vi.fn(async () => {});
		const send = async () => {
			throw refusal("E_RECIPIENT_SUPPRESSED");
		};
		await expect(watchMail({ send }, note)?.send(email)).rejects.toThrow("refused");
		expect(note.mock.calls).toEqual([[false]]);
	});

	it("sends also when the note cannot be written", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const note = async () => {
			throw new Error("D1_ERROR");
		};
		await expect(watchMail({ send: async () => {} }, note)?.send(email)).resolves.toBeUndefined();
		logged.mockRestore();
	});
});
