/**
 * The list of reads of a repository's code over MCP, as its page asks for it (AGT-324): owners and
 * admins of that workspace only, and only where `CODE_MCP` is on. A page starts after the last row
 * of the one before, so a read arriving in between neither repeats nor loses a row.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { callServerFn, decodeServerFn } from "./server-fn";

type Agents = Awaited<ReturnType<typeof startAgents>>;
type Person = Awaited<ReturnType<typeof signUp>>;

interface Page {
	reads: Record<string, unknown>[];
	next: { createdAt: number; id: string } | null;
}

async function readsFor(
	agents: Agents,
	origin: string,
	who: Person,
	slug: string,
	before?: Page["next"],
) {
	const answer = await callServerFn(agents, origin, "getCodeReads", {
		data: { slug, repositoryId: "repo-1", ...(before ? { before } : {}) },
		cookie: who.headers.cookie,
		client: who.headers["cf-connecting-ip"],
		method: "GET",
	});
	expect(answer.failed, answer.text).toBe(false);
	return (decodeServerFn(JSON.parse(answer.text)) as { result: unknown }).result as Page | null;
}

async function addMember(
	agents: Agents,
	origin: string,
	workspaceId: string,
	name: string,
	role: "admin" | "member",
) {
	const person = await signUp(agents, origin, name);
	await agents.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
		)
		.bind(crypto.randomUUID(), workspaceId, person.userId, role, Date.now())
		.run();
	return person;
}

async function addRead(
	agents: Agents,
	row: {
		id: string;
		workspaceId: string;
		userId: string;
		createdAt: number;
		repositoryId?: string;
		clientId?: string;
	},
) {
	await agents.db
		.prepare(
			"INSERT INTO code_mcp_audit(id,user_id,client_id,consent_id,workspace_id,repository_id,tool,pull_request,head_sha,bytes,outcome,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
		)
		.bind(
			row.id,
			row.userId,
			row.clientId ?? "client-without-a-name",
			"consent",
			row.workspaceId,
			row.repositoryId ?? "repo-1",
			"read_file",
			7,
			"a".repeat(40),
			1024,
			"success",
			row.createdAt,
		)
		.run();
}

describe("who read a repository over MCP, where CODE_MCP is on", () => {
	const origin = "https://agents-code-reads.test";
	let agents: Agents;

	beforeAll(async () => {
		agents = await startAgents(origin, { settings: { CODE_MCP: "1" } });
	});

	afterAll(async () => {
		await agents?.dispose();
	});

	async function workspace(slug: string) {
		const owner = await signUp(agents, origin, `ada-${slug}`);
		const workspaceId = await createWorkspace(agents, origin, owner.headers, slug);
		return { owner, workspaceId };
	}

	it("lists one repository's reads to an owner or admin, with no more than the row holds", async () => {
		const { owner, workspaceId } = await workspace("reads-list");
		const admin = await addMember(agents, origin, workspaceId, "linus-reads", "admin");
		await agents.db
			.prepare("INSERT INTO oauth_client (id, client_id, name, redirect_uris) VALUES (?, ?, ?, ?)")
			.bind("oc-1", "client-1", "An editor", "[]")
			.run();
		const base = { workspaceId, userId: admin.userId };
		await addRead(agents, { ...base, id: "list-old", createdAt: 1000, clientId: "client-1" });
		await addRead(agents, { ...base, id: "list-new", createdAt: 2000 });
		await addRead(agents, { ...base, id: "list-other", createdAt: 3000, repositoryId: "repo-2" });

		for (const who of [owner, admin]) {
			const page = await readsFor(agents, origin, who, "reads-list");
			expect(page?.next).toBeNull();
			expect(page?.reads.map((read) => read.id)).toEqual(["list-new", "list-old"]);
			expect(page?.reads[1]).toEqual({
				id: "list-old",
				createdAt: 1000,
				reader: "linus-reads",
				member: true,
				client: "An editor",
				tool: "read_file",
				pullRequest: 7,
				commit: "a".repeat(40),
				bytes: 1024,
				outcome: "success",
				refusal: null,
			});
			expect(page?.reads[0]?.client).toBeNull();
		}
	});

	it("gives nothing to a member, a stranger, or an admin of another workspace", async () => {
		const { owner, workspaceId } = await workspace("reads-closed");
		const member = await addMember(agents, origin, workspaceId, "grace-reads", "member");
		const stranger = await signUp(agents, origin, "eve-reads");
		const other = await workspace("reads-elsewhere");
		await addRead(agents, {
			id: "closed-1",
			workspaceId,
			userId: owner.userId,
			createdAt: 1000,
		});

		expect(await readsFor(agents, origin, member, "reads-closed")).toBeNull();
		expect(await readsFor(agents, origin, stranger, "reads-closed")).toBeNull();
		expect(await readsFor(agents, origin, other.owner, "reads-closed")).toBeNull();
		// Their own workspace with the other one's repository id holds none of its rows.
		expect((await readsFor(agents, origin, other.owner, "reads-elsewhere"))?.reads).toEqual([]);
		expect((await readsFor(agents, origin, owner, "reads-closed"))?.reads).toHaveLength(1);
	});

	it("still names someone who left, and falls back once their account is gone", async () => {
		const { owner, workspaceId } = await workspace("reads-left");
		const leaver = await addMember(agents, origin, workspaceId, "alan-reads", "member");
		await addRead(agents, {
			id: "left-1",
			workspaceId,
			userId: leaver.userId,
			createdAt: 2000,
		});
		await addRead(agents, { id: "left-2", workspaceId, userId: "gone-user", createdAt: 1000 });
		await agents.db.prepare("DELETE FROM member WHERE user_id = ?").bind(leaver.userId).run();

		const page = await readsFor(agents, origin, owner, "reads-left");
		expect(page?.reads.map(({ reader, member }) => ({ reader, member }))).toEqual([
			{ reader: "alan-reads", member: false },
			{ reader: null, member: false },
		]);
	});

	it("pages without repeating or losing a row when a read arrives between two pages", async () => {
		const { owner, workspaceId } = await workspace("reads-pages");
		const base = { workspaceId, userId: owner.userId };
		// Two rows a millisecond, so one pair stands on both sides of the page's end.
		const ids = Array.from({ length: 61 }, (_, i) => `page-${String(i).padStart(2, "0")}`);
		for (const [i, id] of ids.entries()) {
			await addRead(agents, { ...base, id, createdAt: 1000 + Math.floor(i / 2) });
		}

		const first = await readsFor(agents, origin, owner, "reads-pages");
		expect(first?.reads).toHaveLength(50);
		await addRead(agents, { ...base, id: "page-arrived", createdAt: 9000 });
		const second = await readsFor(agents, origin, owner, "reads-pages", first?.next);

		expect(second?.next).toBeNull();
		expect([...(first?.reads ?? []), ...(second?.reads ?? [])].map((read) => read.id)).toEqual(
			[...ids].reverse(),
		);
	});
});

describe("who read a repository over MCP, where CODE_MCP is off", () => {
	const origin = "https://agents-code-reads-off.test";
	let agents: Agents;

	beforeAll(async () => {
		agents = await startAgents(origin);
	});

	afterAll(async () => {
		await agents?.dispose();
	});

	it("gives an owner nothing, whatever rows there are", async () => {
		const owner = await signUp(agents, origin, "ada-off");
		const workspaceId = await createWorkspace(agents, origin, owner.headers, "reads-off");
		await addRead(agents, { id: "off-1", workspaceId, userId: owner.userId, createdAt: 1000 });

		expect(await readsFor(agents, origin, owner, "reads-off")).toBeNull();
	});
});
