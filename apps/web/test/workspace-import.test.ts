/**
 * The check of a workspace export before it is imported (AGT-158): the owner of an empty workspace
 * only, behind the export's setting. It reads the file a real export wrote, says what would come
 * in, and writes nothing: no account, no member, no invitation, nothing in the registry.
 */
import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createWorkspace, signUp } from "./accounts";
import { startAgents } from "./agents-worker";
import { ask } from "./chat-socket";
import { FakeModels } from "./fake-models";

const origin = "https://agents.test";
const KEY = "sk-ant-api03-correct-horse-battery";

const models = new FakeModels({ [KEY]: { provider: "anthropic", models: ["claude-sonnet-5-5"] } });

let agents: Awaited<ReturnType<typeof startAgents>>;

beforeAll(async () => {
	agents = await startAgents(origin, { models, settings: { AGENTS_WORKSPACE_EXPORT: "1" } });
});

afterAll(async () => {
	await agents?.dispose();
});

type Person = Awaited<ReturnType<typeof signUp>>;

async function check(who: Person, slug: string, file: BodyInit) {
	const response = await agents.fetch(`${origin}/api/import/${slug}`, {
		method: "POST",
		headers: { ...who.headers, "content-type": "application/x-ndjson" },
		body: file,
	});
	const text = await response.text();
	return {
		status: response.status,
		text,
		body: text.startsWith("{") ? JSON.parse(text) : null,
	};
}

/** The file again, with its records changed and a manifest that is true of them. */
function sealed(lines: string[]) {
	const records = lines.slice(0, -1);
	const before = `${records.join("\n")}\n`;
	const counts: Record<string, number> = {};
	for (const record of records.slice(1)) {
		const { section } = JSON.parse(record);
		counts[section] = (counts[section] ?? 0) + 1;
	}
	const sha256 = createHash("sha256").update(before).digest("hex");
	return `${before}${JSON.stringify({ type: "manifest", counts, sha256 })}\n`;
}

async function rows(table: string) {
	const row = await agents.db.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>();
	return row?.n;
}

it("checks a real export into an empty workspace, and writes nothing", async () => {
	const owner = await signUp(agents, origin, "ada-import");
	const sourceId = await createWorkspace(agents, origin, owner.headers, "import-source");
	const source = await agents.registry(sourceId);
	const agent = await source.createAgent({
		name: "Reviewer",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
	});
	await source.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const conversation = await source.startConversation(agent.id, owner.userId);
	if (!conversation) throw new Error("The conversation did not start");
	const url = `${origin}/api/chat/import-source/${conversation.id}`;
	const { socket } = await agents.connect(url, { cookie: owner.headers.cookie, origin });
	if (!socket) throw new Error("No WebSocket");
	await ask(socket, "Ada asks about the release");
	socket.close();
	const exported = await (
		await agents.fetch(`${origin}/api/export/import-source`, {
			method: "POST",
			headers: owner.headers,
		})
	).text();

	const targetId = await createWorkspace(agents, origin, owner.headers, "import-target");
	const before = {
		user: await rows("user"),
		member: await rows("member"),
		invitation: await rows("invitation"),
		audit: await rows("audit_event"),
	};
	const whole = await check(owner, "import-target", exported);
	expect(whole.status, whole.text).toBe(200);
	expect(whole.body.report).toMatchObject({
		source: { slug: "import-source" },
		comesIn: { agent: 1, agent_definition: 1, conversation: 1, message: 2, run: 1, person: 1 },
		ignored: 0,
		people: { resolved: 1, labels: 0 },
		held: { agentsPaused: 1, triggersInactive: 0, memoriesWaiting: 0 },
		toDoAgain: { providerKeys: ["anthropic"] },
	});
	// On its own: `toMatchObject` takes any object for an empty one.
	expect(whole.body.report.unresolved).toEqual({});

	// A file that names a person who has an account here, as an admin, adds nobody.
	const other = await signUp(agents, origin, "mallory-import");
	const email = await agents.db
		.prepare("SELECT email FROM user WHERE id = ?")
		.bind(other.userId)
		.first<{ email: string }>();
	const lines = exported.trimEnd().split("\n");
	const person = {
		type: "person",
		section: "people",
		data: { userId: "from-elsewhere", name: "Mallory", email: email?.email, role: "admin" },
	};
	const named = await check(
		owner,
		"import-target",
		sealed([lines[0] as string, JSON.stringify(person), ...lines.slice(1)]),
	);
	expect(named.status, named.text).toBe(200);
	expect(named.body.report.people).toEqual({ resolved: 1, labels: 1 });

	expect({
		user: await rows("user"),
		member: await rows("member"),
		invitation: await rows("invitation"),
		audit: await rows("audit_event"),
	}).toEqual({ ...before, user: (before.user ?? 0) + 1 });
	const target = (await agents.registry(targetId)) as unknown as {
		emptyForImport(): Promise<boolean>;
	};
	expect(await target.emptyForImport()).toBe(true);

	// Not whole, or changed after it was written.
	const cut = await check(owner, "import-target", `${lines.slice(0, -1).join("\n")}\n`);
	expect(cut.body.problem.code).toBe("manifest");
	const changed = exported.replace("Ada asks about the release", "Ada asks about the relapse");
	expect((await check(owner, "import-target", changed)).body.problem.code).toBe("manifest");
	// Bytes that are no text.
	const binary = await check(owner, "import-target", new Uint8Array([0xff, 0xfe, 10]));
	expect(binary.body.problem.code).toBe("malformed");

	// The source workspace has things in it, so nothing is imported over them.
	const occupied = await check(owner, "import-source", exported);
	expect(occupied.status).toBe(409);
	expect(occupied.body.problem.code).toBe("not_empty");
});

it("is for the owner of the workspace, from the app, while the export is on", async () => {
	const owner = await signUp(agents, origin, "eve-import");
	const workspaceId = await createWorkspace(agents, origin, owner.headers, "import-rights");
	const admin = await signUp(agents, origin, "bob-import");
	await agents.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', ?)",
		)
		.bind(crypto.randomUUID(), workspaceId, admin.userId, Date.now())
		.run();
	const stranger = await signUp(agents, origin, "sam-import");

	expect((await check(admin, "import-rights", "x")).body.problem.code).toBe("not_owner");
	expect((await check(stranger, "import-rights", "x")).status).toBe(404);
	const elsewhere = { ...owner, headers: { ...owner.headers, origin: "https://evil.test" } };
	expect((await check(elsewhere, "import-rights", "x")).status).toBe(403);
	expect((await check(owner, "import-rights", "x")).body.problem.code).toBe("malformed");

	await agents.restartWith({ AGENTS_WORKSPACE_EXPORT: null });
	expect((await check(owner, "import-rights", "x")).status).toBe(404);
});
