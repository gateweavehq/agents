import { describe, expect, it } from "vitest";
import {
	accountDeletedEmail,
	invitationEmail,
	modelKeyCapEmail,
	passwordChangedEmail,
	passwordResetEmail,
	passwordTriesSpentEmail,
	sandboxBudgetEmail,
	sandboxMinutesEmail,
	verificationEmail,
} from "./templates";

const DAY = 24 * 60 * 60 * 1000;

describe("invitationEmail", () => {
	const now = Date.UTC(2026, 9, 28);
	const base = {
		inviter: { name: "Maya Chen", email: "maya@example.com" },
		workspace: "Acme",
		url: "https://agents.example.com/invite/abc?x=1&y=2",
		expiresAt: now + 7 * DAY,
		now,
	};

	it("says who invited whom to what, and links to the invitation", () => {
		const email = invitationEmail(base);
		expect(email.subject).toBe("Maya Chen invited you to Acme on Gateweave Agents");
		expect(email.text).toContain("Maya Chen (maya@example.com)");
		expect(email.text).toContain(base.url);
		expect(email.text).toContain("expires in 7 days");
		expect(email.html).toContain('href="https://agents.example.com/invite/abc?x=1&amp;y=2"');
	});

	it("escapes names in HTML and keeps them to one short line", () => {
		const email = invitationEmail({
			...base,
			inviter: { name: "Mallory\r\nBcc: everyone", email: "m@example.com" },
			workspace: `<img src=x onerror=alert(1)> ${"very ".repeat(30)}long`,
		});
		expect(email.subject).not.toMatch(/[\r\n]/);
		expect(email.subject).toContain("Mallory Bcc: everyone invited you to");
		expect(email.subject).toContain("…");
		expect(email.html).not.toContain("<img");
		expect(email.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
	});

	it("counts down to a day, never zero", () => {
		const email = invitationEmail({ ...base, expiresAt: now + 3 * 60 * 60 * 1000 });
		expect(email.text).toContain("expires in 1 day.");
	});
});

describe("passwordResetEmail", () => {
	it("links to the reset and says what happens", () => {
		const url = "https://agents.example.com/api/auth/reset-password/token?callbackURL=%2Freset";
		const email = passwordResetEmail({ url });
		expect(email.subject).toBe("Reset your Gateweave Agents password");
		expect(email.text).toContain(url);
		expect(email.text).toContain("signs you out on every device");
		expect(email.html).toContain(`href="${url}"`);
	});
});

describe("passwordTriesSpentEmail", () => {
	it("names the account, says it is refused for now and what to do, and links nowhere", () => {
		const email = passwordTriesSpentEmail({ email: "ada@example.com" });
		expect(email.subject).toBe("Too many tries at your Gateweave Agents password");
		expect(email.text).toContain("ada@example.com");
		expect(email.text).toContain("even if it is the right one");
		expect(email.text).toContain("Sign out everywhere");
		// Someone who reads this may be under attack, and a link would teach them to follow one.
		expect(email.text).not.toContain("http");
		expect(email.html).not.toContain("href");
	});
});

describe("verificationEmail", () => {
	it("links to the verification and says how long it works", () => {
		const url = "https://agents.example.com/verify-email?callbackURL=%2Finvite#t";
		const email = verificationEmail({ url });
		expect(email.subject).toBe("Verify your email for Gateweave Agents");
		expect(email.text).toContain(url);
		expect(email.text).toContain("24 hours");
		expect(email.html).toContain(`href="${url.replaceAll("&", "&amp;")}"`);
	});
});

describe("sandboxBudgetEmail", () => {
	const passed = { spent: 82.4, budget: 100, month: "2026-10", server: "agents.example.com" };

	it("warns before the budget is spent, and says sandboxes stopped once it is", () => {
		const warning = sandboxBudgetEmail({ ...passed, share: 80 });
		expect(warning.subject).toBe(
			"Sandboxes on agents.example.com have used 80% of the budget for 2026-10",
		);
		expect(warning.text).toContain("$82.40 of its $100 budget for 2026-10");
		expect(warning.text).toContain("They stop when all of it is spent");

		const stopped = sandboxBudgetEmail({ ...passed, share: 100, spent: 100.02 });
		expect(stopped.subject).toBe(
			"Sandboxes stopped on agents.example.com: the budget for 2026-10 is spent",
		);
		expect(stopped.text).toContain("cannot answer until the month ends (UTC)");
		expect(stopped.text).toContain("SANDBOX_MONTHLY_BUDGET");
	});
});

describe("modelKeyCapEmail", () => {
	const passed = {
		kind: "month" as const,
		period: "2026-11",
		spent: 82.4,
		cap: 100,
		resetsOn: "2026-12-01",
		now: Date.parse("2026-11-15"),
		workspace: "Acme",
		server: "agents.example.com",
	};

	it("warns at 80% and says turns stop at 100%", () => {
		const warning = modelKeyCapEmail({ ...passed, share: 80 });
		expect(warning.subject).toBe(
			"Acme on agents.example.com used 80% of its model-key monthly cap",
		);
		expect(warning.text).toContain("$82.40 of its $100 monthly cap");
		expect(warning.text).toContain("resets on 2026-12-01 (UTC)");

		const reached = modelKeyCapEmail({ ...passed, share: 100, spent: 100 });
		expect(reached.text).toContain("New turns that use the workspace's own model keys are refused");
		expect(reached.text).toContain("owner or admin can change or clear the cap");
	});
});

describe("a cap told of after its period", () => {
	it("says it reset, not that turns are refused", () => {
		const late = { share: 100 as const, workspace: "Acme", server: "agents.example.com" };
		const after = Date.parse("2026-12-01T00:05:00Z");
		const model = modelKeyCapEmail({
			...late,
			kind: "day",
			period: "2026-11-30",
			spent: 5,
			cap: 5,
			resetsOn: "2026-12-01",
			now: after,
		});
		const minutes = sandboxMinutesEmail({
			...late,
			minutes: 300,
			cap: 300,
			month: "2026-11",
			resetsOn: "2026-12-01",
			now: after,
		});
		for (const { text } of [model, minutes]) {
			expect(text).toContain("reset on 2026-12-01 (UTC)");
			expect(text).not.toContain("refused");
		}
	});
});

describe("sandboxMinutesEmail", () => {
	const passed = {
		cap: 300,
		month: "2026-12",
		resetsOn: "2027-01-01",
		now: Date.parse("2026-12-15"),
		server: "agents.example.com",
		workspace: "Acme",
	};

	it("warns workspace owners at 80% and gives the reset date", () => {
		const warning = sandboxMinutesEmail({ ...passed, share: 80, minutes: 240 });
		expect(warning.subject).toBe(
			"Acme on agents.example.com used 80% of its sandbox minutes for 2026-12",
		);
		expect(warning.text).toContain("240 of 300 sandbox minutes");
		expect(warning.text).toContain("resets on 2027-01-01 (UTC)");
		expect(warning.text).toContain("because you own the workspace");
	});

	it("explains which turns are refused at 100% and when they can start again", () => {
		const capped = sandboxMinutesEmail({ ...passed, share: 100, minutes: 302 });
		expect(capped.subject).toBe(
			"Acme on agents.example.com used 100% of its sandbox minutes for 2026-12",
		);
		expect(capped.text).toContain("are refused until 2027-01-01 (UTC)");
		expect(capped.text).toContain("Any running turn can finish.");
		expect(capped.text).toContain("SANDBOX_MONTHLY_MINUTES");
		expect(capped.html).toContain("2027-01-01");
	});
});

describe("mails whose reader may need a person", () => {
	const notice = "https://legal.test/notice?from=agents&lang=en";
	const now = Date.UTC(2026, 9, 28);

	it.each([
		["a changed password", passwordChangedEmail({ email: "ada@example.com" })],
		["spent tries", passwordTriesSpentEmail({ email: "ada@example.com" })],
		["a deleted account", accountDeletedEmail({ email: "ada@example.com" })],
		[
			"an invitation",
			invitationEmail({
				inviter: { name: "Maya", email: "maya@example.com" },
				workspace: "Acme",
				url: "https://agents.example.com/invite/abc",
				expiresAt: now + DAY,
				now,
			}),
		],
	])("names the legal notice in the mail about %s", (_, email) => {
		const reached = email.reachedAt?.(notice);
		expect(reached?.text).toContain(`see its legal notice: ${notice}`);
		expect(reached?.html).toContain(
			'<a href="https://legal.test/notice?from=agents&amp;lang=en" style="color:#525252">legal notice</a>',
		);
		expect(reached?.subject).toBe(email.subject);
		expect(email.text).not.toContain("legal notice");
	});
});
