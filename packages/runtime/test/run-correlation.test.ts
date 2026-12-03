import type { AgentSnapshot } from "@gateweave/agents-model";
import { describe, expect, it, vi } from "vitest";
import { turnFetch } from "../src/tools";
import { RunRecorder, type Sql } from "../src/trace";

const KEY = "gwt_abcdefghijklmnopqrstuvwxyzabcdefghijklmnopq";
const TRACK_MCP = "https://track.gateweave.com/mcp";

const TRACK: {
	name: string;
	transport: "http";
	url: string;
	headers: Record<string, string>;
	tools: null;
	oauth?: string;
} = {
	name: "track",
	transport: "http",
	url: TRACK_MCP,
	headers: { Authorization: `Bearer ${KEY}` },
	tools: null,
};

function server(overrides: Partial<typeof TRACK> = {}): typeof TRACK {
	return { ...TRACK, ...overrides };
}

/** A RunRecorder with a stand-in database: only its construction-time insert ever runs. */
function recorder(runId: string): RunRecorder {
	const sql = (() => []) as unknown as Sql;
	const agent = {
		agentId: "agent-1",
		name: "Reviewer",
		provider: "anthropic",
		model: "claude-sonnet-5-5",
		instructions: null,
		sandbox: false,
		engine: "loop",
		memory: false,
	} as unknown as AgentSnapshot;
	return new RunRecorder(sql, runId, agent);
}

/** Captures what the wrapped fetch finally passes down, as a mock transport would see it. */
function spy() {
	const calls: { url: string; headers: Headers; init?: RequestInit }[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({
				url: input instanceof Request ? input.url : String(input),
				headers: new Headers(init?.headers),
				init,
			});
			return new Response("ok");
		}),
	);
	return calls;
}

function post(headers: Record<string, string> = {}): RequestInit {
	return { method: "POST", headers: { Authorization: `Bearer ${KEY}`, ...headers } };
}

