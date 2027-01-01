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

async function join(workspaceId: string, userId: string, role: string) {
	await agents.db
		.prepare(
			"INSERT INTO member (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
		)
		.bind(crypto.randomUUID(), workspaceId, userId, role, Date.now())
		.run();
}

function download(slug: string, headers: Record<string, string>) {
	return agents.fetch(`${origin}/api/export/${slug}`, { method: "POST", headers });
}

async function talk(slug: string, conversationId: string, cookie: string, text: string) {
	const url = `${origin}/api/chat/${slug}/${conversationId}`;
	const { socket } = await agents.connect(url, { cookie, origin });
	if (!socket) throw new Error("No WebSocket");
	await ask(socket, text);
	socket.close();
}

it("downloads the configuration and the person's own conversations, whole and without secrets", async () => {
	const owner = await signUp(agents, origin, "ada-export");
	const workspaceId = await createWorkspace(agents, origin, owner.headers, "export-lab");
	const member = await signUp(agents, origin, "bob-export");
	await join(workspaceId, member.userId, "member");
	const registry = await agents.registry(workspaceId);
	const agent = await registry.createAgent({
		name: "Reviewer",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
	});
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Ada");
	const mine = await registry.startConversation(agent.id, owner.userId);
	const theirs = await registry.startConversation(agent.id, member.userId);
	const unused = await registry.startConversation(agent.id, owner.userId);
	if (!mine || !theirs || !unused) throw new Error("A conversation did not start");
	await talk("export-lab", mine.id, owner.headers.cookie, "Ada asks about the release");
	await talk("export-lab", theirs.id, member.headers.cookie, "Bob's private question");

	// A member may not, and nor may another site's page or anyone signed out.
	expect((await download("export-lab", member.headers)).status).toBe(403);
	expect(
		(await download("export-lab", { ...owner.headers, origin: "https://evil.test" })).status,
	).toBe(403);
	expect((await download("export-lab", { origin })).status).toBe(401);

	const response = await download("export-lab", owner.headers);
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("private, no-store");
	expect(response.headers.get("content-disposition")).toMatch(
		/^attachment; filename="gateweave-agents-workspace-export-lab-\d{4}-\d{2}-\d{2}\.jsonl"$/,
	);
	const file = await response.text();
	// The settings page's form sends the downloader's day, which names the file.
	const theirDay = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
	const named = await agents.fetch(`${origin}/api/export/export-lab`, {
		method: "POST",
		headers: { ...owner.headers, "content-type": "application/x-www-form-urlencoded" },
		body: `day=${theirDay}`,
	});
	expect(named.headers.get("content-disposition")).toBe(
		`attachment; filename="gateweave-agents-workspace-export-lab-${theirDay}.jsonl"`,
	);
	await named.text();
	const lines = file.trimEnd().split("\n");
	const parsed = lines.map((line) => JSON.parse(line));
	expect(parsed[0]).toMatchObject({
		type: "header",
		format: "gateweave-agents-workspace-export",
		version: 1,
		minImporterVersion: 1,
		requiredFeatures: [],
		scope: "configuration",
		workspace: { id: workspaceId, slug: "export-lab", jurisdiction: null },
	});
	const manifest = parsed.at(-1);
	const before = `${lines.slice(0, -1).join("\n")}\n`;
	expect(manifest.type).toBe("manifest");
	expect(manifest.sha256).toBe(createHash("sha256").update(before).digest("hex"));
	const counts: Record<string, number> = {};
	for (const record of parsed.slice(1, -1)) {
		counts[record.section] = (counts[record.section] ?? 0) + 1;
	}
	expect(manifest.counts).toEqual(counts);

	const of = (type: string) => parsed.filter((record) => record.type === type);
	expect(
		of("conversation")
			.map((r) => r.data.id)
			.sort(),
	).toEqual([mine.id, unused.id].sort());
	expect(of("message").map((r) => r.data.message.role)).toEqual(["user", "assistant"]);
	expect(of("message").every((r) => r.data.conversationId === mine.id)).toBe(true);
	expect(of("trace_run")).toHaveLength(1);
	expect(of("trace_span").length).toBeGreaterThan(0);
	expect(of("run")).toHaveLength(1);
	expect(
		of("person")
			.map((r) => r.data.role)
			.sort(),
	).toEqual(["member", "owner"]);
	expect(of("audit_event").map((r) => r.data.action)).toContain("workspace.exported");
	expect(file).toContain("Ada asks about the release");
	expect(file).not.toContain("Bob's private question");
	expect(file).not.toContain(theirs.id);
	expect(file).not.toContain("correct-horse");
	expect(file).not.toContain("sealed");

	const settings = await agents.fetch(`${origin}/export-lab/settings/workspace`, {
		headers: { cookie: owner.headers.cookie },
	});
	expect(await settings.text()).toContain("Download this workspace");
});

