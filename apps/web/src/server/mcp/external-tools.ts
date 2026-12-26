/**
 * The tools of the external MCP façade, apart from the request handling in external.ts, so that
 * what they show a client can be read in a test without a Worker.
 */
import { RUN_STATUSES } from "@gateweave/agents-model";
import {
	boolean,
	maxLength,
	minLength,
	number,
	object,
	picklist,
	pipe,
	string,
} from "@gateweave/agents-model/schema";
import { type CallToolResult, McpServer } from "@modelcontextprotocol/server";
import * as v from "valibot";
import { type Figures, toolsFor } from "./figures";
import { mcpSchema } from "./mcp-schema";
import type { AgentsAccess } from "./tools";

export type Observe = (
	name: string,
	input: unknown,
	call: () => Promise<CallToolResult>,
) => Promise<CallToolResult>;

export function createExternalAgentsServer(
	access: AgentsAccess,
	observe: Observe,
	figures?: Figures,
): McpServer {
	const info = { name: "gateweave-agents-external", version: "1.0.0" };
	const server = new McpServer(info);
	const register = toolsFor(server, info, figures);
	register(
		"list_workspaces",
		{
			title: "List the approved workspace",
			description:
				"Lists the one Agents workspace this external grant may read. Use its slug in get_run.",
			outputSchema: mcpSchema(
				v.looseObject({
					workspaces: v.array(v.looseObject({ slug: string(), name: string(), role: string() })),
				}),
				"output",
			),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		() =>
			observe("list_workspaces", {}, async () => {
				const result = { workspaces: await access.workspaces() };
				return {
					content: [{ type: "text", text: JSON.stringify(result) }],
					structuredContent: result,
				};
			}),
	);
	register(
		"get_run",
		{
			title: "Read run status",
			description:
				"Reads the status and operational summary of one run in the approved workspace. The agent's answer and raw error text are not exposed through this read-only external surface.",
			inputSchema: mcpSchema(
				object({
					workspace: pipe(
						string(),
						minLength(1),
						maxLength(100),
						v.description("The approved workspace's slug."),
					),
					runId: pipe(string(), minLength(1), maxLength(64), v.description("The run's id.")),
				}),
				"input",
			),
			outputSchema: mcpSchema(
				v.looseObject({
					status: picklist(["ok", "refused"]),
					message: v.optional(string()),
					run: v.optional(
						v.looseObject({
							runId: string(),
							state: picklist(RUN_STATUSES),
							agent: string(),
							steps: number(),
							inputTokens: number(),
							outputTokens: number(),
							cost: v.nullable(number()),
							startedAt: number(),
							endedAt: v.nullable(number()),
							hasError: boolean(),
							summary: string(),
						}),
					),
				}),
				"output",
			),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		(input) =>
			observe("get_run", input, async () => {
				const result = await access.runOf(input);
				const minimized =
					result.status === "ok" && result.run
						? {
								status: "ok" as const,
								run: {
									runId: result.run.runId,
									state: result.run.state,
									agent: result.run.agent,
									steps: result.run.steps,
									inputTokens: result.run.inputTokens,
									outputTokens: result.run.outputTokens,
									cost: result.run.cost,
									startedAt: result.run.startedAt,
									endedAt: result.run.endedAt,
									hasError: result.run.error !== null,
									summary: `Run ${result.run.runId} is ${result.run.state}; ${result.run.steps} steps, ${result.run.inputTokens} input tokens and ${result.run.outputTokens} output tokens.`,
								},
							}
						: result;
				return {
					content: [{ type: "text", text: JSON.stringify(minimized) }],
					structuredContent: minimized,
					...(result.status === "ok" ? {} : { isError: true }),
				};
			}),
	);
	return server;
}
