import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";

// Two presses at once against the built Worker: the database keeps one of each, and the other
// request gets a clear answer and never a 500.

const origin = "https://agents.test";
const ROUNDS = 5;

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	// Two copies of the Worker, as isolates in production are: the two requests of a test then
	// read before either has written, which one copy alone does not always do.
	agents = await startAgents(origin, { isolates: 2 });
});

afterAll(async () => {
	await agents?.dispose();
});

let clients = 0;

function api(path: string, headers: Record<string, string>, body: object, isolate = 0) {
	clients += 1;
	return agents.fetchIn(isolate, `${origin}/api/auth${path}`, {
		method: "POST",
		headers: {
			...headers,
			"cf-connecting-ip": `198.51.${Math.floor(clients / 250)}.${(clients % 250) + 1}`,
		},
		body: JSON.stringify(body),
	});
}

let people = 0;

/** Someone with a proven address, which accepting an invitation and mailing one both need. */
async function newPerson() {
	const name = `twice-${++people}`;
	const person = await signUp(agents, origin, name);
	await agents.db
		.prepare("UPDATE user SET email_verified = 1 WHERE id = ?")
		.bind(person.userId)
		.run();
	return { ...person, email: `${name}@example.com` };
}

async function newOwner() {
	const owner = await newPerson();
	const organizationId = await createWorkspace(agents, origin, owner.headers, `w-${people}`);
	const invite = (email: string, isolate = 0) =>
		api(
			"/organization/invite-member",
			owner.headers,
			{ organizationId, email, role: "member" },
			isolate,
		);
	return { ...owner, organizationId, invite };
}

const accept = (headers: Record<string, string>, invitationId: string, isolate = 0) =>
	api("/organization/accept-invitation", headers, { invitationId }, isolate);

async function count(sql: string, ...values: unknown[]) {
	const row = await agents.db
		.prepare(`SELECT count(*) AS n FROM ${sql}`)
		.bind(...values)
		.first<{ n: number }>();
	return row?.n;
}

const mailsTo = async (email: string) =>
	(await agents.emails()).filter((sent) => sent.to === email).length;

/**
 * The other request of two at once, made certain: its row lands after this one has read and
 * before it writes. The two requests of a real pair only sometimes meet like that in a test.
 */
async function overtaken(table: string, insert: string, run: () => Promise<Response>) {
	await agents.db
		.prepare(
			`CREATE TRIGGER overtaken BEFORE INSERT ON ${table} WHEN new.id <> 'twin' BEGIN ${insert}; END`,
		)
		.run();
	try {
		return await run();
	} finally {
		await agents.db.prepare("DROP TRIGGER overtaken").run();
	}
}

