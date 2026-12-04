import { env } from "cloudflare:workers";
import { getAgentByName } from "agents";
import { MessageType } from "agents/chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationName } from "../src";
import { FakeMcpServer, type FakeTool } from "./fake-mcp";
import type { FakeSandbox } from "./fake-sandbox";
import {
	anthropicStream,
	anthropicToolCall,
	ask,
	closeCode,
	connect,
	fakeModel,
	KEY,
	readTurn,
} from "./support";

const MODEL_URL = "https://api.anthropic.com/v1/messages";
const TRACK_HOST = "track.example.test";
const ISSUE_KEY = "FIXTURE-7";
const ISSUE = "FIXTURE-7: Checkout stalls for all buyers; no workaround.";
const TRIAGE = "FIXTURE-7 is urgent. Route it to Payments.";
const EDIT_PROMPT = "In settings.txt, change batch_size from 2 to 3. Leave every other file alone.";
const EDIT_REPLY = "Changed batch_size to 3 in settings.txt.";
const FILE = "/workspace/settings.txt";
const UNRELATED_FILE = "/workspace/untouched.txt";
const SEED_FILES = {
	[FILE]: "batch_size=2\nregion=test\n",
	[UNRELATED_FILE]: "Keep this file.\n",
};
const EXPECTED_PATCH = [
	{ path: FILE, before: "batch_size=2\nregion=test\n", after: "batch_size=3\nregion=test\n" },
];

const LOOKUP: FakeTool = {
	name: "get_issue",
	description: "Reads one issue",
	inputSchema: {
		type: "object",
		properties: { key: { type: "string" } },
		required: ["key"],
	},
};
const WRITE_TOOL: FakeTool = { ...LOOKUP, name: "update_issue", description: "Updates an issue" };

afterEach(() => vi.restoreAllMocks());

function verifyBoundedEdit(before: Record<string, string>, after: Record<string, string>) {
	const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
	const diff = [...paths]
		.filter((path) => before[path] !== after[path])
		.map((path) => ({ path, before: before[path], after: after[path] }));
	expect(diff).toEqual(EXPECTED_PATCH);
}

async function baselineConversation(sandbox: boolean) {
	const workspaceId = crypto.randomUUID();
	const registry = env.REGISTRY.getByName(workspaceId);
	await registry.saveProviderKey({ provider: "anthropic", key: KEY }, "Fixture user");
	const mcpServers = sandbox
		? []
		: [
				{
					assetId: await registry.createMcpServer({
						name: "track",
						transport: "http",
						url: "https://track.example.test/mcp",
						headers: [],
					}),
					version: 1,
					tools: [LOOKUP.name],
				},
			];
	const agent = await registry.createAgent({
		name: "Baseline fixture",
		description: null,
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
		sandbox,
		mcpServers,
	});
	const started = await registry.startConversation(agent.id, "user-ada");
	if (!started) throw new Error("The fixture conversation could not start");
	const name = conversationName(workspaceId, started.id);
	const stub = await getAgentByName(env.CONVERSATIONS, name);
	const machine = (env.SANDBOX as unknown as DurableObjectNamespace<FakeSandbox>).getByName(name);
	return { registry, stub, machine };
}

async function resumeReply(socket: WebSocket, id: string, releaseReply: () => void) {
	const reply = readTurn(socket, id);
	socket.addEventListener("message", function resume(event) {
		const frame = JSON.parse(String(event.data)) as {
			type: string;
			id?: string;
			probeId?: string;
			replay?: boolean;
			body?: string;
		};
		if (frame.id !== id) return;
		if (frame.type === MessageType.CF_AGENT_STREAM_RESUMING && frame.probeId === id) {
			socket.send(JSON.stringify({ type: MessageType.CF_AGENT_STREAM_RESUME_ACK, id }));
		}
		if (frame.replay && frame.body && JSON.parse(frame.body).type === "tool-output-available") {
			socket.removeEventListener("message", resume);
			releaseReply();
		}
	});
	socket.send(JSON.stringify({ type: MessageType.CF_AGENT_STREAM_RESUME_REQUEST, probeId: id }));
	return reply;
}

