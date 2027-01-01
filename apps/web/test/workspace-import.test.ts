/**
 * The check of a workspace export before it is imported (AGT-158): the owner of an empty workspace
 * only, behind the export's setting. It reads the file a real export wrote, says what would come
 * in, and writes nothing: no account, no member, no invitation, nothing in the registry.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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

async function apply(who: Person, slug: string, file: string, confirm: string) {
	const response = await agents.fetch(`${origin}/api/import/${slug}?confirm=${confirm}`, {
		method: "POST",
		headers: { ...who.headers, "content-type": "application/x-ndjson" },
		body: file,
	});
	const body = (await response.json()) as { applied?: boolean; problem?: { code: string } };
	return { status: response.status, body };
}

async function exportOf(who: Person, slug: string) {
	const response = await agents.fetch(`${origin}/api/export/${slug}`, {
		method: "POST",
		headers: who.headers,
	});
	return response.text();
}

const plain = {
	description: null,
	provider: "anthropic" as const,
	model: "claude-sonnet-5-5",
};

it("applies the agents and instructions after a dry run, once, paused and with new ids", async () => {
	const owner = await signUp(agents, origin, "ida-import");
	const sourceId = await createWorkspace(agents, origin, owner.headers, "apply-source");
	const source = await agents.registry(sourceId);
	const rules = await source.createLibraryAsset({
		kind: "instructions",
		name: "Rules",
		text: "Be brief.",
	});
	const first = await source.createAgent({
		...plain,
		name: "Old pin",
		instructions: { assetId: rules, version: 1 },
	});
	await source.editLibraryAsset({
		libraryAssetId: rules,
		files: [{ path: "AGENTS.md", content: "Be brief and kind." }],
	});
	await source.createAgent({
		...plain,
		name: "New pin",
		instructions: { assetId: rules, version: 2 },
		outsideTasks: true,
	});
	// Files without a sandbox needs a repository, which this workspace has none of: set in the file.
	const lines = (await exportOf(owner, "apply-source")).trimEnd().split("\n");
	const file = sealed(
		lines.map((line) =>
			line.includes('"outsideTasks":true')
				? line.replace('"files":0', '"files":1').replace('"files":false', '"files":true')
				: line,
		),
	);
	const targetId = await createWorkspace(agents, origin, owner.headers, "apply-target");
	const target = await agents.registry(targetId);
	const audit = () =>
		agents.db
			.prepare(
				"SELECT count(*) AS n FROM audit_event WHERE organization_id = ? AND action = 'workspace.imported'",
			)
			.bind(targetId)
			.first<{ n: number }>();

	const dry = await check(owner, "apply-target", file);
	expect(dry.status, dry.text).toBe(200);
	expect(dry.body.applied).toBe(false);
	expect(dry.body.plan).toMatchObject({
		state: "new",
		create: { instructions: ["Rules"], agents: ["Old pin", "New pin"] },
		leftOff: [
			{
				type: "agents",
				name: "New pin",
				settings: ["outside tasks", "work on files without a sandbox"],
			},
		],
	});
	expect(await target.listAgents()).toHaveLength(0);
	expect(await audit()).toEqual({ n: 0 });

	// A token of another file, or none that was given, applies nothing.
	const wrong = await apply(owner, "apply-target", file, "0".repeat(64));
	expect([wrong.status, wrong.body.problem?.code]).toEqual([409, "changed"]);
	expect(await target.listAgents()).toHaveLength(0);

	const done = await apply(owner, "apply-target", file, dry.body.confirm);
	expect(done.status, JSON.stringify(done.body)).toBe(200);
	expect(done.body.applied).toBe(true);
	const made = await target.listAgents();
	expect(made.map((agent) => agent.name).sort()).toEqual(["New pin", "Old pin"]);
	expect(made.map((agent) => agent.id)).not.toContain(first.id);
	for (const agent of made) {
		const detail = await target.getAgent(agent.id);
		const { agentPause } = target as unknown as {
			agentPause(id: string): Promise<{ by: string } | null>;
		};
		expect(await agentPause.call(target, agent.id)).toMatchObject({ by: owner.userId });
		expect(detail?.definition).toMatchObject({ outsideTasks: false });
		expect(detail?.definition?.instructions?.asset.id).not.toBe(rules);
		expect(detail?.definition?.instructions?.version).toBe(agent.name === "Old pin" ? 1 : 2);
	}
	expect(await audit()).toEqual({ n: 1 });

	const again = await check(owner, "apply-target", file);
	expect(again.body.plan).toMatchObject({
		state: "already",
		create: { instructions: [], agents: [] },
	});
	const twice = await apply(owner, "apply-target", file, again.body.confirm);
	expect(twice.body.applied).toBe(false);
	expect(await target.listAgents()).toHaveLength(2);
	expect(await audit()).toEqual({ n: 1 });
});

it("asks again when the workspace changed, and leaves nothing of a refused record", async () => {
	const owner = await signUp(agents, origin, "noa-import");
	const sourceId = await createWorkspace(agents, origin, owner.headers, "refuse-source");
	const source = await agents.registry(sourceId);
	await source.createAgent({ ...plain, name: "Good", instructions: null });
	await source.createAgent({ ...plain, name: "Bad", instructions: null });
	const exported = await exportOf(owner, "refuse-source");
	// The second agent asks for what no agent may be: its engine without a sandbox.
	const lines = exported.trimEnd().split("\n");
	const bad = lines.map((line) => JSON.parse(line)).find((each) => each.data?.name === "Bad");
	const file = sealed(
		lines.map((line) => {
			const record = JSON.parse(line);
			return record.type === "agent_definition" && record.data.agentId === bad.data.id
				? JSON.stringify({ ...record, data: { ...record.data, engine: "claude-code" } })
				: line;
		}),
	);
	const targetId = await createWorkspace(agents, origin, owner.headers, "refuse-target");
	const target = await agents.registry(targetId);

	const dry = await check(owner, "refuse-target", file);
	expect(dry.body.plan.create.agents).toEqual(["Good"]);
	expect(dry.body.plan.cannot).toMatchObject([{ type: "agents", name: "Bad" }]);

	await target.createLibraryAsset({ kind: "prompt", name: "Mine", text: "Made meanwhile." });
	const late = await apply(owner, "refuse-target", file, dry.body.confirm);
	expect([late.status, late.body.problem?.code]).toEqual([409, "not_empty"]);
	expect(await target.listAgents()).toHaveLength(0);

	const freshId = await createWorkspace(agents, origin, owner.headers, "refuse-fresh");
	const fresh = await agents.registry(freshId);
	const next = await check(owner, "refuse-fresh", file);
	const done = await apply(owner, "refuse-fresh", file, next.body.confirm);
	expect(done.body.applied).toBe(true);
	expect((await fresh.listAgents()).map((agent) => agent.name)).toEqual(["Good"]);
});

it("brings teams, setups, MCP servers without secrets and environment names", async () => {
	const owner = await signUp(agents, origin, "pia-import");
	const sourceId = await createWorkspace(agents, origin, owner.headers, "parts-source");
	const source = await agents.registry(sourceId);
	const rules = await source.createLibraryAsset({
		kind: "instructions",
		name: "Rules",
		text: "Be brief.",
	});
	const environment = await source.createEnvSet({
		name: "Production",
		variables: { REGION: "value-that-stays-behind" },
		secrets: ["API_TOKEN"],
	});
	const server = await source.createMcpServer({
		name: "Docs",
		transport: "http",
		url: "https://mcp.example.com/mcp",
		headers: [
			// biome-ignore lint/suspicious/noTemplateCurlyInString: the reference people write
			{ name: "Authorization", value: "Bearer ${API_TOKEN}" },
			// biome-ignore lint/suspicious/noTemplateCurlyInString: the reference people write
			{ name: "X-Other", value: "${OTHER}" },
		],
	});
	const lead = await source.createAgent({ ...plain, name: "Lead", instructions: null });
	const helper = await source.createAgent({ ...plain, name: "Helper", instructions: null });
	const inner = await source.createTeam({ name: "Inner", description: null, lead: helper.id });
	const outer = await source.createTeam({ name: "Outer", description: null, lead: lead.id });
	await source.setTeamGraph(outer.id, {
		lead: lead.id,
		members: [
			{ kind: "agent", id: lead.id },
			{ kind: "team", id: inner.id },
		],
		edges: [{ from: lead.id, to: inner.id, kind: "delegate" }],
	});
	const setup = await source.createSetup({
		name: "Starter",
		description: null,
		runtimes: ["claude-code"],
	});
	await source.setSetupAssets(setup.id, [
		{ assetId: rules, version: 1 },
		{ assetId: server, version: 1 },
		{ assetId: environment, version: 1 },
	]);
	// A header the app would not write: a value typed into the file itself.
	const lines = (await exportOf(owner, "parts-source")).trimEnd().split("\n");
	// biome-ignore lint/suspicious/noTemplateCurlyInString: the reference in the file
	const file = sealed(lines.map((line) => line.replace("${OTHER}", "literal-header-secret")));
	expect(file).toContain("literal-header-secret");

	const targetId = await createWorkspace(agents, origin, owner.headers, "parts-target");
	const target = await agents.registry(targetId);
	const dry = await check(owner, "parts-target", file);
	expect(dry.status, dry.text).toBe(200);
	expect(dry.body.plan.create).toEqual({
		instructions: ["Rules"],
		environmentSets: ["Production"],
		mcpServers: ["Docs"],
		agents: ["Lead", "Helper"],
		teams: ["Inner", "Outer"],
		setups: ["Starter"],
	});
	expect(dry.body.plan.cannot).toEqual([]);
	expect(dry.body.plan.leftOff).toEqual([
		{
			type: "environmentSets",
			name: "Production",
			settings: ["the value of REGION", "the value of API_TOKEN"],
		},
		{
			type: "mcpServers",
			name: "Docs",
			settings: ["a sign-in or key, if the server asks for one", "the header X-Other"],
		},
	]);
	expect(dry.text).not.toContain("value-that-stays-behind");
	expect(dry.text).not.toContain("literal-header-secret");
	expect(await target.listTeams()).toHaveLength(0);

	const done = await apply(owner, "parts-target", file, dry.body.confirm);
	expect(done.body.applied, JSON.stringify(done.body)).toBe(true);
	const stored = JSON.stringify([
		await target.listEnvSets(),
		await target.listMcpServers(),
		await exportOf(owner, "parts-target"),
	]);
	expect(stored).not.toContain("value-that-stays-behind");
	expect(stored).not.toContain("literal-header-secret");
	const made = await target.listTeams();
	expect(made.map((each) => [each.team.name, each.lead.name, each.members])).toEqual([
		["Inner", "Helper", 1],
		["Outer", "Lead", 2],
	]);
	const [docs] = await target.listMcpServers();
	expect(docs?.agents).toEqual([]);
	const applied = await exportOf(owner, "parts-target");
	expect(applied.match(/"type":"setup_asset"/g)).toHaveLength(3);
	expect(applied.match(/"type":"team_edge"/g)).toHaveLength(1);

	const again = await check(owner, "parts-target", file);
	expect(again.body.plan.state).toBe("already");
	expect(again.body.plan.exists.teams).toEqual(["Inner", "Outer"]);
});

/** Written by Agents 0.48.0, the first release with an export: every name at its form's limit. */
const oldest = () =>
	readFileSync(new URL("./workspace-export-0.48.0.jsonl", import.meta.url), "utf8");

