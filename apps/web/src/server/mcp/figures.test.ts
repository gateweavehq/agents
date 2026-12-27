import { afterEach, expect, it, vi } from "vitest";
import { figuresFor } from "./figures";
import { connect } from "./test-client";
import type { AgentsAccess } from "./tools";

const settings = {
	POSTHOG_AI_PROJECT_TOKEN: "project-token",
	POSTHOG_AI_HOST: "https://capture.example",
};
const access: AgentsAccess = {
	workspaces: async () => [{ slug: "private-workspace", name: "private-result", role: "owner" }],
	wikis: async () => [],
	wikiRepos: async () => [],
	startTask: async ({ task }) => {
		if (task === "private-throw") throw new Error("private-exception");
		return { status: "refused", message: "private-refusal" };
	},
	runOf: async () => ({ status: "refused" }),
};

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("keeps only known client names and drops failed HTTP responses", async () => {
	const pending: Promise<void>[] = [];
	const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null, { status: 503 }));
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.stubGlobal("fetch", send);
	const record = figuresFor(settings, (p) => pending.push(p));
	for (const client of ["Cursor", "cursor-private-user", undefined]) {
		record?.({ name: "gateweave-agents", version: "1.0.0" }, "list_workspaces", client, 10);
	}
	await Promise.all(pending);
	expect(warn.mock.calls).toEqual(Array(3).fill(["PostHog MCP export failed"]));
	expect(
		send.mock.calls.map(
			([, init]) => JSON.parse(String(init.body)).batch[0].properties.$mcp_client_name,
		),
	).toEqual(["cursor", "other", "other"]);
});

it("preserves the answer even if the observer throws synchronously", async () => {
	const client = await connect(access, false, null, false, () => {
		throw new Error("observer failed");
	});
	try {
		const result = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(result.structuredContent).toEqual({ workspaces: await access.workspaces() });
	} finally {
		await client.close();
	}
});

it("exports exactly one content-free event for each registered handler", async () => {
	const pending: Promise<void>[] = [];
	// As Workers do: "error" is refused before anything is sent.
	const send = vi.fn(async (_url: URL, init: RequestInit) => {
		if (init.redirect === "error") throw new TypeError("Invalid redirect value.");
		return new Response(null);
	});
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.stubGlobal("fetch", send);
	const client = await connect(
		access,
		true,
		null,
		false,
		figuresFor(settings, (p) => pending.push(p)),
	);
	try {
		await client.listTools();
		const result = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(result.structuredContent).toEqual({ workspaces: await access.workspaces() });
		for (const task of ["private-task", "private-throw"]) {
			const failed = await client.callTool({
				name: "run_agent",
				arguments: {
					workspace: "private-workspace",
					agent: "private-agent",
					task,
					requestId: "private-id",
				},
			});
			expect(failed.isError).toBe(true);
		}
		await Promise.all(pending);
		expect(send).toHaveBeenCalledTimes(3);
		expect(warn).not.toHaveBeenCalled();
		for (const [index, [url, init]] of send.mock.calls.entries()) {
			expect(url.href).toBe("https://capture.example/batch/");
			expect(init.redirect).toBe("manual");
			expect(init.signal).toBeInstanceOf(AbortSignal);
			expect(JSON.stringify(init)).not.toContain("private-");
			expect(JSON.parse(String(init.body))).toEqual({
				api_key: "project-token",
				batch: [
					{
						event: "$mcp_tool_call",
						timestamp: expect.stringMatching(/^\d{4}-.*Z$/),
						properties: {
							distinct_id: expect.stringMatching(/^ses_[0-9a-f-]{36}$/),
							$session_id: expect.stringMatching(/^ses_[0-9a-f-]{36}$/),
							$mcp_source: "posthog_mcp_analytics",
							$process_person_profile: false,
							$mcp_tool_name: index === 0 ? "list_workspaces" : "run_agent",
							$mcp_duration_ms: expect.any(Number),
							$mcp_is_error: index !== 0,
							...(index === 0 ? {} : { $mcp_error_type: index === 1 ? "tool_error" : "exception" }),
							$mcp_client_name: "other",
							$mcp_server_name: "gateweave-agents",
							$mcp_server_version: "1.0.0",
						},
					},
				],
			});
		}
	} finally {
		await client.close();
	}
});

it("stays off in demo and without both a token and a secure ingestion origin", () => {
	for (const env of [
		{},
		{ POSTHOG_AI_HOST: settings.POSTHOG_AI_HOST },
		{ POSTHOG_AI_PROJECT_TOKEN: "token" },
		{ ...settings, POSTHOG_AI_PROJECT_TOKEN: " " },
		{ ...settings, POSTHOG_AI_HOST: "http://capture.example" },
		{ ...settings, AGENTS_DEMO: "1" },
	]) {
		expect(figuresFor(env, vi.fn())).toBeUndefined();
	}
});

it("returns the answer before sending and drops a failed request without retrying", async () => {
	const pending: Promise<void>[] = [];
	const send = vi.fn().mockRejectedValue(new Error("offline"));
	vi.stubGlobal("fetch", send);
	const client = await connect(
		access,
		false,
		null,
		false,
		figuresFor(settings, (p) => pending.push(p)),
	);
	try {
		const result = await client.callTool({ name: "list_workspaces", arguments: {} });
		expect(result.structuredContent).toEqual({ workspaces: await access.workspaces() });
		expect(send).not.toHaveBeenCalled();
		await Promise.all(pending);
		expect(send).toHaveBeenCalledTimes(1);
	} finally {
		await client.close();
	}
});
