/**
 * The file a workspace export writes (docs/workspace-export.md): JSON Lines in UTF-8, one object
 * per line. The first line is the header, every later one a record, and the last one the manifest.
 */

export const WORKSPACE_EXPORT_FORMAT = "gateweave-agents-workspace-export";

/** Changes only when a file can no longer be read the way the version before it was. */
export const WORKSPACE_EXPORT_VERSION = 1;

/** The oldest importer that reads what this version writes. */
export const WORKSPACE_EXPORT_MIN_IMPORTER_VERSION = 1;

/** `full`, with every member's conversations, is named by the format and written by nothing. */
export type WorkspaceExportScope = "full" | "configuration";

export interface WorkspaceExportHeader {
	type: "header";
	format: typeof WORKSPACE_EXPORT_FORMAT;
	version: number;
	minImporterVersion: number;
	/** Features an importer must know to read the file; it ignores other record types. */
	requiredFeatures: string[];
	scope: WorkspaceExportScope;
	/** ISO 8601. */
	exportedAt: string;
	workspace: { id: string; slug: string; name: string; jurisdiction: string | null };
}

export interface WorkspaceExportRecord {
	type: string;
	section: string;
	data: Record<string, unknown>;
}

/** A conversation that was listed and then deleted before it was read. */
export interface WorkspaceExportMissing {
	type: "missing";
	section: "conversation";
	id: string;
}

export interface WorkspaceExportManifest {
	type: "manifest";
	/** Records in each section, `missing` ones included. */
	counts: Record<string, number>;
	/** Of every byte before this line, newlines included, in lowercase hex. */
	sha256: string;
}

/**
 * How an importer takes a reference that leads to no record. `structural`: the file is broken.
 * `historical`: it is kept as an unresolved marker. User ids are neither: they are resolved
 * through the `person` records, and never preserved.
 */
export type WorkspaceExportReferenceClass = "structural" | "historical";

/** Every field of a record that names another record, by record type: `[target type, class]`. */
export const WORKSPACE_EXPORT_REFERENCES: Record<
	string,
	Record<string, readonly [string, WorkspaceExportReferenceClass]>
> = {
	project_repository: {
		projectId: ["project", "structural"],
		repositoryId: ["repository", "structural"],
	},
	asset: { repositoryId: ["repository", "historical"] },
	asset_version: { assetId: ["asset", "structural"] },
	agent: { repositoryId: ["repository", "historical"] },
	agent_definition: {
		agentId: ["agent", "structural"],
		instructionsAssetId: ["asset", "historical"],
		envSetAssetId: ["asset", "historical"],
		repositoryId: ["repository", "historical"],
	},
	agent_pause: { agentId: ["agent", "structural"] },
	agent_asset: { agentId: ["agent", "structural"], assetId: ["asset", "structural"] },
	agent_mcp_server: { agentId: ["agent", "structural"], assetId: ["asset", "structural"] },
	mcp_check: { assetId: ["asset", "structural"] },
	team: { leadAgentId: ["agent", "historical"] },
	team_member: { teamId: ["team", "structural"] },
	team_edge: { teamId: ["team", "structural"] },
	setup_asset: { setupId: ["setup", "structural"], assetId: ["asset", "structural"] },
	trigger: { agentId: ["agent", "historical"], teamId: ["team", "historical"] },
	run: {
		agentId: ["agent", "historical"],
		conversationId: ["conversation", "historical"],
		parentRunId: ["run", "historical"],
		rootRunId: ["run", "historical"],
		replayOf: ["run", "historical"],
		caseOf: ["run", "historical"],
		triggerId: ["trigger", "historical"],
	},
	conversation: {
		agentId: ["agent", "historical"],
		teamId: ["team", "historical"],
		replayOf: ["run", "historical"],
		caseOf: ["run", "historical"],
	},
	message: {
		conversationId: ["conversation", "structural"],
		parentId: ["message", "historical"],
	},
	attachment_chunk: { conversationId: ["conversation", "structural"] },
	trace_run: { conversationId: ["conversation", "structural"], id: ["run", "historical"] },
	trace_span: { conversationId: ["conversation", "structural"], runId: ["run", "historical"] },
	memory: {
		runId: ["run", "historical"],
		conversationId: ["conversation", "historical"],
		supersedes: ["memory", "historical"],
	},
};