describe("the run correlation header", () => {
	it("gives each real run its own random value, never the internal run id", () => {
		const first = recorder("run-internal-1");
		const second = recorder("run-internal-2");
		expect(first.correlation).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
		expect(first.correlation).not.toBe(first.runId);
		expect(first.correlation).not.toBe(second.correlation);
	});

	it("reuses one run's value across its calls and keeps another run's apart", async () => {
		const first = recorder("run-internal-1");
		const second = recorder("run-internal-2");
		const calls = spy();
		const firstFetch = turnFetch(server(), first.correlation);
		await firstFetch(TRACK_MCP, post());
		await firstFetch(TRACK_MCP, post());
		await turnFetch(server(), second.correlation)(TRACK_MCP, post());
		vi.unstubAllGlobals();
		expect(calls.map((c) => c.headers.get("X-Gateweave-Run-Id"))).toEqual([
			first.correlation,
			first.correlation,
			second.correlation,
		]);
	});

	it("reaches only the exact configured destination, with the other headers untouched", async () => {
		const run = recorder("run-internal-1");
		const calls = spy();
		await turnFetch(server(), run.correlation)(TRACK_MCP, post({ "X-Custom": "kept" }));
		vi.unstubAllGlobals();
		expect(calls[0]?.headers.get("X-Gateweave-Run-Id")).toBe(run.correlation);
		expect(calls[0]?.headers.get("Authorization")).toBe(`Bearer ${KEY}`);
		expect(calls[0]?.headers.get("X-Custom")).toBe("kept");
	});

	it("attaches nothing when the actual fetch goes elsewhere, however the server is configured", async () => {
		const run = recorder("run-internal-1");
		const calls = spy();
		const wrapped = turnFetch(server(), run.correlation);
		await wrapped("https://track.gateweave.com/other", post());
		await wrapped("https://evil.example.com/mcp", post());
		vi.unstubAllGlobals();
		expect(calls).toHaveLength(2);
		expect(calls.every((c) => c.headers.get("X-Gateweave-Run-Id") === null)).toBe(true);
	});

	it("attaches nothing when the actual fetch no longer carries the agent key", async () => {
		const run = recorder("run-internal-1");
		const calls = spy();
		await turnFetch(server(), run.correlation)(TRACK_MCP, {
			method: "POST",
			headers: { Authorization: "Bearer other-key" },
		});
		vi.unstubAllGlobals();
		expect(calls[0]?.headers.get("X-Gateweave-Run-Id")).toBeNull();
	});

	it("treats a given init.headers as the complete set, as fetch does", async () => {
		const run = recorder("run-internal-1");
		const calls = spy();
		// A Request carrying the key, replaced by a complete init.headers without it: the
		// replacement wins, so nothing is reintroduced and no correlation attaches.
		const input = new Request(TRACK_MCP, { headers: { Authorization: `Bearer ${KEY}` } });
		await turnFetch(server(), run.correlation)(input, {
			method: "POST",
			headers: { "X-Custom": "only" },
		});
		vi.unstubAllGlobals();
		expect(calls[0]?.headers.get("Authorization")).toBeNull();
		expect(calls[0]?.headers.get("X-Custom")).toBe("only");
		expect(calls[0]?.headers.get("X-Gateweave-Run-Id")).toBeNull();
	});

	it("reads the effective headers of a Request input when no init headers replace them", async () => {
		const run = recorder("run-internal-1");
		const calls = spy();
		const input = new Request(TRACK_MCP, {
			method: "POST",
			headers: { Authorization: `Bearer ${KEY}` },
		});
		await turnFetch(server(), run.correlation)(input);
		vi.unstubAllGlobals();
		expect(calls[0]?.headers.get("X-Gateweave-Run-Id")).toBe(run.correlation);
	});

	it("cannot be overridden by a configured header of the same name", async () => {
		const run = recorder("run-internal-1");
		const calls = spy();
		await turnFetch(server(), run.correlation)(TRACK_MCP, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${KEY}`,
				"x-gateweave-run-id": "11111111-1111-4111-8111-111111111111",
			},
		});
		vi.unstubAllGlobals();
		expect(calls[0]?.headers.get("X-Gateweave-Run-Id")).toBe(run.correlation);
	});

	it("never wraps another destination, credential, transport or sign-in", async () => {
		const cases: [string, typeof TRACK][] = [
			["another host", server({ url: "https://track.example.com/mcp" })],
			["another path", server({ url: "https://track.gateweave.com/mcp/" })],
			["plain HTTP", server({ url: "http://track.gateweave.com/mcp" })],
			["a port", server({ url: "https://track.gateweave.com:8443/mcp" })],
			["userinfo", server({ url: "https://key@track.gateweave.com/mcp" })],
			["a self-hosted Track", server({ url: "https://track.acme.dev/mcp" })],
			["no bearer key", server({ headers: {} })],
			["another key shape", server({ headers: { Authorization: "Bearer other-key" } })],
			[
				"a malformed key with the prefix only",
				server({ headers: { Authorization: "Bearer gwt_short" } }),
			],
			["basic auth", server({ headers: { Authorization: "Basic dXNlcjpwYXNz" } })],
			["an OAuth connection", server({ oauth: "asset-1" })],
		];
		const sse = { ...server(), transport: "sse" as const };
		cases.push(["an SSE transport", sse as unknown as typeof TRACK]);
		for (const [name, input] of cases) {
			const run = recorder("run-internal-1");
			const calls = spy();
			await turnFetch(input, run.correlation)(TRACK_MCP, post());
			vi.unstubAllGlobals();
			expect(calls[0]?.headers.get("X-Gateweave-Run-Id"), name).toBeNull();
		}
	});

	it("leaves a stdio server out entirely", async () => {
		const local = {
			name: "local",
			transport: "stdio" as const,
			command: "track",
			args: [],
			env: {},
			tools: null,
		};
		const run = recorder("run-internal-1");
		const calls = spy();
		await turnFetch(local, run.correlation)(TRACK_MCP, post());
		vi.unstubAllGlobals();
		expect(calls[0]?.headers.get("X-Gateweave-Run-Id")).toBeNull();
	});

	it("keeps the refusal of redirects in the composed fetch", async () => {
		const run = recorder("run-internal-1");
		const calls = spy();
		await turnFetch(server(), run.correlation)(TRACK_MCP, post());
		vi.unstubAllGlobals();
		expect(calls[0]?.init?.redirect).toBe("manual");
	});
});
