import { afterEach, expect, it, vi } from "vitest";
import type { Email } from "../email/mailer";
import { passwordChangedEmail, passwordResetEmail } from "../email/templates";
import { countedAddress, EMAILS_PER_RECIPIENT, limitRecipients } from ".";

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

it("gives asking for a new password its own allowance: resets never use up confirmations, nor the other way round (SEC-141)", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const sent: Email[] = [];
	const mailer = limitRecipients({
		send: async (email) => {
			sent.push(email);
		},
	});
	const to = "grace@example.com";
	const reset = { to, ...passwordResetEmail({ url: "https://agents.test/reset" }), reset: true };
	const confirmation = { to, subject: "Confirm your address", text: "x", html: "x" };
	const most = EMAILS_PER_RECIPIENT[0]?.max ?? 0;
	for (let n = 0; n <= most; n++) await mailer?.send(reset);
	expect(sent).toHaveLength(most);
	await mailer?.send(confirmation);
	expect(sent.at(-1)).toBe(confirmation);
});

it("counts one inbox however its address is written (SEC-141)", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const sent: Email[] = [];
	const mailer = limitRecipients({
		send: async (email) => {
			sent.push(email);
		},
	});
	const most = EMAILS_PER_RECIPIENT[0]?.max ?? 0;
	const spellings = [
		"Lin.Ada@gmail.com",
		"linada+1@googlemail.com",
		"l.i.n.a.d.a+x@GMAIL.com",
		"linada@gmail.com",
		"LINADA+z@gmail.com",
		"lin.ada+y@gmail.com",
	];
	for (const to of spellings) await mailer?.send({ to, subject: "s", text: "t", html: "h" });
	expect(sent).toHaveLength(most);
	// Mail still goes to the address as it was written.
	expect(sent[0]?.to).toBe("Lin.Ada@gmail.com");
	expect(countedAddress("a.b+c@example.com")).toBe("a.b@example.com");
});

it("lets an account in its first day send a few invitation emails, and an older one its usual number (SEC-141)", async () => {
	const { allowInvitationEmail } = await import(".");
	const { FIRST_DAY_INVITATION_EMAILS } = await import("../auth/config");
	const justMade = new Date();
	let sentByNew = 0;
	for (let n = 0; n < FIRST_DAY_INVITATION_EMAILS + 5; n++) {
		if (await allowInvitationEmail("new-person", justMade)) sentByNew++;
	}
	expect(sentByNew).toBe(FIRST_DAY_INVITATION_EMAILS);
	const lastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
	let sentByOld = 0;
	for (let n = 0; n < FIRST_DAY_INVITATION_EMAILS + 5; n++) {
		if (await allowInvitationEmail("older-person", lastWeek)) sentByOld++;
	}
	expect(sentByOld).toBe(FIRST_DAY_INVITATION_EMAILS + 5);
});
