/**
 * The "Readable over MCP" switch and the "Code readers" list on a repository's page (AGT-324).
 * Sharing authority, the person who connected the GitHub installation while an owner or admin,
 * opens a repository and names readers; any owner or admin closes it or removes a reader; a member
 * does neither and sees nothing. Readers whose membership is gone are forgotten, and the log keeps
 * who did what.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { authApi } from "./mcp-client";
import { callServerFn, decodeServerFn } from "./server-fn";

const origin = "https://agents-readers.test";

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin);
});

afterAll(async () => {
	await agents?.dispose();
});

type Person = Awaited<ReturnType<typeof signUp>>;

interface ReadersRegistry {
	syncRepositories(inputs: unknown[]): Promise<string[]>;
	codeReading(repositoryId: string): Promise<{ openedBy: string | null } | null>;
	codeReaders(repositoryId: string): Promise<{ subject: string }[]>;
	grantCodeReader(repositoryId: string, subject: string, by: string): Promise<unknown>;
}

function call(who: Person, name: string, data: Record<string, unknown>, method?: "GET") {
	return callServerFn(agents, origin, name, {
		data,
		cookie: who.headers.cookie,
		client: who.headers["cf-connecting-ip"],
		method,
	});
}

async function readingFor(who: Person, slug: string, repositoryId: string) {
	const { text } = await call(who, "getCodeReading", { slug, repositoryId }, "GET");
	return (decodeServerFn(JSON.parse(text)) as { result: unknown }).result as {
		open: boolean;
		openedBy: string | null;
		mayShare: boolean;
		offered: boolean;
		readers: { subject: string; kind: string; name: string }[];
		candidates: { subject: string; kind: string; name: string }[];
	} | null;
}

/** Adds a membership row for this user; returns its id. */
async function addMember(workspaceId: string, userId: string, role: "admin" | "member") {
	const id = crypto.randomUUID();
	await agents.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
		)
		.bind(id, workspaceId, userId, role, Date.now())
		.run();
	return id;
}

async function join(workspaceId: string, name: string, role: "admin" | "member") {
	const person = await signUp(agents, origin, name);
	return { ...person, memberId: await addMember(workspaceId, person.userId, role) };
}

async function auditOf(workspaceId: string) {
	const { results } = await agents.db
		.prepare(
			"SELECT actor_id, action, target_label, detail FROM audit_event WHERE organization_id = ? AND action LIKE 'repository.code%' ORDER BY id",
		)
		.bind(workspaceId)
		.all();
	return (results as Record<string, string | null>[]).map((row) => ({
		by: row.actor_id,
		action: row.action,
		label: row.target_label,
		detail: JSON.parse(row.detail ?? "{}") as Record<string, unknown>,
	}));
}

/**
 * A workspace whose owner connected installation 300, which reaches `acme/core`, and an admin who
 * did not connect it.
 */
async function workspace(slug: string) {
	const owner = await signUp(agents, origin, `ada-${slug}`);
	const workspaceId = await createWorkspace(agents, origin, owner.headers, slug);
	const installationId = String(300_000 + Math.floor(Math.random() * 1e6));
	await agents.db
		.prepare(
			"INSERT INTO github_installation (id, workspace_id, account_login, account_type, linked_by, connection_nonce, created_at, updated_at) VALUES (?, ?, 'acme', 'Organization', ?, ?, ?, ?)",
		)
		.bind(installationId, workspaceId, owner.userId, crypto.randomUUID(), Date.now(), Date.now())
		.run();
	const registry = (await agents.registry(workspaceId)) as unknown as ReadersRegistry;
	const [repositoryId = ""] = await registry.syncRepositories([
		{
			provider: "github",
			externalId: "77",
			installationId,
			owner: "acme",
			name: "core",
			defaultBranch: "main",
			private: true,
		},
	]);
	const admin = await join(workspaceId, `linus-${slug}`, "admin");
	return { owner, admin, workspaceId, installationId, registry, repositoryId };
}

