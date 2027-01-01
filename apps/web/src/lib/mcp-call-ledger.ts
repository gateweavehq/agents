/**
 * The cross-run MCP gateway call ledger. It carries timing and byte sizes only — never arguments,
 * results or error text — and follows the Runs page's visibility: owners and admins see the
 * workspace's calls, members the calls of runs they started.
 */
import {
	TOOL_CALL_EXPORT_LIMIT,
	TOOL_CALLS_PER_PAGE,
	type ToolCall,
	toolCallFilter,
} from "@gateweave/agents-model";
import { object } from "@gateweave/agents-model/schema";
import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";
import { workspaceSlug, zodShapedValidator } from "#/lib/validator";

async function viewerOf(slug: string) {
	const { currentMember } = await import("#/server/access");
	const member = await currentMember(slug);
	if (!member) return null;
	const [{ isAdmin }, { registryFor }] = await Promise.all([
		import("#/lib/roles"),
		import("#/server/registry"),
	]);
	return {
		userId: member.user.id,
		everyone: isAdmin(member.membership.role),
		registry: registryFor(member.membership),
	};
}

export const toolCallsInput = object({ slug: workspaceSlug, filter: v.optional(toolCallFilter) });

export const getToolCalls = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(toolCallsInput))
	.handler(
		async ({ data }): Promise<{ calls: ToolCall[]; everyone: boolean; more: boolean } | null> => {
			const viewer = await viewerOf(data.slug);
			if (!viewer) return null;
			const filter = data.filter ?? {};
			const calls = await viewer.registry.listToolCalls({
				startedBy: viewer.everyone ? undefined : viewer.userId,
				filter,
			});
			return { calls, everyone: viewer.everyone, more: calls.length === TOOL_CALLS_PER_PAGE };
		},
	);

export const exportToolCalls = createServerFn({ method: "GET" })
	.validator(zodShapedValidator(toolCallsInput))
	.handler(async ({ data }): Promise<{ csv: string; truncated: boolean } | null> => {
		const viewer = await viewerOf(data.slug);
		if (!viewer) return null;
		const { before: _, ...filter } = data.filter ?? {};
		const calls = await viewer.registry.exportToolCalls({
			startedBy: viewer.everyone ? undefined : viewer.userId,
			filter,
		});
		return { csv: toolCallsCsv(calls), truncated: calls.length === TOOL_CALL_EXPORT_LIMIT };
	});

export function toolCallsCsv(calls: ToolCall[]): string {
	const rows = [
		[
			"started_at",
			"agent",
			"server",
			"tool",
			"status",
			"duration_ms",
			"input_bytes",
			"output_bytes",
			"run_id",
			"step",
		],
		...calls.map((call) => [
			new Date(call.startedAt).toISOString(),
			call.agentName,
			call.server,
			call.tool,
			call.status,
			call.endedAt === null ? "" : String(call.endedAt - call.startedAt),
			String(call.inputBytes),
			call.outputBytes === null ? "" : String(call.outputBytes),
			call.runId,
			String(call.step),
		]),
	];
	// A byte order mark first: without it Excel reads the file as the system's code page, and an
	// agent named "Işık" or "小助手" comes out garbled.
	return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\n")}\n`;
}

function csvCell(value: string): string {
	// A spreadsheet can read a formula marker as a formula even after invisible or separating
	// characters, so classify the first meaningful character before deciding how to quote the cell.
	const safe = /^[\p{C}\p{Z}]*[=+\-@]/u.test(value) ? `'${value}` : value;
	return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
