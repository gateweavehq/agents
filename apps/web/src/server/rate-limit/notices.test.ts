import { afterEach, expect, it, vi } from "vitest";
import type { Email } from "../email/mailer";
import { passwordChangedEmail, passwordResetEmail } from "../email/templates";
import { EMAILS_PER_RECIPIENT, limitRecipients } from ".";

// With no Durable Object to reach, the limits count in this process. The registry package's
// migrations only load in the Worker's build.
vi.mock("@gateweave/agents-registry", () => ({
	objectsIn: () => {
		throw new Error("no Durable Object here");
	},
}));
vi.mock("cloudflare:workers", () => ({ env: {}, DurableObject: class {} }));

afterEach(() => vi.restoreAllMocks());

it("counts notices apart from other emails, and fails one over its allowance", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const sent: Email[] = [];
	const mailer = limitRecipients({
		send: async (email) => {
			sent.push(email);
		},
	});
	const to = "ada@example.com";
	const reset = { to, ...passwordResetEmail({ url: "https://agents.test/reset" }) };
	const notice = { to, ...passwordChangedEmail({ email: to }) };
	const most = EMAILS_PER_RECIPIENT[0]?.max ?? 0;

	// Over the allowance, an email that was asked for is still dropped without saying so.
	for (let n = 0; n <= most; n++) await mailer?.send(reset);
	expect(sent).toHaveLength(most);

	for (let n = 0; n < most; n++) await mailer?.send(notice);
	expect(sent).toHaveLength(2 * most);
	await expect(mailer?.send(notice)).rejects.toThrow("allowance for notices");
	expect(sent).toHaveLength(2 * most);
});
