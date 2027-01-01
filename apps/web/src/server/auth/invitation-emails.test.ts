import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb } from "../db";
import { migratedD1 } from "../db/faulty-d1";
import { createAuth } from "./config";

// Invitation emails are counted as they are sent, for the person who sends them: resending one, or
// inviting from a new workspace after deleting the last, counts like any other.

let d1: D1Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
	({ d1, dispose } = await migratedD1("invitation-emails-test"));
	await d1.prepare("UPDATE deployment SET sign_up = 'open' WHERE id = 1").run();
});

afterAll(async () => {
	await dispose?.();
});

const baseURL = "https://agents.test";

describe("invitation emails", () => {
	it("each one sent is counted, and none goes out past the allowance", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const sent: string[] = [];
		const counted: string[] = [];
		const db = createDb(d1);
		const auth = createAuth({
			db,
			secret: "a-test-secret-that-is-long-enough-for-better-auth",
			baseURL,
			mailer: {
				async send(email) {
					if (email.subject.includes("invited you")) sent.push(email.to);
				},
			},
			allowInvitationEmail: async (userId) => counted.push(userId) <= 3,
		});
		const signedUp = await auth.api.signUpEmail({
			body: { name: "Rio", email: "rio@invites.test", password: "a-long-test-password" },
			returnHeaders: true,
		});
		await d1.prepare("UPDATE user SET email_verified = 1 WHERE email = 'rio@invites.test'").run();
		const headers = new Headers({
			origin: baseURL,
			cookie: signedUp.headers
				.getSetCookie()
				.map((line) => line.split(";")[0])
				.join("; "),
		});
		const workspace = async (slug: string) =>
			(await auth.api.createOrganization({ body: { name: slug, slug }, headers })).id;
		const invite = (organizationId: string, resend = false) =>
			auth.api.createInvitation({
				body: { email: "guest@invites.test", role: "member", organizationId, resend },
				headers,
			});

		const first = await workspace("first");
		await invite(first);
		await invite(first, true);
		await auth.api.deleteOrganization({ body: { organizationId: first }, headers });
		const second = await workspace("second");
		await invite(second);
		await invite(second, true);

		expect(counted).toEqual(Array(4).fill(signedUp.response.user.id));
		expect(sent).toHaveLength(3);
	});
});