it("only the person who connected the installation opens a repository and names readers", async () => {
	const slug = "readers-authority";
	const { owner, admin, workspaceId, registry, repositoryId } = await workspace(slug);
	const member = await join(workspaceId, `grace-${slug}`, "member");
	const outsider = await signUp(agents, origin, `eve-${slug}`);
	const target = { slug, repositoryId };

	// A member and a stranger see nothing and change nothing.
	for (const who of [member, outsider]) {
		expect(await readingFor(who, slug, repositoryId)).toBeNull();
		const refused = await call(who, "openRepositoryCode", target);
		expect(refused.failed, refused.text).toBe(true);
		expect(refused.text).toContain("Only admins can do this");
	}

	// An admin who did not connect the installation sees the switch, closed, but cannot open it.
	const seen = await readingFor(admin, slug, repositoryId);
	expect(seen).toMatchObject({ open: false, mayShare: false, offered: false, readers: [] });
	const byAdmin = await call(admin, "openRepositoryCode", target);
	expect(byAdmin.failed, byAdmin.text).toBe(true);
	expect(byAdmin.text).toContain("connected this repository's GitHub installation");
	expect((await registry.codeReading(repositoryId))?.openedBy).toBeNull();

	// The owner who connected it opens it.
	expect((await readingFor(owner, slug, repositoryId))?.mayShare).toBe(true);
	const opened = await call(owner, "openRepositoryCode", target);
	expect(opened.failed, opened.text).toBe(false);
	expect((await registry.codeReading(repositoryId))?.openedBy).toBe(owner.userId);

	// Open, the admin still names nobody; the owner names the member.
	const memberSubject = `member:${member.memberId}`;
	const namedByAdmin = await call(admin, "addCodeReader", { ...target, subject: memberSubject });
	expect(namedByAdmin.failed, namedByAdmin.text).toBe(true);
	const named = await call(owner, "addCodeReader", { ...target, subject: memberSubject });
	expect(named.failed, named.text).toBe(false);
	expect((await registry.codeReaders(repositoryId)).map(({ subject }) => subject)).toEqual([
		memberSubject,
	]);
	const listed = await readingFor(owner, slug, repositoryId);
	expect(listed?.readers).toEqual([
		expect.objectContaining({ subject: memberSubject, kind: "member", name: `grace-${slug}` }),
	]);
	expect(listed?.candidates.map(({ subject }) => subject)).not.toContain(memberSubject);

	// Someone who is not a member of this workspace is never named.
	const strangerRow = await join(
		await createWorkspace(agents, origin, outsider.headers, `${slug}-other`),
		`mallory-${slug}`,
		"member",
	);
	const stranger = await call(owner, "addCodeReader", {
		...target,
		subject: `member:${strangerRow.memberId}`,
	});
	expect(stranger.failed, stranger.text).toBe(true);
	expect(stranger.text).toContain("No such member or agent");

	// Demoted to member, the owner who connected it loses sharing authority with the role.
	await agents.db
		.prepare("UPDATE member SET role = 'owner' WHERE organization_id = ? AND user_id = ?")
		.bind(workspaceId, admin.userId)
		.run();
	await agents.db
		.prepare("UPDATE member SET role = 'member' WHERE organization_id = ? AND user_id = ?")
		.bind(workspaceId, owner.userId)
		.run();
	const demoted = await call(owner, "addCodeReader", {
		...target,
		subject: `member:${admin.memberId}`,
	});
	expect(demoted.failed, demoted.text).toBe(true);
	expect((await registry.codeReaders(repositoryId)).length).toBe(1);

	// Any owner or admin may narrow access: remove a reader, close the repository.
	const removed = await call(admin, "removeCodeReader", { ...target, subject: memberSubject });
	expect(removed.failed, removed.text).toBe(false);
	expect(await registry.codeReaders(repositoryId)).toEqual([]);
	const closed = await call(admin, "closeRepositoryCode", target);
	expect(closed.failed, closed.text).toBe(false);
	expect((await registry.codeReading(repositoryId))?.openedBy).toBeNull();

	// The log keeps who opened, named, removed and closed, and names the reader by their user.
	expect(await auditOf(workspaceId)).toEqual([
		{ by: owner.userId, action: "repository.codeOpened", label: "acme/core", detail: {} },
		{
			by: owner.userId,
			action: "repository.codeReaderAdded",
			label: "acme/core",
			detail: { reader: "member", member: member.userId },
		},
		{
			by: admin.userId,
			action: "repository.codeReaderRemoved",
			label: "acme/core",
			detail: { reader: "member", member: member.userId },
		},
		{
			by: admin.userId,
			action: "repository.codeClosed",
			label: "acme/core",
			detail: { readers: 0 },
		},
	]);
});

it("forgets a reader who is removed or leaves, keeps the others, and a rejoin starts empty", async () => {
	const slug = "readers-leave";
	const { owner, workspaceId, registry, repositoryId } = await workspace(slug);
	const target = { slug, repositoryId };
	const grace = await join(workspaceId, `grace-${slug}`, "member");
	const hedy = await join(workspaceId, `hedy-${slug}`, "member");
	expect((await call(owner, "openRepositoryCode", target)).failed).toBe(false);
	for (const who of [grace, hedy]) {
		const named = await call(owner, "addCodeReader", {
			...target,
			subject: `member:${who.memberId}`,
		});
		expect(named.failed, named.text).toBe(false);
	}
	const readers = async () =>
		(await registry.codeReaders(repositoryId)).map(({ subject }) => subject).sort();

	// Removed by an admin: that member's grant goes, Hedy's stays.
	await authApi(agents, origin, "/organization/remove-member", owner.headers.cookie, {
		memberIdOrEmail: grace.memberId,
		organizationId: workspaceId,
	});
	expect(await readers()).toEqual([`member:${hedy.memberId}`]);

	// Leaving runs no organization hook; the leave path forgets the grant all the same.
	const left = await authApi(agents, origin, "/organization/leave", hedy.headers.cookie, {
		organizationId: workspaceId,
	});
	expect(left.status).toBe(200);
	expect(await readers()).toEqual([]);

	// Back as a new membership row, Grace reads nothing until she is named again.
	await addMember(workspaceId, grace.userId, "member");
	expect(await readers()).toEqual([]);
	expect((await readingFor(owner, slug, repositoryId))?.readers).toEqual([]);
});

it("forgets on the page a reader whose membership went without a hook", async () => {
	const slug = "readers-stale";
	const { owner, workspaceId, registry, repositoryId } = await workspace(slug);
	const target = { slug, repositoryId };
	const grace = await join(workspaceId, `grace-${slug}`, "member");
	const hedy = await join(workspaceId, `hedy-${slug}`, "member");
	expect((await call(owner, "openRepositoryCode", target)).failed).toBe(false);
	for (const who of [grace, hedy]) {
		await call(owner, "addCodeReader", { ...target, subject: `member:${who.memberId}` });
	}
	// As when an account is deleted: the row goes by cascade, and no hook names it.
	await agents.db.prepare("DELETE FROM member WHERE id = ?").bind(grace.memberId).run();
	expect((await registry.codeReaders(repositoryId)).length).toBe(2);

	const page = await readingFor(owner, slug, repositoryId);
	expect(page?.readers.map(({ subject }) => subject)).toEqual([`member:${hedy.memberId}`]);
	expect((await registry.codeReaders(repositoryId)).map(({ subject }) => subject)).toEqual([
		`member:${hedy.memberId}`,
	]);
});