it("writes a long conversation whole, messages split in storage and read a page at a time", async () => {
	const owner = await signUp(agents, origin, "eve-export");
	const workspaceId = await createWorkspace(agents, origin, owner.headers, "export-long");
	const registry = await agents.registry(workspaceId);
	const agent = await registry.createAgent({
		name: "Reviewer",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
	});
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Eve");
	const conversation = await registry.startConversation(agent.id, owner.userId);
	if (!conversation) throw new Error("The conversation did not start");
	// Chat takes about half a million characters a message, so these fill more than one page.
	const texts = [0, 1, 2, 3].map((i) => `turn ${i} ${String(i).repeat(500_000)} end ${i}`);
	for (const text of texts) {
		await talk("export-long", conversation.id, owner.headers.cookie, text);
	}
	// A tool's output can be longer than one stored row holds, and is kept in pieces.
	const long = `long ${"z".repeat(9_000_000)} end`;
	const object = (await agents.conversation(workspaceId, conversation.id)) as unknown as {
		persistMessages(messages: unknown[]): Promise<void>;
		backupRead(statements: string[]): Promise<{ pieces: number }[][]>;
		transcript(): Promise<string>;
	};
	const kept = JSON.parse(await object.transcript()) as unknown[];
	// More rows than one page takes.
	const short = Array.from({ length: 450 }, (_, i) => ({
		id: `short-${i}`,
		role: "assistant",
		parts: [{ type: "text", text: `short ${i}` }],
	}));
	await object.persistMessages([
		...kept,
		{ id: "long-answer", role: "assistant", parts: [{ type: "text", text: long }] },
		...short,
	]);
	const [[stored] = []] = await object.backupRead([
		"SELECT count(*) AS pieces FROM cf_agents_session_message_chunks",
	]);
	expect(stored?.pieces).toBeGreaterThan(0);

	const file = await (await download("export-long", owner.headers)).text();
	const messages = file
		.trimEnd()
		.split("\n")
		.map((line) => JSON.parse(line))
		.filter((record) => record.type === "message");
	expect(messages).toHaveLength(459);
	expect(new Set(messages.map((record) => record.data.id)).size).toBe(459);
	const answer = messages.find((record) => record.data.id === "long-answer");
	expect(answer?.data.message.parts[0].text === long).toBe(true);
	const asked = messages
		.filter((record) => record.data.message.role === "user")
		.map((record) => record.data.message.parts[0].text);
	expect(asked.map((text: string) => text.length)).toEqual(texts.map((text) => text.length));
	expect(asked.every((text: string, i: number) => text === texts[i])).toBe(true);
});

it("stops after a few downloads an hour", async () => {
	const owner = await signUp(agents, origin, "cat-export");
	await createWorkspace(agents, origin, owner.headers, "export-often");
	const statuses: number[] = [];
	for (let i = 0; i < 6; i++) {
		const response = await download("export-often", owner.headers);
		await response.text();
		statuses.push(response.status);
	}
	expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
});

it("is off unless the deployment turns it on", async () => {
	const owner = await signUp(agents, origin, "dan-export");
	await createWorkspace(agents, origin, owner.headers, "export-off");
	await agents.restartWith({ AGENTS_WORKSPACE_EXPORT: null });
	expect((await download("export-off", owner.headers)).status).toBe(404);
	const settings = await agents.fetch(`${origin}/export-off/settings/workspace`, {
		headers: { cookie: owner.headers.cookie },
	});
	const html = await settings.text();
	expect(html).toContain("Delete this workspace");
	expect(html).not.toContain("Download this workspace");
});
