import { describe, expect, it, vi } from "vitest";
import { createMailer, parseSender } from "./mailer";

describe("parseSender", () => {
	it("reads a named or a bare address", () => {
		expect(parseSender("Gateweave Agents <agents@example.com>")).toEqual({
			name: "Gateweave Agents",
			email: "agents@example.com",
		});
		expect(parseSender('"Agents, by Gateweave" <agents@example.com>')).toEqual({
			name: "Agents, by Gateweave",
			email: "agents@example.com",
		});
		expect(parseSender(" agents@example.com ")).toBe("agents@example.com");
		expect(parseSender("<agents@example.com>")).toBe("agents@example.com");
	});

	it("rejects anything that is not an address", () => {
		expect(parseSender("Gateweave Agents")).toBeUndefined();
		expect(parseSender("Agents <not an address>")).toBeUndefined();
		expect(parseSender("")).toBeUndefined();
	});
});

describe("createMailer", () => {
	const email = { to: "maya@example.com", subject: "Hi", text: "Hello", html: "<p>Hello</p>" };

	it("sends from the configured sender", async () => {
		const send = vi.fn(async () => ({ messageId: "1" }));
		const mailer = createMailer({ send } as unknown as SendEmail, "Agents <agents@example.com>");
		await mailer?.send(email);
		expect(send).toHaveBeenCalledWith({
			from: { name: "Agents", email: "agents@example.com" },
			...email,
		});
	});

	it("adds the way to a person only where the deployment has a legal notice", async () => {
		const send = vi.fn(async (_message: object) => ({ messageId: "1" }));
		const binding = { send } as unknown as SendEmail;
		const reachedAt = (notice: string) => ({ ...email, text: `Hello. ${notice}` });
		const notice = "https://legal.test/notice";

		await createMailer(binding, "agents@example.com", notice)?.send({ ...email, reachedAt });
		await createMailer(binding, "agents@example.com")?.send({ ...email, reachedAt });

		expect(send.mock.calls.map(([message]) => message)).toEqual([
			{ from: "agents@example.com", ...email, text: `Hello. ${notice}` },
			{ from: "agents@example.com", ...email },
		]);
	});

	it("logs why a send failed, without the address, and still fails", async () => {
		const failure = Object.assign(new Error("maya@example.com is suppressed"), {
			code: "E_RECIPIENT_SUPPRESSED",
		});
		const send = vi.fn(async () => {
			throw failure;
		});
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const mailer = createMailer({ send } as unknown as SendEmail, "agents@example.com");

		await expect(mailer?.send(email)).rejects.toBe(failure);

		expect(logged).toHaveBeenCalledWith("email: a message was not sent", {
			code: "E_RECIPIENT_SUPPRESSED",
		});
		expect(JSON.stringify(logged.mock.calls)).not.toContain("maya@");
		logged.mockRestore();
	});

	it("logs a failure with no code as unknown", async () => {
		const send = vi.fn(async () => {
			throw new Error("Something else");
		});
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const mailer = createMailer({ send } as unknown as SendEmail, "agents@example.com");

		await expect(mailer?.send(email)).rejects.toThrow("Something else");

		expect(logged).toHaveBeenCalledWith("email: a message was not sent", { code: "unknown" });
		logged.mockRestore();
	});

	it("is off without a binding or a valid sender", () => {
		const binding = { send: vi.fn() } as unknown as SendEmail;
		vi.spyOn(console, "error").mockImplementation(() => {});
		expect(createMailer(undefined, "agents@example.com")).toBeUndefined();
		expect(createMailer(binding, undefined)).toBeUndefined();
		expect(createMailer(binding, "not an address")).toBeUndefined();
	});
});