describe("two at once", () => {
	it("makes one invitation and sends no second mail", async () => {
		const owner = await newOwner();
		const email = "guest@example.com";
		const lost = await overtaken(
			"invitation",
			"INSERT INTO invitation (id, organization_id, email, status, expires_at, inviter_id) VALUES ('twin', new.organization_id, new.email, 'pending', new.expires_at, new.inviter_id)",
			() => owner.invite(email),
		);
		expect(lost.status).toBe(409);
		expect(await lost.json()).toMatchObject({ code: "INVITATION_ALREADY_PENDING" });
		expect(await mailsTo(email)).toBe(0);

		for (let round = 0; round < ROUNDS; round++) {
			const address = `race-${round}@example.com`;
			const both = await Promise.all([owner.invite(address, 0), owner.invite(address, 1)]);
			const [made, refused] = both.sort((a, b) => a.status - b.status);
			expect(made?.status).toBe(200);
			// Refused by the database, or by the plugin if it read after the other had written.
			expect([400, 409]).toContain(refused?.status);
			expect(await refused?.json()).toMatchObject({ code: expect.stringContaining("INVIT") });
			expect(await count("invitation WHERE email = ?", address)).toBe(1);
			expect(await mailsTo(address)).toBe(1);
		}
	});

	it("invites again once the earlier invitation ran out", async () => {
		const owner = await newOwner();
		const email = "late@example.com";
		expect((await owner.invite(email)).status).toBe(200);
		await agents.db
			.prepare("UPDATE invitation SET expires_at = 1 WHERE email = ?")
			.bind(email)
			.run();
		expect((await owner.invite(email)).status).toBe(200);
		expect(await count("invitation WHERE email = ? AND status = 'pending'", email)).toBe(1);
		expect(await count("invitation WHERE email = ? AND status = 'canceled'", email)).toBe(1);
	});

	it("makes one member of an invitation accepted twice", async () => {
		const owner = await newOwner();
		for (let round = 0; round < ROUNDS; round++) {
			const guest = await newPerson();
			const invited = await owner.invite(guest.email);
			const { id } = (await invited.json()) as { id: string };
			const both = await Promise.all([accept(guest.headers, id, 0), accept(guest.headers, id, 1)]);
			const statuses = both.map((each) => each.status).sort();
			expect(statuses[0]).toBe(200);
			expect([400, 409]).toContain(statuses[1]);
			expect(await count("member WHERE user_id = ?", guest.userId)).toBe(1);
		}
	});

	it("says so when the person has become a member meanwhile", async () => {
		const owner = await newOwner();
		const guest = await newPerson();
		const invited = await owner.invite(guest.email);
		const { id } = (await invited.json()) as { id: string };
		const lost = await overtaken(
			"member",
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('twin', new.organization_id, new.user_id, 'member', 1)",
			() => accept(guest.headers, id),
		);
		expect(lost.status).toBe(409);
		expect(await lost.json()).toMatchObject({
			code: "USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION",
		});
		expect(await count("member WHERE user_id = ?", guest.userId)).toBeLessThanOrEqual(1);
	});
});

describe("a server that already holds twins", () => {
	it("keeps the longest invitation and the membership with the most rights", async () => {
		const sql = readFileSync(
			new URL("../migrations/0020_one_of_each.sql", import.meta.url),
			"utf8",
		);
		const run = (statement: string) => agents.db.prepare(statement).run();
		// Back to the schema before the migration, with the twins it could hold.
		await run("DROP INDEX invitation_pending_unique");
		await run("DROP INDEX member_organization_user_unique");
		await run("DROP TRIGGER invitation_expired_makes_way");
		const owner = await newOwner();
		const { organizationId } = owner;
		const guest = await newPerson();
		for (const [id, expires] of [
			["soon", 4102444800000],
			["late", 4102444900000],
		] as const) {
			await run(
				`INSERT INTO invitation (id, organization_id, email, status, expires_at, inviter_id) VALUES ('${id}', '${organizationId}', 'twin@example.com', 'pending', ${expires}, '${owner.userId}')`,
			);
		}
		const member = (id: string, userId: string, role: string) =>
			run(
				`INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES ('${id}', '${organizationId}', '${userId}', '${role}', 1)`,
			);
		await member("guest-member", guest.userId, "member");
		await member("guest-admin", guest.userId, "admin");
		await member("guest-again", guest.userId, "member");
		// The only owner, twice over as owner and once as less.
		await member("owner-again", owner.userId, "admin,owner");
		await member("owner-less", owner.userId, "member");

		for (const statement of sql.split("--> statement-breakpoint")) await run(statement);

		const rows = async (query: string) => (await agents.db.prepare(query).all()).results;
		expect(
			await rows("SELECT id, status FROM invitation WHERE email = 'twin@example.com' ORDER BY id"),
		).toEqual([
			{ id: "late", status: "pending" },
			{ id: "soon", status: "canceled" },
		]);
		expect(await rows(`SELECT id FROM member WHERE user_id = '${guest.userId}'`)).toEqual([
			{ id: "guest-admin" },
		]);
		const owners = await rows(`SELECT role FROM member WHERE user_id = '${owner.userId}'`);
		expect(owners).toHaveLength(1);
		expect(String(owners[0]?.role)).toContain("owner");
	});
});