describe("synthetic run baseline", () => {
	it("triages one issue with one read and no write access", async () => {
		const { registry, stub, machine } = await baselineConversation(false);
		const callTool = vi.fn((_name: string, _input: unknown) => ({
			content: [{ type: "text" as const, text: ISSUE }],
		}));
		const server = new FakeMcpServer([LOOKUP, WRITE_TOOL], callTool);
		const requests = fakeModel(
			(call, request) => {
				expect(request.url).toBe(MODEL_URL);
				if (call === 0) return anthropicToolCall("track__get_issue", { key: ISSUE_KEY });
				expect(call).toBe(1);
				return anthropicStream(TRIAGE);
			},
			{ [TRACK_HOST]: server.handle },
		);
		const socket = await connect(stub);
		try {
			expect(
				await ask(socket, "Triage FIXTURE-7 and suggest a team without changing the issue."),
			).toMatchObject({ text: TRIAGE, error: null });
		} finally {
			socket.close();
		}

		expect(requests).toHaveLength(2);
		for (const { body } of requests) {
			expect(body.tools).toMatchObject([{ name: "track__get_issue" }]);
		}
		expect(JSON.stringify(requests[1]?.body.messages)).toContain(ISSUE);
		expect(callTool.mock.calls).toEqual([["get_issue", { key: ISSUE_KEY }]]);
		expect(server.requests.filter(({ method }) => method === "tools/call")).toHaveLength(1);
		expect(await machine.seen()).toMatchObject({
			files: {},
			commands: [],
			checkouts: [],
			engine: [],
		});
		const runs = await registry.listRuns();
		expect(runs).toMatchObject([{ status: "succeeded", steps: 2, sandboxSeconds: null }]);
		const trace = await stub.runTrace(runs[0]?.id ?? "");
		expect(trace.filter(({ kind }) => kind === "connect")).toMatchObject([
			{
				server: "track",
				status: "ok",
				tools: 1,
				definitionBytes: new TextEncoder().encode(JSON.stringify([LOOKUP])).length,
			},
		]);
		expect(trace.filter(({ kind }) => kind === "tool")).toMatchObject([
			{ step: 0, server: "track", tool: "get_issue", status: "ok" },
		]);
	});

	it.each([
		{ name: "makes exactly one bounded file edit on the first attempt", disconnect: false },
		{ name: "resumes a lost reply on the same run without repeating the edit", disconnect: true },
		{
			name: "rejects an unrelated file edit despite a successful reply and run",
			disconnect: false,
			unexpectedEdit: true,
		},
	])("$name", async ({ disconnect, unexpectedEdit }) => {
		const { registry, stub, machine } = await baselineConversation(true);
		for (const [path, content] of Object.entries(SEED_FILES))
			await machine.writeFile(path, content);
		const before = (await machine.seen()).files;
		expect(before).toEqual(SEED_FILES);
		const releaseReply = Promise.withResolvers<void>();
		const requests = fakeModel(async (call, request) => {
			expect(request.url).toBe(MODEL_URL);
			if (call === 0) {
				if (unexpectedEdit) {
					return anthropicToolCall("edit_file", {
						path: "untouched.txt",
						old_text: "Keep this file.",
						new_text: "Changed this file.",
					});
				}
				return anthropicToolCall("edit_file", {
					path: "settings.txt",
					old_text: "batch_size=2",
					new_text: "batch_size=3",
				});
			}
			expect(call).toBe(1);
			if (disconnect) await releaseReply.promise;
			return anthropicStream(EDIT_REPLY);
		});
		const id = "baseline-file-edit";
		const socket = await connect(stub);
		try {
			const reply = ask(socket, EDIT_PROMPT, id);
			if (disconnect) {
				// The edit is finished, but the submitting socket closes before the reply exists.
				await vi.waitFor(() => expect(requests).toHaveLength(2));
				const closed = closeCode(socket);
				socket.close(4000, "Fixture lost reply");
				expect(await closed).toBe(4000);
				const resumed = await connect(stub);
				try {
					const turn = await resumeReply(resumed, id, releaseReply.resolve);
					expect(turn).toMatchObject({ text: EDIT_REPLY, error: null });
				} finally {
					resumed.close();
				}
			} else {
				expect(await reply).toMatchObject({ text: EDIT_REPLY, error: null });
			}
		} finally {
			releaseReply.resolve();
			if (socket.readyState === WebSocket.OPEN) socket.close();
		}

		expect(requests).toHaveLength(2);
		const editedFile = unexpectedEdit ? UNRELATED_FILE : FILE;
		expect(JSON.stringify(requests[1]?.body.messages)).toContain(
			`Replaced 1 place in ${editedFile}`,
		);
		const sandbox = await machine.seen();
		expect(sandbox).toMatchObject({
			commands: [],
			checkouts: [],
			commits: [],
			pushes: [],
			commitPushes: [],
		});
		expect(await machine.gitCalls()).toEqual([]);
		const runs = await registry.listRuns();
		expect(runs).toMatchObject([{ status: "succeeded", steps: 2 }]);
		const trace = await stub.runTrace(runs[0]?.id ?? "");
		expect(trace.filter(({ kind }) => kind === "tool")).toMatchObject([
			{ step: 0, server: "sandbox", tool: "edit_file", status: "ok" },
		]);
		if (unexpectedEdit) {
			expect(sandbox.files[UNRELATED_FILE]).toBe("Changed this file.\n");
			expect(sandbox.files[FILE]).toBe(before[FILE]);
			expect(() => verifyBoundedEdit(before, sandbox.files)).toThrow(
				expect.objectContaining({ expected: EXPECTED_PATCH }),
			);
		} else {
			verifyBoundedEdit(before, sandbox.files);
		}
	});
});