it("takes the whole of a file from the oldest release, with names at their limits", async () => {
	const owner = await signUp(agents, origin, "olga-import");
	await createWorkspace(agents, origin, owner.headers, "oldest-target");

	const dry = await check(owner, "oldest-target", oldest());
	expect(dry.status, dry.text).toBe(200);
	expect(dry.body.plan.cannot).toEqual([]);
	const done = await apply(owner, "oldest-target", oldest(), dry.body.confirm);
	expect(done.body.applied, JSON.stringify(done.body)).toBe(true);
	const made = Object.values(dry.body.plan.create as Record<string, string[]>).flat();
	expect(made.map((name) => name.length).sort((a, b) => a - b)).toEqual([
		100, 100, 100, 200, 200, 200,
	]);
});

it("says a file cut off while downloading is not whole, not that a line is not JSON", async () => {
	const owner = await signUp(agents, origin, "cut-import");
	await createWorkspace(agents, origin, owner.headers, "cut-target");
	const whole = oldest();
	// The download stopped in the middle of the last line.
	const cut = await check(owner, "cut-target", whole.slice(0, whole.length - 40));
	expect(cut.status, cut.text).toBe(422);
	expect(cut.body.problem.message).toBe(
		"The file ends in the middle of a line, so it is not whole. It may have stopped while downloading: download the workspace again.",
	);
	// Cut at a line break, it has no manifest, as before.
	const lines = whole.trimEnd().split("\n");
	const atBreak = await check(owner, "cut-target", `${lines.slice(0, -1).join("\n")}\n`);
	expect(atBreak.body.problem.message).toMatch(/not whole/);
});

