/**
 * Pinned MCP tool definitions. The pinned form is deliberately textual for schemas: both sides
 * canonicalize the JSON they received before storing or comparing it, so formatting and object
 * key order do not look like changes.
 */

/** A tool an MCP server offers, as a check listed it. */
export interface McpTool {
	name: string;
	description: string;
}

/** A tool definition exactly as it is trusted, within the limits the registry accepts. */
export interface McpToolDefinition extends McpTool {
	/** The input schema, canonical JSON. */
	inputSchema: string;
	/** The output schema, canonical JSON; null when the tool has none. */
	outputSchema: string | null;
}

/** The bounded text size of a list, in characters, across names, descriptions and schemas. */
export function mcpToolDefinitionsSize(tools: readonly McpToolDefinition[]): number {
	return tools.reduce(
		(total, tool) =>
			total +
			tool.name.length +
			tool.description.length +
			tool.inputSchema.length +
			(tool.outputSchema?.length ?? 0),
		0,
	);
}

/** The digest of one canonical definition, all a turn needs in order to enforce a pin. */
export interface McpToolPinRef {
	name: string;
	digest: string;
}

/** What a turn knows about the library pin of the server version it uses. */
export interface TurnMcpToolPin {
	assetId: string;
	version: number;
	/** Null before a successful observation has made the first pin. */
	tools: McpToolPinRef[] | null;
}

/** The accepted definitions of one version of a library server, and a later observation waiting. */
export interface McpToolPin {
	version: number;
	tools: McpToolDefinition[];
	acceptedAt: number;
	/** The user id of whoever accepted them; null for the automatic first pin or auto-acceptance. */
	acceptedBy: string | null;
	pending: { tools: McpToolDefinition[]; checkedAt: number } | null;
}

/** The workspace's policy for changed MCP tool definitions. */
export interface McpToolPolicy {
	autoAccept: boolean;
	setBy: string;
	setAt: number;
}

export type McpToolChange =
	| { kind: "added"; name: string; after: McpToolDefinition }
	| { kind: "removed"; name: string; before: McpToolDefinition }
	| {
			kind: "changed";
			name: string;
			before: McpToolDefinition;
			after: McpToolDefinition;
			fields: ("description" | "inputSchema" | "outputSchema")[];
	  };

/** A pin-changing observation for the workspace audit log. */
export interface McpToolPinEvent {
	action: "pinned" | "held" | "accepted" | "autoAccepted";
	assetId: string;
	serverName: string;
	version: number;
	actorId: string | null;
	tools: number;
	added: number;
	changed: number;
	removed: number;
}

/** JSON with object keys sorted recursively, so equal JSON values canonicalize to equal text. */
export function canonicalJson(value: unknown): string {
	const seen = new Set<object>();
	const write = (input: unknown): string => {
		if (input === null) return "null";
		if (typeof input === "string") return JSON.stringify(input);
		if (typeof input === "number") {
			if (!Number.isFinite(input)) throw new TypeError("JSON cannot hold a non-finite number");
			return JSON.stringify(input);
		}
		if (typeof input === "boolean") return input ? "true" : "false";
		if (typeof input !== "object") throw new TypeError("JSON cannot hold this value");
		if (seen.has(input)) throw new TypeError("JSON cannot hold a circular reference");
		seen.add(input);
		try {
			if (Array.isArray(input)) return `[${input.map((entry) => write(entry)).join(",")}]`;
			const entries = Object.entries(input as Record<string, unknown>)
				.filter(([, entry]) => entry !== undefined)
				.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
			return `{${entries
				.map(([key, entry]) => `${JSON.stringify(key)}:${write(entry)}`)
				.join(",")}}`;
		} finally {
			seen.delete(input);
		}
	};
	return write(value);
}

/** The canonical value whose SHA-256 digest a pin carries. */
export function canonicalMcpToolDefinition(tool: McpToolDefinition): string {
	return canonicalJson({
		name: tool.name,
		description: tool.description,
		inputSchema: tool.inputSchema,
		outputSchema: tool.outputSchema,
	});
}

/** The difference between two observations, keyed by tool name. */
export function mcpToolChanges(
	before: readonly McpToolDefinition[],
	after: readonly McpToolDefinition[],
): McpToolChange[] {
	const earlier = new Map(before.map((tool) => [tool.name, tool]));
	const later = new Map(after.map((tool) => [tool.name, tool]));
	const changes: McpToolChange[] = [];
	for (const tool of after) {
		const existing = earlier.get(tool.name);
		if (!existing) {
			changes.push({ kind: "added", name: tool.name, after: tool });
			continue;
		}
		const fields = (["description", "inputSchema", "outputSchema"] as const).filter(
			(field) => existing[field] !== tool[field],
		);
		if (fields.length > 0) {
			changes.push({ kind: "changed", name: tool.name, before: existing, after: tool, fields });
		}
	}
	for (const tool of before) {
		if (!later.has(tool.name)) changes.push({ kind: "removed", name: tool.name, before: tool });
	}
	return changes.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Counts of a difference, for audit details. */
export function mcpToolChangeCounts(changes: readonly McpToolChange[]) {
	return {
		added: changes.filter((change) => change.kind === "added").length,
		changed: changes.filter((change) => change.kind === "changed").length,
		removed: changes.filter((change) => change.kind === "removed").length,
	};
}
