import type { McpServer, StandardSchemaWithJSON, ToolCallback } from "@modelcontextprotocol/server";
import { type ModelAttribution, observeModels } from "./calling-model";

type ServerInfo = { name: string; version: string };
type Failure = "tool_error" | "exception";
type Settings = {
	POSTHOG_DISABLED?: string;
	AGENTS_DEMO?: string;
	POSTHOG_AI_PROJECT_TOKEN?: string;
	POSTHOG_AI_HOST?: string;
};
export type Figures = (
	server: ServerInfo,
	tool: string,
	client: string | undefined,
	duration: number,
	error?: Failure,
	model?: ModelAttribution,
) => void;

const clients = ["claude-code", "claude-desktop", "codex", "codex-cli", "cursor", "vscode"];

/** Export only known client names and filtered model identifiers. */
export function figuresFor(
	env: Settings,
	waitUntil: (pending: Promise<void>) => void,
): Figures | undefined {
	if (env.POSTHOG_DISABLED?.trim() === "1") return;
	if (env.AGENTS_DEMO === "1") return;
	if (typeof env.POSTHOG_AI_PROJECT_TOKEN !== "string" || typeof env.POSTHOG_AI_HOST !== "string")
		return;
	const token = env.POSTHOG_AI_PROJECT_TOKEN.trim();
	const host = URL.parse(env.POSTHOG_AI_HOST.trim());
	if (
		!token ||
		host?.protocol !== "https:" ||
		host.username ||
		host.password ||
		host.search ||
		host.hash ||
		host.pathname !== "/"
	)
		return;
	return (server, tool, client, duration, error, model) => {
		const clientName = client?.toLowerCase();
		// These requests carry no session, so each call is its own: a random id that names nobody.
		const session = `ses_${crypto.randomUUID()}`;
		const timestamp = new Date(Date.now() - duration).toISOString();
		const properties = {
			distinct_id: session,
			$session_id: session,
			$process_person_profile: false,
			// PostHog's MCP pages leave out every event without this.
			$mcp_source: "posthog_mcp_analytics",
			$mcp_tool_name: tool,
			$mcp_duration_ms: duration,
			$mcp_is_error: error !== undefined,
			$mcp_error_type: error,
			$mcp_client_name: clients.find((name) => name === clientName) ?? "other",
			$mcp_server_name: server.name,
			$mcp_server_version: server.version,
		};
		const send = async () => {
			// Let the handler return before starting any I/O. No retries.
			await new Promise((resolve) => setTimeout(resolve, 0));
			const response = await fetch(new URL("/batch/", host), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					api_key: token,
					batch: [
						{ event: "$mcp_tool_call", timestamp, properties: { ...properties, ...(await model) } },
					],
				}),
				// Workers throw on "error". A redirect comes back as an answer that is not ok.
				redirect: "manual",
				signal: AbortSignal.timeout(2000),
			});
			if (!response.ok) throw new Error("refused");
		};
		// The reason stays out of the log, the failure does not.
		waitUntil(send().catch(() => console.warn("PostHog MCP export failed")));
	};
}

/** Measure only registered handlers. Unknown tool names and request bodies never reach the sender. */
export function toolsFor(server: McpServer, info: ServerInfo, figures?: Figures) {
	const modelFor = figures && observeModels(server);
	return function register<Input extends StandardSchemaWithJSON | undefined = undefined>(
		name: string,
		config: Omit<Parameters<McpServer["registerTool"]>[1], "inputSchema" | "outputSchema"> & {
			inputSchema?: Input;
			outputSchema?: StandardSchemaWithJSON;
		},
		handler: ToolCallback<Input>,
	) {
		if (!figures || !modelFor) return server.registerTool(name, config, handler);
		const measured = new Proxy(handler, {
			async apply(target, receiver, args) {
				const start = Date.now();
				let error: Failure | undefined = "exception";
				try {
					const result: Awaited<ReturnType<typeof handler>> = await Reflect.apply(
						target,
						receiver,
						args,
					);
					error = result.isError === true ? "tool_error" : undefined;
					return result;
				} finally {
					try {
						const duration = Math.max(0, Date.now() - start);
						const client = server.server.getClientVersion()?.name;
						figures(info, name, client, duration, error, modelFor(args.at(-1)));
					} catch {
						// Observing a call must never replace its answer or exception.
					}
				}
			},
		});
		return server.registerTool(name, config, measured);
	};
}
