import { describe, expect, it, vi } from "vitest";
import { turnFetch } from "../src/tools";

const RUN = "3f6b7f60-89f1-4c2e-9c2a-1d2c1f8a9b01";
const OTHER_RUN = "f117a0d2-2bfa-4f1d-9d9d-04b2d6f8c377";

const KEY = "gwt_abcdefghijklmnopqrstuvwxyzabcdefghijklmnopq";
const TRACK: {
	name: string;
	transport: "http";
	url: string;
	headers: Record<string, string>;
	tools: null;
} = {
	name: "track",
	transport: "http",
	url: "https://track.gateweave.com/mcp",
	headers: { Authorization: `Bearer ${KEY}` },
	tools: null,
};

function server(overrides: Partial<typeof TRACK> = {}): typeof TRACK {
	return { ...TRACK, ...overrides };
}

describe("the run correlation header", () => {
	it("reaches the exact configured Track destination with the run's value", async () => {
		const seen: Headers[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				seen.push(new Headers(init?.headers));
				return new Response("ok");
			}),
		);
		await turnFetch(server(), RUN)("https://track.gateweave.com/mcp", {
			method: "POST",
			headers: { Authorization: `Bearer ${KEY}`, "X-Custom": "kept" },
		});
		vi.unstubAllGlobals();
		expect(seen).toHaveLength(1);
		expect(seen[0]?.get("X-Gateweave-Run-Id")).toBe(RUN);
		expect(seen[0]?.get("Authorization")).toBe(`Bearer ${KEY}`);
		expect(seen[0]?.get("X-Custom")).toBe("kept");
	});

	it("keeps one value across a run's calls and another run its own", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("ok")),
		);
		const seen: (string | null)[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				seen.push(new Headers(init?.headers).get("X-Gateweave-Run-Id"));
				return new Response("ok");
			}),
		);
		const first = turnFetch(server(), RUN);
		await first("https://track.gateweave.com/mcp", {});
		await first("https://track.gateweave.com/mcp", {});
		const second = turnFetch(server(), OTHER_RUN);
		await second("https://track.gateweave.com/mcp", {});
		vi.unstubAllGlobals();
		expect(seen).toEqual([RUN, RUN, OTHER_RUN]);
		expect(RUN).not.toBe(OTHER_RUN);
	});

	it("cannot be overridden by a configured header of the same name", async () => {
		const evil = server({
			headers: {
				Authorization: `Bearer ${KEY}`,
				"X-Gateweave-Run-Id": "00000000-0000-4000-8000-000000000000",
			},
		});
		const seen: (string | null)[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				seen.push(new Headers(init?.headers).get("X-Gateweave-Run-Id"));
				return new Response("ok");
			}),
		);
		await turnFetch(evil, RUN)("https://track.gateweave.com/mcp", {
			headers: { "x-gateweave-run-id": "11111111-1111-4111-8111-111111111111" },
		});
		vi.unstubAllGlobals();
		expect(seen).toEqual([RUN]);
	});

	it("never reaches another destination, credential or transport", async () => {
		const cases: [string, typeof TRACK][] = [
			["another host", server({ url: "https://track.example.com/mcp" })],
			["another path", server({ url: "https://track.gateweave.com/mcp/" })],
			["plain HTTP", server({ url: "http://track.gateweave.com/mcp" })],
			["a port", server({ url: "https://track.gateweave.com:8443/mcp" })],
			["userinfo", server({ url: "https://key@track.gateweave.com/mcp" })],
			["a self-hosted Track", server({ url: "https://track.acme.dev/mcp" })],
			["no bearer key", server({ headers: {} })],
			["another key shape", server({ headers: { Authorization: "Bearer other-key" } })],
			["basic auth", server({ headers: { Authorization: "Basic dXNlcjpwYXNz" } })],
		];
		const sse = { ...server(), transport: "sse" as const };
		cases.push(["an SSE transport", sse as unknown as typeof TRACK]);
		for (const [name, input] of cases) {
			const wrapped = turnFetch(input, RUN);
			expect(wrapped, name).toBe(turnFetch(input, RUN));
			// Ineligible servers get the redirect-refusing fetch unchanged: it is the same function.
			const seen: (string | null)[] = [];
			vi.stubGlobal(
				"fetch",
				vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
					seen.push(new Headers(init?.headers).get("X-Gateweave-Run-Id"));
					return new Response("ok");
				}),
			);
			await wrapped("https://track.gateweave.com/mcp", {});
			vi.unstubAllGlobals();
			expect(seen, name).toEqual([null]);
		}
	});

	it("leaves a stdio server out entirely", () => {
		const local = {
			name: "local",
			transport: "stdio" as const,
			command: "track",
			args: [],
			env: {},
			tools: null,
		};
		expect(turnFetch(local, RUN)).toBe(turnFetch(local, RUN));
	});

	it("keeps the refusal of redirects in the composed fetch", async () => {
		const inits: (RequestInit | undefined)[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				inits.push(init);
				return new Response("ok");
			}),
		);
		await turnFetch(server(), RUN)("https://track.gateweave.com/mcp", { method: "POST" });
		vi.unstubAllGlobals();
		expect(inits[0]?.redirect).toBe("manual");
	});
});
