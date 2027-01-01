import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../db";
import { migratedD1 } from "../db/faulty-d1";
import { createAuth } from "./config";
import { mayMakeAccount } from "./deployment";
import { ownConnections } from "./own-connections";

// An invitation counts only while whoever sent it may still invite, and what a person connected
// with their own account is named to them when they go.

let d1: D1Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
	({ d1, dispose } = await migratedD1("invitations-test"));
	await d1.prepare("UPDATE deployment SET sign_up = 'open' WHERE id = 1").run();
});

afterAll(async () => {
	await dispose?.();
});

const baseURL = "https://agents.test";
const password = "a-long-test-password";

function setUp() {
	const db = createDb(d1);
	const auth = createAuth({
		db,
		secret: "a-test-secret-that-is-long-enough-for-better-auth",
		baseURL,
	});
	const person = async (name: string) => {
		const email = `${name}@people.test`;
		const made = await auth.api.signUpEmail({
			body: { name, email, password },
			returnHeaders: true,
		});
		const cookie = made.headers
			.getSetCookie()
			.map((line) => line.split(";")[0])
			.join("; ");
		return { id: made.response.user.id, email, headers: new Headers({ origin: baseURL, cookie }) };
	};
	type Person = Awaited<ReturnType<typeof person>>;
	const invite = (
		from: Person,
		organizationId: string,
		email: string,
		role: "member" | "admin" | "owner" = "member",
	) =>
		auth.api.createInvitation({
			body: { email, role, organizationId, resend: true },
			headers: from.headers,
		});
	const accept = (who: Person, invitationId: string) =>
		auth.api.acceptInvitation({ body: { invitationId }, headers: who.headers });
	const join = async (from: Person, organizationId: string, who: Person, role: "admin") => {
		await accept(who, (await invite(from, organizationId, who.email, role)).id);
		const row = await d1
			.prepare("SELECT id FROM member WHERE organization_id = ? AND user_id = ?")
			.bind(organizationId, who.id)
			.first<{ id: string }>();
		return row?.id ?? "";
	};
	const status = async (id: string) =>
		(await d1.prepare("SELECT status FROM invitation WHERE id = ?").bind(id).first())?.status;
	/** A workspace with an owner and an admin, each with an invitation waiting. */
	const workspace = async (slug: string) => {
		const owner = await person(`owner-${slug}`);
		const admin = await person(`admin-${slug}`);
		const { id } = await auth.api.createOrganization({
			body: { name: slug, slug },
			headers: owner.headers,
		});
		const memberId = await join(owner, id, admin, "admin");
		const byAdmin = await invite(admin, id, `new-${slug}@people.test`, "admin");
		const byOwner = await invite(owner, id, `other-${slug}@people.test`);
		return { id, owner, admin, memberId, byAdmin: byAdmin.id, byOwner: byOwner.id };
	};
	return { db, auth, person, invite, accept, status, workspace };
}

describe("invitations of someone who can no longer invite", () => {
	it("end when they are removed, and the others stay", async () => {
		const { auth, status, workspace } = setUp();
		const w = await workspace("removed");
		await auth.api.removeMember({
			body: { memberIdOrEmail: w.memberId, organizationId: w.id },
			headers: w.owner.headers,
		});
		expect(await status(w.byAdmin)).toBe("canceled");
		expect(await status(w.byOwner)).toBe("pending");
	});

	it("end when they leave", async () => {
		const { auth, status, workspace } = setUp();
		const w = await workspace("left");
		await auth.api.leaveOrganization({ body: { organizationId: w.id }, headers: w.admin.headers });
		expect(await status(w.byAdmin)).toBe("canceled");
		expect(await status(w.byOwner)).toBe("pending");
	});

	it("end when they become a member, and not when they become an owner", async () => {
		const { auth, status, workspace } = setUp();
		const w = await workspace("roles");
		const change = (role: "member" | "owner") =>
			auth.api.updateMemberRole({
				body: { memberId: w.memberId, role, organizationId: w.id },
				headers: w.owner.headers,
			});
		await change("owner");
		expect(await status(w.byAdmin)).toBe("pending");
		await change("member");
		expect(await status(w.byAdmin)).toBe("canceled");
		expect(await status(w.byOwner)).toBe("pending");
	});

	it("are refused in plain words where one is still pending, and can be sent anew", async () => {
		const { db, person, invite, accept, status, workspace } = setUp();
		const w = await workspace("older");
		// As an invitation from before this rule: its sender is gone and it still says pending.
		await d1.prepare("DELETE FROM member WHERE id = ?").bind(w.memberId).run();
		const email = "new-older@people.test";

		await d1.prepare("UPDATE deployment SET sign_up = 'closed' WHERE id = 1").run();
		expect(await mayMakeAccount(db, email)).toBe(false);
		expect(await mayMakeAccount(db, "other-older@people.test")).toBe(true);
		await d1.prepare("UPDATE deployment SET sign_up = 'open' WHERE id = 1").run();

		const invited = await person("new-older");
		await expect(accept(invited, w.byAdmin)).rejects.toThrow(/can no longer invite/);

		const again = await invite(w.owner, w.id, email);
		expect(again.id).not.toBe(w.byAdmin);
		expect(await status(w.byAdmin)).toBe("canceled");
		await accept(invited, again.id);
		expect(await status(again.id)).toBe("accepted");
	});
});