it("refuses the whole file for one name longer than the app writes, and stores nothing", async () => {
	const owner = await signUp(agents, origin, "liv-import");
	const targetId = await createWorkspace(agents, origin, owner.headers, "long-target");
	const target = (await agents.registry(targetId)) as unknown as {
		emptyForImport(): Promise<boolean>;
	};
	const lines = oldest().trimEnd().split("\n");
	const refused = async (change: (line: string) => string) => {
		const answer = await check(owner, "long-target", sealed(lines.map(change)));
		expect(answer.status, answer.text).toBe(422);
		return answer.body.problem.message as string;
	};

	expect(await refused((line) => line.replace('"name":"Teamx', '"name":"Teamxx'))).toMatch(
		/^Line \d+: the name of this team record is longer than 100 characters$/,
	);
	// Names inside the library's files, which no line of the export shows as fields.
	expect(await refused((line) => line.replace("REGIONX", "REGIONXX"))).toBe(
		"In the library, a variable or secret name of an environment set is longer than 100 characters",
	);
	expect(await refused((line) => line.replace("X-Keyx", "X-Keyxx"))).toBe(
		"In the library, a header or variable name of an MCP server is longer than 100 characters",
	);
	expect(await target.emptyForImport()).toBe(true);
});

it("is for owners and admins of the workspace, from the app, while the export is on", async () => {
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

	const member = await signUp(agents, origin, "max-import");
	await agents.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', ?)",
		)
		.bind(crypto.randomUUID(), workspaceId, member.userId, Date.now())
		.run();
	expect((await check(member, "import-rights", "x")).body.problem.code).toBe("not_admin");
	expect((await check(admin, "import-rights", "x")).body.problem.code).toBe("malformed");
	expect((await check(stranger, "import-rights", "x")).status).toBe(404);
	const elsewhere = { ...owner, headers: { ...owner.headers, origin: "https://evil.test" } };
	expect((await check(elsewhere, "import-rights", "x")).status).toBe(403);
	expect((await check(owner, "import-rights", "x")).body.problem.code).toBe("malformed");

	await agents.restartWith({ AGENTS_WORKSPACE_EXPORT: null });
	expect((await check(owner, "import-rights", "x")).status).toBe(404);
});