describe("an invitation to be an owner", () => {
	/** A second owner who invites someone as owner and someone as admin, then becomes an admin. */
	const demoted = async (slug: string) => {
		const context = setUp();
		const { auth, invite, workspace } = context;
		const w = await workspace(slug);
		const change = (role: "owner" | "admin") =>
			auth.api.updateMemberRole({
				body: { memberId: w.memberId, role, organizationId: w.id },
				headers: w.owner.headers,
			});
		await change("owner");
		const asOwner = await invite(w.admin, w.id, `heir-${slug}@people.test`, "owner");
		const asAdmin = await invite(w.admin, w.id, `hand-${slug}@people.test`, "admin");
		return { ...context, w, change, asOwner: asOwner.id, asAdmin: asAdmin.id };
	};

	it("ends when its sender becomes an admin, and their other invitations stay", async () => {
		const { change, status, asOwner, asAdmin, person, accept } = await demoted("demoted");
		await change("admin");
		expect(await status(asOwner)).toBe("canceled");
		expect(await status(asAdmin)).toBe("pending");
		await accept(await person("hand-demoted"), asAdmin);
		expect(await status(asAdmin)).toBe("accepted");
	});

	it("is refused when it was left pending, and opens no sign-up", async () => {
		const { db, w, status, asOwner, person, accept } = await demoted("left-over");
		// As an invitation from before this rule: its sender is an admin and it still says pending.
		await d1.prepare("UPDATE member SET role = 'admin' WHERE id = ?").bind(w.memberId).run();
		await d1.prepare("UPDATE deployment SET sign_up = 'closed' WHERE id = 1").run();
		expect(await mayMakeAccount(db, "heir-left-over@people.test")).toBe(false);
		expect(await mayMakeAccount(db, "hand-left-over@people.test")).toBe(true);
		await d1.prepare("UPDATE deployment SET sign_up = 'open' WHERE id = 1").run();
		await expect(accept(await person("heir-left-over"), asOwner)).rejects.toThrow(
			/can no longer invite an owner/,
		);
		expect(await status(asOwner)).toBe("pending");
	});

	it("stands while its sender is an owner", async () => {
		const { status, asOwner, person, accept } = await demoted("standing");
		await accept(await person("heir-standing"), asOwner);
		expect(await status(asOwner)).toBe("accepted");
	});
});

describe("what a person connected with their own account", () => {
	it("names theirs and nobody else's", async () => {
		const { db, workspace } = setUp();
		const w = await workspace("connections");
		const link = (id: string, by: string, type: string) =>
			d1
				.prepare(
					"INSERT INTO github_installation (id, workspace_id, account_login, account_type, linked_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0)",
				)
				.bind(id, w.id, `login-${id}`, type, by)
				.run();
		await link("1", w.admin.id, "User");
		await link("2", w.admin.id, "Organization");
		await link("3", w.owner.id, "User");
		const gitlab = (account: string, createdBy: string) => ({
			account,
			createdBy,
			baseUrl: "https://gitlab.test",
		});
		const found = await ownConnections(
			db,
			{
				gitlabConnections: async () => [
					gitlab("by-name", "admin-connections"),
					gitlab("by-address", w.admin.email),
					gitlab("theirs", "owner-connections"),
				],
				listMcpServers: async () => [
					{ asset: { name: "mine" }, oauth: { connectedBy: w.admin.id } },
					{ asset: { name: "theirs" }, oauth: { connectedBy: w.owner.id } },
					{ asset: { name: "no sign-in" }, oauth: null },
				],
			},
			w.id,
			w.admin.id,
		);
		expect(found).toEqual({
			gitlab: ["by-name on gitlab.test", "by-address on gitlab.test"],
			mcp: ["mine"],
			github: ["login-1"],
		});
		// Another member takes that address as their name: from then on it names nobody.
		await d1.prepare("UPDATE user SET name = ? WHERE id = ?").bind(w.admin.email, w.owner.id).run();
		const unsure = await ownConnections(
			db,
			{
				gitlabConnections: async () => [gitlab("by-address", w.admin.email)],
				listMcpServers: async () => [],
			},
			w.id,
			w.admin.id,
		);
		expect(unsure.gitlab).toEqual([]);
	});
});
