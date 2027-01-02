/**
 * The registry of a single workspace. Each workspace is one Durable Object with its own SQLite
 * database, so no table needs a workspace column.
 *
 * Rows found by scanning a repository are soft-removed (`removed_at`) when a later scan no
 * longer finds them, and come back if it finds them again, so history and ids survive.
 */

import {
	AGENT_ENGINES,
	AGENT_RUNTIMES,
	APPLICATION_STATES,
	ASSET_KINDS,
	type DesignatedCheck,
	FLOW_APPROVAL_STATES,
	FLOW_RUN_STATES,
	FLOW_STEP_STATES,
	type FlowDefinition,
	KEYED_PROVIDERS,
	type MailIngressPin,
	type McpTool,
	type McpToolDefinition,
	MEMORY_KINDS,
	MEMORY_ORIGINS,
	MEMORY_SCOPES,
	type Metadata,
	MODEL_PROVIDERS,
	OUTSIDE_TASK_STATUSES,
	PULL_REQUEST_REVIEW_STATUSES,
	RELEASE_SCRIPT_PROVIDER,
	REPOSITORY_PROVIDERS,
	RUN_STATUSES,
	type RunCheckStart,
	type RunPullRequestInput,
	type RunStartingRevision,
	type ScanProblem,
	type SetupRuntime,
	TEAM_EDGE_KINDS,
	TEAM_MEMBER_KINDS,
	TOOL_CALL_STATUSES,
	TOOL_RULE_EFFECTS,
	type ToolRuleCondition,
	TRIGGER_DELIVERY_STATUSES,
	type TrackPendingChoices,
	type TriggerSchedule,
	WIKI_STATUSES,
	type WikiSource,
} from "@gateweave/agents-model";
import { sql } from "drizzle-orm";
import {
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { CheckReceiptReason } from "../check-continuations";

import type { RunEvaluationExpectation } from "../evaluation-expectation";
import type { RunEvaluationSetup } from "../evaluation-setup";
import type { ReviewContinuationClaim } from "../review-continuations";
import type { TrackReport, TrackReservation, TrackRunAssociation } from "../track-reports";

/** One file of an asset version, by its path relative to the asset. */
export interface FileEntry {
	path: string;
	blob: string;
	size: number;
}

export const projects = sqliteTable("projects", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	description: text("description"),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

export const repositories = sqliteTable(
	"repositories",
	{
		id: text("id").primaryKey(),
		provider: text("provider", { enum: REPOSITORY_PROVIDERS }).notNull(),
		externalId: text("external_id").notNull(),
		/** What reaches it: a GitHub App installation, or a GitLab connection's id. */
		installationId: text("installation_id"),
		owner: text("owner").notNull(),
		name: text("name").notNull(),
		/** Its page on a GitLab, which may be self-managed. Null on GitHub. */
		webUrl: text("web_url"),
		defaultBranch: text("default_branch").notNull(),
		private: integer("private", { mode: "boolean" }).notNull(),
		scannedCommit: text("scanned_commit"),
		scannedAt: integer("scanned_at"),
		scanError: text("scan_error"),
		problems: text("problems", { mode: "json" })
			.$type<ScanProblem[]>()
			.notNull()
			.default(sql`'[]'`),
		/**
		 * The commands `open_pull_request` runs on an agent's work before it pushes it, in
		 * order. Only an owner or admin sets them: a scan of the repository never does.
		 */
		checks: text("checks", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
		/**
		 * When someone with sharing authority opened the repository's code to MCP readers, and who.
		 * Null while it is closed, which it is until opened and again whenever the connection stops
		 * reaching it (`code-readers.ts`).
		 */
		codeReadableAt: integer("code_readable_at"),
		codeReadableBy: text("code_readable_by"),
		/**
		 * The installation whose linker opened it. A read needs it to be the one reaching the
		 * repository now, so the opener's authority is always checked on the installation they
		 * linked, never on one the repository moved to.
		 */
		codeReadableInstallation: text("code_readable_installation"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		/** Set when the connection no longer reaches it. What it held is kept for when it returns. */
		removedAt: integer("removed_at"),
	},
	(table) => [
		uniqueIndex("repositories_external_idx").on(table.provider, table.externalId),
		index("repositories_installation_idx").on(table.installationId),
	],
);

/**
 * The files the last scan of a repository read: every file an adapter wants, which includes
 * every file a setup writes. Drift compares them with what a setup wrote there.
 */
export const repositoryFiles = sqliteTable(
	"repository_files",
	{
		repositoryId: text("repository_id")
			.notNull()
			.references(() => repositories.id),
		path: text("path").notNull(),
		blob: text("blob").notNull(),
		size: integer("size").notNull(),
		/** A symlink's blob holds the path it points to. */
		symlink: integer("symlink", { mode: "boolean" }).notNull(),
	},
	(table) => [primaryKey({ columns: [table.repositoryId, table.path] })],
);

export const projectRepositories = sqliteTable(
	"project_repositories",
	{
		projectId: text("project_id")
			.notNull()
			.references(() => projects.id),
		repositoryId: text("repository_id")
			.notNull()
			.references(() => repositories.id),
	},
	(table) => [
		primaryKey({ columns: [table.projectId, table.repositoryId] }),
		index("project_repositories_repository_idx").on(table.repositoryId),
	],
);

export const agents = sqliteTable(
	"agents",
	{
		id: text("id").primaryKey(),
		/** Null for an agent defined in the app. */
		repositoryId: text("repository_id").references(() => repositories.id),
		runtime: text("runtime", { enum: AGENT_RUNTIMES }).notNull(),
		key: text("key").notNull(),
		name: text("name").notNull(),
		description: text("description"),
		model: text("model"),
		path: text("path"),
		metadata: text("metadata", { mode: "json" }).$type<Metadata>().notNull().default(sql`'{}'`),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		removedAt: integer("removed_at"),
	},
	(table) => [
		uniqueIndex("agents_repository_key_idx").on(table.repositoryId, table.runtime, table.key),
	],
);

export const agentPauses = sqliteTable("agent_pauses", {
	agentId: text("agent_id")
		.primaryKey()
		.references(() => agents.id, { onDelete: "cascade" }),
	by: text("paused_by").notNull(),
	at: integer("paused_at").notNull(),
});

export const assets = sqliteTable(
	"assets",
	{
		id: text("id").primaryKey(),
		/** Null for an asset in the library. */
		repositoryId: text("repository_id").references(() => repositories.id),
		kind: text("kind", { enum: ASSET_KINDS }).notNull(),
		key: text("key").notNull(),
		name: text("name").notNull(),
		description: text("description"),
		path: text("path"),
		/** Read from the current files, like the name and description, so not versioned. */
		metadata: text("metadata", { mode: "json" }).$type<Metadata>().notNull().default(sql`'{}'`),
		/** The current version, and its hash, copied here so drift is one indexed lookup. */
		version: integer("version").notNull(),
		hash: text("hash").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		removedAt: integer("removed_at"),
	},
	(table) => [
		uniqueIndex("assets_repository_key_idx").on(table.repositoryId, table.key),
		// The index above treats every NULL repository as different, so the library needs its own.
		uniqueIndex("assets_library_key_idx")
			.on(table.key)
			.where(sql`repository_id is null and removed_at is null`),
		index("assets_hash_idx").on(table.hash),
	],
);

/** Every content an asset has had. A new version is added only when the hash changes. */
export const assetVersions = sqliteTable(
	"asset_versions",
	{
		assetId: text("asset_id")
			.notNull()
			.references(() => assets.id),
		version: integer("version").notNull(),
		hash: text("hash").notNull(),
		commit: text("commit"),
		files: text("files", { mode: "json" }).$type<FileEntry[]>().notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.assetId, table.version] })],
);

/**
 * File contents by Git blob id, so a file shared by many repositories or versions is stored
 * once. `content` is null for binary files and files over the size the registry keeps.
 */
export const blobs = sqliteTable("blobs", {
	id: text("id").primaryKey(),
	size: integer("size").notNull(),
	content: text("content"),
});

export const agentAssets = sqliteTable(
	"agent_assets",
	{
		agentId: text("agent_id")
			.notNull()
			.references(() => agents.id),
		assetId: text("asset_id")
			.notNull()
			.references(() => assets.id),
	},
	(table) => [
		primaryKey({ columns: [table.agentId, table.assetId] }),
		index("agent_assets_asset_idx").on(table.assetId),
	],
);

/**
 * How an agent run by Gateweave works. Its row in `agents` has the `gateweave` runtime, no
 * repository, and its own id as its key; its instructions are pinned like a setup's assets.
 */
export const agentDefinitions = sqliteTable(
	"agent_definitions",
	{
		agentId: text("agent_id")
			.primaryKey()
			.references(() => agents.id),
		provider: text("provider", { enum: MODEL_PROVIDERS }).notNull(),
		model: text("model").notNull(),
		instructionsAssetId: text("instructions_asset_id").references(() => assets.id),
		instructionsVersion: integer("instructions_version"),
		/** The environment set (an `env-set` library asset) it runs with, pinned like instructions. */
		envSetAssetId: text("env_set_asset_id").references(() => assets.id),
		envSetVersion: integer("env_set_version"),
		/** Whether its turns have a sandbox to run commands and edit files in. */
		sandbox: integer("sandbox", { mode: "boolean" }).notNull().default(false),
		/** The repository its sandbox checks out, or its turns' files are read from. */
		repositoryId: text("repository_id").references(() => repositories.id),
		/** What takes its turns: Gateweave's own loop, or Claude Code in the sandbox. */
		engine: text("engine", { enum: AGENT_ENGINES }).notNull().default("gateweave"),
		/** Whether its turns have the memory tools (`../memory.ts`). Off unless someone turns it on. */
		memory: integer("memory", { mode: "boolean" }).notNull().default(false),
		/**
		 * Whether its turns work on the repository's files without a sandbox. Never with
		 * `sandbox`, and only with a repository, which `../definitions.ts` holds on every save.
		 */
		files: integer("files", { mode: "boolean" }).notNull().default(false),
		allowedTargets: text("allowed_targets", { mode: "json" })
			.$type<string[]>()
			.notNull()
			.default([]),
		anyTarget: integer("any_target", { mode: "boolean" }).notNull().default(false),
		/**
		 * Whether an MCP client may hand it tasks from outside the app: `run_agent` and
		 * `get_run` on /mcp, which spend the workspace's budget. Off unless someone turns it on.
		 */
		outsideTasks: integer("outside_tasks", { mode: "boolean" }).notNull().default(false),
	},
	(table) => [
		index("agent_definitions_instructions_idx").on(table.instructionsAssetId),
		index("agent_definitions_env_set_idx").on(table.envSetAssetId),
		index("agent_definitions_repository_idx").on(table.repositoryId),
	],
);

/**
 * The MCP servers (`mcp-server` library assets) an agent run by Gateweave uses, each pinned to a
 * version like its instructions. The agent reads them through `agent_assets` too.
 */
export const agentMcpServers = sqliteTable(
	"agent_mcp_servers",
	{
		agentId: text("agent_id")
			.notNull()
			.references(() => agents.id),
		assetId: text("asset_id")
			.notNull()
			.references(() => assets.id),
		version: integer("version").notNull(),
		/** The tools the agent may use, by the server's names; null is all of them. */
		tools: text("tools", { mode: "json" }).$type<string[]>(),
	},
	(table) => [
		primaryKey({ columns: [table.agentId, table.assetId] }),
		index("agent_mcp_servers_asset_idx").on(table.assetId),
	],
);

/**
 * The last check of each MCP server in the library: when, against which version, whether it
 * worked, the tools it listed and why not, in the app's words. Never a header value or anything
 * the server said.
 */
export const mcpChecks = sqliteTable("mcp_checks", {
	assetId: text("asset_id")
		.primaryKey()
		.references(() => assets.id),
	version: integer("version").notNull(),
	checkedAt: integer("checked_at").notNull(),
	ok: integer("ok", { mode: "boolean" }).notNull(),
	tools: text("tools", { mode: "json" }).$type<McpTool[]>().notNull(),
	error: text("error"),
});

/**
 * The tool definitions trusted for one version of a library MCP server. A successful observation
 * makes the first pin automatically; later additions and changes wait in `pending_tools` until an
 * owner or admin accepts them, unless the workspace auto-accepts them. The full canonical schemas
 * are here so the difference can be shown; turns receive only their digests.
 */
export const mcpToolPins = sqliteTable(
	"mcp_tool_pins",
	{
		assetId: text("asset_id")
			.notNull()
			.references(() => assets.id),
		version: integer("version").notNull(),
		tools: text("tools", { mode: "json" }).$type<McpToolDefinition[]>().notNull(),
		acceptedAt: integer("accepted_at").notNull(),
		/** The user id of whoever accepted them; null for automatic acceptance. */
		acceptedBy: text("accepted_by"),
		pendingTools: text("pending_tools", { mode: "json" }).$type<McpToolDefinition[]>(),
		pendingAt: integer("pending_at"),
	},
	(table) => [primaryKey({ columns: [table.assetId, table.version] })],
);

/** The workspace's policy for changed MCP tool definitions: one row, or none for the default. */
export const mcpToolPolicy = sqliteTable("mcp_tool_policy", {
	id: integer("id").primaryKey(),
	autoAccept: integer("auto_accept", { mode: "boolean" }).notNull(),
	setBy: text("set_by").notNull(),
	setAt: integer("set_at").notNull(),
});

/** Teams of agents run by Gateweave, which can nest (see `teams.ts`). */
export const teams = sqliteTable("teams", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	description: text("description"),
	/** One of its agent members: the one a chat with the team talks to. */
	leadAgentId: text("lead_agent_id")
		.notNull()
		.references(() => agents.id),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

/** Who is in each team: an agent or another team, by id. Ids are UUIDs, so the two never clash. */
export const teamMembers = sqliteTable(
	"team_members",
	{
		teamId: text("team_id")
			.notNull()
			.references(() => teams.id),
		kind: text("kind", { enum: TEAM_MEMBER_KINDS }).notNull(),
		memberId: text("member_id").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.teamId, table.memberId] }),
		index("team_members_member_idx").on(table.memberId),
	],
);

/** Who may reach whom in each team, between the ids of two of its members. */
export const teamEdges = sqliteTable(
	"team_edges",
	{
		teamId: text("team_id")
			.notNull()
			.references(() => teams.id),
		fromId: text("from_id").notNull(),
		toId: text("to_id").notNull(),
		kind: text("kind", { enum: TEAM_EDGE_KINDS }).notNull(),
	},
	(table) => [primaryKey({ columns: [table.teamId, table.fromId, table.toId, table.kind] })],
);

export const setups = sqliteTable("setups", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	description: text("description"),
	runtimes: text("runtimes", { mode: "json" }).$type<SetupRuntime[]>().notNull(),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

/**
 * A setup's library assets, each pinned to a version. A pin moves only when someone moves it, so
 * a new version in the library never changes what a setup writes by itself.
 */
export const setupAssets = sqliteTable(
	"setup_assets",
	{
		setupId: text("setup_id")
			.notNull()
			.references(() => setups.id),
		assetId: text("asset_id")
			.notNull()
			.references(() => assets.id),
		version: integer("version").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.setupId, table.assetId] }),
		index("setup_assets_asset_idx").on(table.assetId),
	],
);

/**
 * Each pull request that applies a setup to a repository. Its state follows GitHub's
 * `pull_request` webhooks, and is checked again whenever the setup is applied there.
 */
export const setupApplications = sqliteTable(
	"setup_applications",
	{
		id: text("id").primaryKey(),
		setupId: text("setup_id")
			.notNull()
			.references(() => setups.id),
		repositoryId: text("repository_id")
			.notNull()
			.references(() => repositories.id),
		pins: text("pins", { mode: "json" }).$type<{ assetId: string; version: number }[]>().notNull(),
		files: text("files", { mode: "json" }).$type<{ path: string; blob: string }[]>().notNull(),
		branch: text("branch").notNull(),
		commit: text("commit").notNull(),
		pullNumber: integer("pull_number").notNull(),
		pullUrl: text("pull_url").notNull(),
		state: text("state", { enum: APPLICATION_STATES }).notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		index("setup_applications_setup_idx").on(table.setupId),
		index("setup_applications_pull_idx").on(table.repositoryId, table.pullNumber),
	],
);

/**
 * Repositories waiting for a scan, which the Durable Object's alarm works through. A repository
 * has one request at most; asking again while it waits moves it to the front.
 */
export const scanRequests = sqliteTable(
	"scan_requests",
	{
		repositoryId: text("repository_id")
			.primaryKey()
			.references(() => repositories.id),
		requestedAt: integer("requested_at").notNull(),
		/** Failed tries so far. The request is dropped after the last one. */
		attempts: integer("attempts").notNull().default(0),
		/** When the next try may start. */
		notBefore: integer("not_before").notNull(),
		/** Read the repository even if its head has not moved, as "Scan now" asks. */
		force: integer("force", { mode: "boolean" }).notNull().default(false),
	},
	(table) => [index("scan_requests_not_before_idx").on(table.notBefore)],
);

/**
 * The workspace's key for each model provider, encrypted (see `secrets.ts`). Only the runtime and
 * the key check ever decrypt it; the app sees `hint`.
 */
export const providerKeys = sqliteTable("provider_keys", {
	provider: text("provider", { enum: KEYED_PROVIDERS }).primaryKey(),
	sealed: text("sealed").notNull(),
	hint: text("hint").notNull(),
	addedBy: text("added_by").notNull(),
	addedAt: integer("added_at").notNull(),
	/** The last check: when, whether it worked, why not, and how many models it listed. */
	checkedAt: integer("checked_at"),
	checkOk: integer("check_ok", { mode: "boolean" }),
	checkMessage: text("check_message"),
	checkModels: integer("check_models"),
});

/** The workspace's one pair of caps on model use with its own provider keys. */
export const modelKeyCaps = sqliteTable("model_key_caps", {
	id: text("id").primaryKey(),
	/** Daily and monthly caps in US dollars, as typed; empty is none, a non-number none at all. */
	dailyCap: text("daily_cap"),
	monthlyCap: text("monthly_cap"),
});

/** The model-key cap threshold emails already sent for a UTC day or month. */
export const modelKeyCapAlerts = sqliteTable(
	"model_key_cap_alerts",
	{
		kind: text("kind", { enum: ["day", "month"] }).notNull(),
		period: text("period").notNull(),
		share: integer("share").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.kind, table.period, table.share] })],
);

/**
 * The values of environment sets' secrets, encrypted (see `secrets.ts`). They belong to the set,
 * not to one of its versions, so moving a pin keeps them. Only the runtime decrypts one; the app
 * sees which names have a value.
 */
export const envSecrets = sqliteTable(
	"env_secrets",
	{
		assetId: text("asset_id")
			.notNull()
			.references(() => assets.id),
		name: text("name").notNull(),
		sealed: text("sealed").notNull(),
		setBy: text("set_by").notNull(),
		setAt: integer("set_at").notNull(),
		/**
		 * The origin of the MCP server this value was first sent to in a header, and the only one it
		 * is sent to after. Null until then; entering the value again clears it.
		 */
		sentTo: text("sent_to"),
		/**
		 * The origins of the servers that named this value when the registry first tied stored values
		 * to one origin, when they disagreed, so it was left unbound for an admin to look at.
		 * Null otherwise; cleared when the value is tied or entered again.
		 */
		contested: text("contested", { mode: "json" }).$type<string[]>(),
	},
	(table) => [primaryKey({ columns: [table.assetId, table.name] })],
);

/** An opaque generation survives deletion, so absence after a remove differs from prior absence. */
export const envSecretGenerations = sqliteTable(
	"env_secret_generations",
	{
		assetId: text("asset_id")
			.notNull()
			.references(() => assets.id),
		name: text("name").notNull(),
		generation: text("generation").notNull(),
	},
	(table) => [primaryKey({ columns: [table.assetId, table.name] })],
);

/**
 * One-time passes over a workspace's own data that a SQL migration cannot express, by name, with
 * when each ran and whether it failed, so each runs once (see `passes.ts`).
 */
export const registryPasses = sqliteTable("registry_passes", {
	name: text("name").primaryKey(),
	ranAt: integer("ran_at").notNull(),
	/** Why it failed, when it did. A failed pass is not tried again; its work stays undone. */
	failure: text("failure"),
});

/**
 * Conversations with agents run by Gateweave, each private to the member who started it. The
 * messages live in the conversation's own Durable Object; this is the index pages list them from.
 */
export const conversations = sqliteTable(
	"conversations",
	{
		id: text("id").primaryKey(),
		agentId: text("agent_id")
			.notNull()
			.references(() => agents.id),
		/** The user id of the member who started it. */
		startedBy: text("started_by").notNull(),
		title: text("title"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		/**
		 * The team it is with, whose lead answers each turn. No foreign key: a deleted team leaves
		 * its conversations to be read.
		 */
		teamId: text("team_id"),
		/**
		 * For a turn a team's agent took over an edge, in a conversation of its own: the
		 * conversation the person started, which it goes with. Such conversations are not listed.
		 */
		rootId: text("root_id"),
		/** The trigger whose delivery started it; `started_by` names the trigger then. */
		triggerId: text("trigger_id"),
		/**
		 * For a per-issue trigger's conversation, the Gateweave Track issue it is about, as
		 * `<workspace id>:<issue id>` (`issueOfEvent`): later events about it continue it.
		 */
		issue: text("issue"),
		/** The saved case this is a run of: it publishes nothing and takes one message. */
		caseOf: text("case_of"),
		/** The run this conversation replays from one of its steps; null for any other. */
		replayOf: text("replay_of"),
		/** The key of the press that opened it for a replay or a case run, so a repeat finds it. */
		pressKey: text("press_key"),
	},
	(table) => [
		uniqueIndex("conversations_press_idx").on(table.startedBy, table.pressKey),
		index("conversations_started_by_idx").on(table.startedBy, table.updatedAt),
		index("conversations_agent_idx").on(table.agentId),
		index("conversations_root_idx").on(table.rootId),
		index("conversations_trigger_issue_idx").on(table.triggerId, table.issue),
	],
);

/**
 * Conversations whose rows have gone and whose Durable Objects have not yet, after the person who
 * started them deleted their account. Each holds what they wrote and nothing else knows it exists,
 * so a row goes only once its object has (`forget.ts`).
 */
export const conversationsToDestroy = sqliteTable(
	"conversations_to_destroy",
	{
		id: text("id").primaryKey(),
		/** When the alarm may try it: at once for a new one, later after each failure. */
		nextAttemptAt: integer("next_attempt_at").notNull(),
		failures: integer("failures").notNull().default(0),
	},
	(table) => [index("conversations_to_destroy_next_idx").on(table.nextAttemptAt)],
);

/**
 * Each turn of a conversation, summed up for the Runs page and the Overview. A run outlives its
 * conversation (`conversation_id` is cleared), so usage stays counted; its trace does not.
 */
export const runs = sqliteTable(
	"runs",
	{
		id: text("id").primaryKey(),
		agentId: text("agent_id")
			.notNull()
			.references(() => agents.id),
		conversationId: text("conversation_id"),
		/** The user id of the member whose message started it. */
		startedBy: text("started_by").notNull(),
		provider: text("provider", { enum: [...MODEL_PROVIDERS, RELEASE_SCRIPT_PROVIDER] }).notNull(),
		model: text("model").notNull(),
		status: text("status", { enum: RUN_STATUSES }).notNull(),
		error: text("error"),
		steps: integer("steps").notNull().default(0),
		inputTokens: integer("input_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
		/** Estimated cost in millionths of a dollar; null when the model has no prices. */
		cost: integer("cost"),
		/** Whether `cost` came from the run's report rather than its reservation. */
		costReported: integer("cost_reported", { mode: "boolean" }).notNull().default(false),
		startedAt: integer("started_at").notNull(),
		endedAt: integer("ended_at"),
		/** For a run another run called over a team's edge: that run, and its span for the call. */
		parentRunId: text("parent_run_id"),
		parentSpanId: text("parent_span_id"),
		/** The run of the person's message that led to this one. */
		rootRunId: text("root_run_id"),
		edge: text("edge", { enum: TEAM_EDGE_KINDS }),
		depth: integer("depth").notNull().default(0),
		/** The teams from the one the person talks to down to the one the agent acts in. */
		teamPath: text("team_path", { mode: "json" }).$type<string[]>(),
		/** The trigger whose delivery started it. No foreign key: runs outlive their trigger. */
		triggerId: text("trigger_id"),
		/** Whether the turn had its conversation's sandbox, which counts against the workspace's. */
		sandbox: integer("sandbox", { mode: "boolean" }).notNull().default(false),
		/** The pull request the run opened or pushed to from its sandbox. */
		pullRequest: text("pull_request", { mode: "json" }).$type<RunPullRequestInput>(),
		/** The failed check that started it (AGT-221): kept here, since receipts are removed. */
		checkStart: text("check_start", { mode: "json" }).$type<RunCheckStart>(),
		/** The saved case this is a run of: it publishes nothing and takes one message. */
		caseOf: text("case_of"),
		/** The run this one replays from one of its steps; null for any other. */
		replayOf: text("replay_of"),
		/** A trusted initial checkout receipt, when this run has one. */
		startingRevision: text("starting_revision", { mode: "json" }).$type<RunStartingRevision>(),
		/** Private evidence captured when an evaluation candidate was admitted. */
		evaluationSetup: text("evaluation_setup", { mode: "json" }).$type<RunEvaluationSetup>(),
		/** The approved Track issue and report timing captured when the webhook run began. */
		trackReport: text("track_report", { mode: "json" }).$type<TrackRunAssociation>(),
		/**
		 * The cost in millionths of a dollar the run reserved as it began: while it runs, a cap
		 * counts this instead of what the run has spent so far. Null for a run from before
		 * reservations, which a cap counts only once it ends.
		 */
		reservedCost: integer("reserved_cost"),
		/** The sandbox seconds the run reserved as it began, counted like `reservedCost`. */
		reservedSeconds: integer("reserved_seconds"),
	},
	(table) => [
		index("runs_started_at_idx").on(table.startedAt),
		index("runs_running_started_at_idx").on(table.startedAt).where(sql`status = 'running'`),
		index("runs_started_by_idx").on(table.startedBy, table.startedAt),
		index("runs_conversation_idx").on(table.conversationId),
		index("runs_parent_idx").on(table.parentRunId),
		index("runs_root_idx").on(table.rootRunId),
		index("runs_replay_idx").on(table.replayOf),
	],
);

/**
 * Metadata of each MCP gateway call in a finished run. Unlike the private trace in the
 * conversation, this ledger outlives the conversation, as run usage does; unlike the trace, it
 * never carries arguments, results or error text.
 */
export const toolCalls = sqliteTable(
	"tool_calls",
	{
		/** The trace span's id, so a retried report is idempotent. */
		id: text("id").primaryKey(),
		runId: text("run_id")
			.notNull()
			.references(() => runs.id, { onDelete: "cascade" }),
		server: text("server").notNull(),
		tool: text("tool").notNull(),
		step: integer("step").notNull(),
		status: text("status", { enum: TOOL_CALL_STATUSES }).notNull(),
		startedAt: integer("started_at").notNull(),
		endedAt: integer("ended_at"),
		inputBytes: integer("input_bytes").notNull(),
		outputBytes: integer("output_bytes"),
		/** The rule that decided the call's outcome, when one did; never its conditions. */
		ruleId: text("rule_id"),
		ruleEffect: text("rule_effect").$type<"refuse" | "allow" | "limit">(),
	},
	(table) => [
		index("tool_calls_started_at_idx").on(table.startedAt, table.id),
		index("tool_calls_run_idx").on(table.runId),
		index("tool_calls_server_tool_idx").on(table.server, table.tool, table.startedAt),
	],
);

/**
 * A workspace's rules on MCP tool calls (`../tool-rules.ts`). A null scope column means "every":
 * a rule with all three null applies to every call. The scope columns are plain text on purpose:
 * a rule survives the removal of its agent, server or tool and is then inert, which the interface
 * marks, rather than vanishing with the row it scoped to. Conditions never leave the registry
 * towards members; the ledger and audit carry only the rule's id and effect.
 */
export const toolCallRules = sqliteTable("tool_call_rules", {
	id: text("id").primaryKey(),
	agentId: text("agent_id"),
	serverAssetId: text("server_asset_id"),
	toolName: text("tool_name"),
	effect: text("effect", { enum: TOOL_RULE_EFFECTS }).notNull(),
	conditions: text("conditions", { mode: "json" }).$type<ToolRuleCondition[]>().notNull(),
	/** The calls a day a `limit` rule lets each agent make; null on every other rule. */
	dailyLimit: integer("daily_limit"),
	message: text("message").notNull(),
	createdAt: integer("created_at").notNull(),
	createdBy: text("created_by").notNull(),
});

/** How many calls each agent has made under a limit rule on one UTC day. */
export const toolCallLimitCounters = sqliteTable(
	"tool_call_limit_counters",
	{
		ruleId: text("rule_id").notNull(),
		agentId: text("agent_id").notNull(),
		day: text("day").notNull(),
		used: integer("used").notNull(),
	},
	(table) => [primaryKey({ columns: [table.ruleId, table.agentId, table.day] })],
);

/** Which calls were already counted, so that asking about one again counts nothing. */
export const toolCallLimitUses = sqliteTable(
	"tool_call_limit_uses",
	{
		spanId: text("span_id").notNull(),
		ruleId: text("rule_id").notNull(),
		runId: text("run_id").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.spanId, table.ruleId] }),
		index("tool_call_limit_uses_created_at_idx").on(table.createdAt),
	],
);

export const evaluationDrafts = sqliteTable("evaluation_drafts", {
	runId: text("run_id")
		.primaryKey()
		.notNull()
		.references(() => runs.id, { onDelete: "cascade" }),
	createdAt: integer("created_at").notNull(),
	editRevision: text("edit_revision"),
	expectation: text("expectation", { mode: "json" }).$type<RunEvaluationExpectation>(),
	/** What the case is run again with, written by an owner or admin. Null until they write it. */
	message: text("message"),
});

/**
 * Inbound webhooks that start a run of an agent or a team (`../triggers.ts`). The secret is sealed
 * (see `secrets.ts`) and opened only to check a delivery's signature.
 */
export const triggers = sqliteTable(
	"triggers",
	{
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		prompt: text("prompt").notNull(),
		/** The agent it starts, or null when it starts a team. */
		agentId: text("agent_id").references(() => agents.id),
		/** The team whose lead it starts; its triggers go when the team is deleted. */
		teamId: text("team_id"),
		sealed: text("sealed").notNull(),
		secretStart: text("secret_start").notNull(),
		active: integer("active", { mode: "boolean" }).notNull(),
		perDay: integer("per_day").notNull(),
		/** The event types it starts runs for; null is every event. */
		events: text("events", { mode: "json" }).$type<string[]>(),
		/** The issue label it starts runs for; null is no label filter. */
		label: text("label"),
		/** The Gateweave Track member whose issues it starts runs for; null is no assignee filter. */
		assignee: text("assignee"),
		/** What Track calls that member, to show; null when nothing has named them yet. */
		assigneeName: text("assignee_name"),
		/** Whether an event about an issue continues the conversation it keeps for that issue. */
		perIssue: integer("per_issue", { mode: "boolean" }).notNull().default(false),
		/** When it starts runs on its own; null for a trigger that starts on webhooks. */
		schedule: text("schedule", { mode: "json" }).$type<TriggerSchedule>(),
		/** Why the last scheduled run could not be admitted; null once one was. */
		scheduleError: text("schedule_error"),
		/** When its schedule starts the next run, while it is active: the alarm wakes for it. */
		nextRunAt: integer("next_run_at"),
		/** Whether it starts a review of each pull request an agent's run opened, as the run ends. */
		pullRequest: integer("pull_request", { mode: "boolean" }).notNull().default(false),
		mailIngress: text("mail_ingress", { mode: "json" }).$type<MailIngressPin>(),
		createdBy: text("created_by").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		/** The key of the filled form that made it, so the same form sent again makes no second one. */
		formKey: text("form_key"),
	},
	(table) => [
		uniqueIndex("triggers_form_idx").on(table.createdBy, table.formKey),
		index("triggers_agent_idx").on(table.agentId),
		index("triggers_team_idx").on(table.teamId),
		index("triggers_next_run_idx").on(table.nextRunAt),
	],
);

/**
 * What came to each trigger, by the sender's `webhook-id`: a retry of one event finds its row, and
 * the runs started in the last minute and day are counted from here.
 */
export const triggerDeliveries = sqliteTable(
	"trigger_deliveries",
	{
		triggerId: text("trigger_id")
			.notNull()
			.references(() => triggers.id),
		id: text("id").notNull(),
		status: text("status", { enum: TRIGGER_DELIVERY_STATUSES }).notNull(),
		event: text("event"),
		conversationId: text("conversation_id"),
		runId: text("run_id"),
		error: text("error"),
		receivedAt: integer("received_at").notNull(),
		/** Changes on every admission, so a late start cannot settle a newer one. */
		attemptId: text("attempt_id"),
		trackReport: text("track_report", { mode: "json" }).$type<TrackReservation>(),
	},
	(table) => [
		primaryKey({ columns: [table.triggerId, table.id] }),
		index("trigger_deliveries_received_idx").on(table.triggerId, table.receivedAt),
		index("trigger_deliveries_conversation_idx").on(table.conversationId),
	],
);

/** Mail's admitted identities outlive trigger and run deletion for the replay window. */
export const mailIngressReceipts = sqliteTable(
	"mail_ingress_receipts",
	{
		id: text("id").primaryKey(),
		attemptId: text("attempt_id"),
		runId: text("run_id"),
		expiresAt: integer("expires_at").notNull(),
	},
	(table) => [index("mail_ingress_receipts_expiry_idx").on(table.expiresAt)],
);

/** Permanent pilot release identity and its first accepted execution context. */
export const releaseReceipts = sqliteTable(
	"release_receipts",
	{
		repository: text("repository").notNull(),
		version: text("version").notNull(),
		triggerId: text("trigger_id").notNull(),
		deliveryId: text("delivery_id").notNull(),
		sourceDigest: text("source_digest").notNull(),
		flowRevision: text("flow_revision").notNull(),
		text: text("text").notNull(),
		/**
		 * The accepted direct turn only: destination, prompt, root configuration and opaque
		 * generations of referenced environment secrets. Callable team edges are refused; this
		 * receipt does not freeze any delegate's runtime configuration.
		 */
		execution: text("execution", { mode: "json" }).$type<{
			agentId: string;
			target: string;
			prompt: string;
			definition: string;
			scripted?: true;
		}>(),
		runId: text("run_id"),
	},
	(table) => [primaryKey({ columns: [table.repository, table.version] })],
);

/** Every signed transport ID seen by the pilot, even when another ID owns its release. */
export const releaseTransportIds = sqliteTable("release_transport_ids", {
	triggerId: text("trigger_id").notNull(),
	id: text("id").primaryKey(),
	repository: text("repository").notNull(),
	version: text("version").notNull(),
});

/** Delivery state for a committed release receipt, copied with the rest of the workspace. */
export const releaseLinks = sqliteTable("release_links", {
	releaseKey: text("release_key").primaryKey(),
	workspaceId: text("workspace_id").notNull(),
	triggerId: text("trigger_id").notNull(),
	deliveryId: text("delivery_id").notNull(),
	version: text("version").notNull(),
	sourceId: text("source_id").notNull(),
	secretSlot: text("secret_slot", { enum: ["a", "b"] }).notNull(),
	body: text("body").notNull(),
	nextAt: integer("next_at"),
	attemptId: text("attempt_id"),
	attempts: integer("attempts").notNull().default(0),
	acknowledgedAt: integer("acknowledged_at"),
	lastOutcome: text("last_outcome"),
});

/**
 * Observe-only state of the two pinned Devin workers. The session ids stay in the private
 * deployment configuration; this row has only the opaque local binding id and handoff evidence.
 */
export const devinWatchdogSessions = sqliteTable("devin_watchdog_sessions", {
	bindingId: text("binding_id").primaryKey(),
	state: text("state", {
		enum: [
			"pending",
			"working",
			"blocked",
			"waiting_no_ready",
			"waiting",
			"terminal",
			"unknown",
			"unavailable",
		],
	}).notNull(),
	handoffKey: text("handoff_key"),
	evidenceId: text("evidence_id"),
	episodeKey: text("episode_key"),
	messageCursor: text("message_cursor"),
	messageScanComplete: integer("message_scan_complete", { mode: "boolean" })
		.notNull()
		.default(false),
	scanHandoffKey: text("scan_handoff_key"),
	scanEvidenceId: text("scan_evidence_id"),
	scanRevokedEvidenceId: text("scan_revoked_evidence_id"),
	nextPollAt: integer("next_poll_at"),
	leaseId: text("lease_id"),
	attempts: integer("attempts").notNull().default(0),
	lastObservedAt: integer("last_observed_at"),
	lastPollAt: integer("last_poll_at"),
	lastPollOutcome: text("last_poll_outcome", {
		enum: ["observed", "degraded", "retry_scheduled"],
	}),
	lastError: text("last_error"),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
});

/**
 * The review of one head of a pull request an agent opened, one row for each repository, pull
 * request and head in the workspace, made for one of its `pull_request` triggers
 * (`../pull-request-reviews.ts`). The findings' text stays in the review conversation, as the
 * result of `submit_review`: a row holds counts only.
 */
export const pullRequestReviews = sqliteTable(
	"pull_request_reviews",
	{
		/**
		 * The trigger the review was made for, chosen when the head was first seen. Null once that
		 * trigger was deleted while the review was running or over: the row stays, so the head is not
		 * reviewed again by the trigger that replaced it. A queued review moves to another trigger.
		 */
		triggerId: text("trigger_id"),
		/** The delivery's id: `review:<repository id>:<number>:<head>`, unique in the workspace. */
		id: text("id").primaryKey(),
		repositoryId: text("repository_id").notNull(),
		/** `owner/name`, as the run recorded it. */
		repository: text("repository").notNull(),
		number: integer("number").notNull(),
		head: text("head").notNull(),
		/** The run of the review itself, once it began. */
		runId: text("run_id"),
		/** The run that left the head. */
		sourceRunId: text("source_run_id").notNull(),
		conversationId: text("conversation_id"),
		status: text("status", { enum: PULL_REQUEST_REVIEW_STATUSES }).notNull(),
		reason: text("reason"),
		draft: integer("draft", { mode: "boolean" }).notNull().default(false),
		draftReason: text("draft_reason"),
		found: integer("found"),
		shown: integer("shown"),
		proven: integer("proven"),
		/** How many times a refusal for want of a sandbox sent it back to the queue. */
		retries: integer("retries").notNull().default(0),
		/** When a queued review is admitted next; null once it is not queued. */
		nextAttemptAt: integer("next_attempt_at"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		index("pull_request_reviews_trigger_idx").on(table.triggerId),
		index("pull_request_reviews_due_idx").on(table.status, table.nextAttemptAt),
		index("pull_request_reviews_run_idx").on(table.runId),
		index("pull_request_reviews_conversation_idx").on(table.conversationId),
	],
);
export type PullRequestReviewRow = typeof pullRequestReviews.$inferSelect;

/**
 * A task an MCP client handed an agent (`run_agent` on /mcp): admitted like a trigger's
 * delivery, counted in the same limits, and settled when its run begins or cannot.
 */
export const outsideTasks = sqliteTable(
	"outside_tasks",
	{
		agentId: text("agent_id")
			.notNull()
			.references(() => agents.id),
		/** The id the client gave the task, so its retry finds the run; one is made when none. */
		requestId: text("request_id").notNull(),
		status: text("status", { enum: OUTSIDE_TASK_STATUSES }).notNull(),
		conversationId: text("conversation_id"),
		runId: text("run_id"),
		error: text("error"),
		/** The user whose token asked, and the OAuth client it came through ("" when it has none). */
		askedBy: text("asked_by").notNull(),
		askedVia: text("asked_via").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.agentId, table.askedBy, table.askedVia, table.requestId] }),
		index("outside_tasks_created_idx").on(table.agentId, table.createdAt),
		index("outside_tasks_conversation_idx").on(table.conversationId),
	],
);

/**
 * Where the workspace's run traces go over OpenTelemetry: one row, or none when export is off. The
 * headers, which hold an API key, are sealed together as JSON (see `secrets.ts`).
 */
export const telemetry = sqliteTable("telemetry", {
	id: integer("id").primaryKey(),
	endpoint: text("endpoint").notNull(),
	headerNames: text("header_names", { mode: "json" }).$type<string[]>().notNull(),
	sealedHeaders: text("sealed_headers"),
	setBy: text("set_by").notNull(),
	setAt: integer("set_at").notNull(),
	lastExportAt: integer("last_export_at"),
	lastExportOk: integer("last_export_ok", { mode: "boolean" }),
	lastExportError: text("last_export_error"),
});

/**
 * A library MCP server connected for the workspace through OAuth: what `@ai-sdk/mcp`'s
 * OAuth client keeps between the steps of the flow and between turns. The client registration,
 * the PKCE verifier and the tokens are sealed (see `secrets.ts`). The connection is for the URL
 * the server had when it was made, and is not sent anywhere else.
 */
export const mcpOAuth = sqliteTable("mcp_oauth", {
	assetId: text("asset_id").primaryKey(),
	serverUrl: text("server_url").notNull(),
	/** The authorization server, as discovered: not a secret. */
	authorizationServer: text("authorization_server", { mode: "json" }).$type<
		Record<string, unknown>
	>(),
	sealedClient: text("sealed_client"),
	sealedVerifier: text("sealed_verifier"),
	sealedTokens: text("sealed_tokens"),
	/** The flow under way: its state, who started it and until when it may finish. */
	state: text("state"),
	stateBy: text("state_by"),
	stateExpiresAt: integer("state_expires_at"),
	connectedBy: text("connected_by"),
	connectedAt: integer("connected_at"),
});

/**
 * A Track connection under way: what the person chose before the browser left for
 * Track, kept until it comes back. `state` is what Track hands back; the verifier that proves
 * this server started the flow stays sealed here and never leaves it. A row lives until its
 * `expires_at` and is taken, deleted, by the first call that names it.
 */
export const trackConnections = sqliteTable("track_connections", {
	state: text("state").primaryKey(),
	startedBy: text("started_by").notNull(),
	expiresAt: integer("expires_at").notNull(),
	/** The choices validated at the start. */
	choices: text("choices", { mode: "json" }).$type<TrackPendingChoices>().notNull(),
	/** Reserved id of the trigger or the reporting destination. */
	targetId: text("trigger_id").notNull(),
	sealedVerifier: text("sealed_verifier").notNull(),
});

/** Track Sources approved for reporting runs, with the event-writing key sealed. */
export const trackSourceDestinations = sqliteTable(
	"track_source_destinations",
	{
		id: text("id").primaryKey(),
		trackOrigin: text("track_origin").notNull(),
		workspaceId: text("workspace_id").notNull(),
		workspaceSlug: text("workspace_slug").notNull(),
		workspaceName: text("workspace_name").notNull(),
		teamId: text("team_id").notNull(),
		teamKey: text("team_key").notNull(),
		teamName: text("team_name").notNull(),
		sourceId: text("source_id").notNull(),
		sourceName: text("source_name").notNull(),
		sourceProduct: text("source_product").notNull(),
		sealedKey: text("sealed_key").notNull(),
	},
	(table) => [
		uniqueIndex("track_source_destinations_team_idx").on(
			table.trackOrigin,
			table.workspaceId,
			table.teamId,
		),
	],
);

/** Undelivered run reports. Deleting a reporting destination also removes its pending reports. */
export const trackReportOutbox = sqliteTable(
	"track_report_outbox",
	{
		id: text("id").primaryKey(),
		destinationId: text("destination_id")
			.notNull()
			.references(() => trackSourceDestinations.id, { onDelete: "cascade" }),
		report: text("report", { mode: "json" }).$type<TrackReport>().notNull(),
		attempts: integer("attempts").notNull(),
		nextAttemptAt: integer("next_attempt_at").notNull(),
		expiresAt: integer("expires_at").notNull(),
		/** Set once it will never be delivered. Such a row is kept, to be shown, and not sent. */
		failedAt: integer("failed_at"),
	},
	(table) => [
		index("track_report_outbox_next_idx").on(table.nextAttemptAt),
		index("track_report_outbox_destination_idx").on(table.destinationId),
	],
);

/**
 * A GitLab reached with an access token. The token and the webhook's secret token are
 * sealed (`secrets.ts`); the token is opened only to read the repositories, and the secret only to
 * check a delivery.
 */
export const gitlabConnections = sqliteTable("gitlab_connections", {
	id: text("id").primaryKey(),
	baseUrl: text("base_url").notNull(),
	account: text("account").notNull(),
	sealedToken: text("sealed_token").notNull(),
	tokenHint: text("token_hint").notNull(),
	sealedWebhookSecret: text("sealed_webhook_secret").notNull(),
	createdBy: text("created_by").notNull(),
	createdAt: integer("created_at").notNull(),
	syncedAt: integer("synced_at"),
	syncError: text("sync_error"),
	lastDeliveryAt: integer("last_delivery_at"),
});

/**
 * Each writing of a repository's wiki. The newest that is `ready` is the one people
 * read; finishing one deletes the older ones. At most one per repository is under way
 * (`planning` or `writing`) at a time, which the partial index holds.
 */
export const wikiGenerations = sqliteTable(
	"wiki_generations",
	{
		id: text("id").primaryKey(),
		repositoryId: text("repository_id")
			.notNull()
			.references(() => repositories.id),
		status: text("status", { enum: WIKI_STATUSES }).notNull(),
		/** The commit and tree it reads, from planning on, so every page sees the same code. */
		commit: text("commit"),
		tree: text("tree"),
		steered: integer("steered", { mode: "boolean" }).notNull().default(false),
		steeringProblem: text("steering_problem"),
		/** The repository's notes from `.devin/wiki.json`, given to every page's writer. */
		notes: text("notes", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
		provider: text("provider", { enum: KEYED_PROVIDERS }).notNull(),
		model: text("model").notNull(),
		startedBy: text("started_by").notNull(),
		startedAt: integer("started_at").notNull(),
		/** When it last got further; one that stops for long is taken as failed. */
		heartbeatAt: integer("heartbeat_at").notNull(),
		finishedAt: integer("finished_at"),
		error: text("error"),
		pagesTotal: integer("pages_total").notNull().default(0),
		pagesDone: integer("pages_done").notNull().default(0),
		inputTokens: integer("input_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
		cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
		/** Millionths of a dollar; null once a request's model has no prices. */
		cost: integer("cost").default(0),
	},
	(table) => [
		index("wiki_generations_repository_idx").on(table.repositoryId, table.startedAt),
		uniqueIndex("wiki_generations_underway_idx")
			.on(table.repositoryId)
			.where(sql`${table.status} in ('planning', 'writing')`),
	],
);

/**
 * A wiki's pages, in reading order (`position`). Planning writes them all without a body, with
 * the files their writer reads; writing fills each body in.
 */
export const wikiPages = sqliteTable(
	"wiki_pages",
	{
		generationId: text("generation_id")
			.notNull()
			.references(() => wikiGenerations.id, { onDelete: "cascade" }),
		position: integer("position").notNull(),
		number: text("number").notNull(),
		depth: integer("depth").notNull(),
		title: text("title").notNull(),
		purpose: text("purpose").notNull(),
		notes: text("notes", { mode: "json" }).$type<string[]>().notNull(),
		files: text("files", { mode: "json" }).$type<FileEntry[]>().notNull(),
		/** The files the writer read, with their lines, for checking citations and listing sources. */
		sources: text("sources", { mode: "json" }).$type<WikiSource[]>(),
		body: text("body"),
		writtenAt: integer("written_at"),
	},
	(table) => [
		primaryKey({ columns: [table.generationId, table.position] }),
		uniqueIndex("wiki_pages_number_idx").on(table.generationId, table.number),
	],
);

/**
 * The workspace's memory: short notes its people and agents keep to be recalled later
 * (`../memory.ts`). Each says who or what wrote it and, for an agent, in which run. One an agent
 * wrote about the workspace or a repository, or in a run a person's message did not start, is not
 * `trusted`: no agent recalls it until an owner or admin approves it. An agent's `forget` sets
 * `forgotten_at`; a person's delete removes the row.
 *
 * `seq` is the row's id in the full-text index `memory_search` (migration 0040, written by hand):
 * an INTEGER PRIMARY KEY never changes, unlike the implicit rowid of a table keyed by text, which
 * VACUUM may renumber.
 */
export const memories = sqliteTable(
	"memories",
	{
		seq: integer("seq").primaryKey({ autoIncrement: true }),
		id: text("id").notNull(),
		text: text("text").notNull(),
		kind: text("kind", { enum: MEMORY_KINDS }).notNull(),
		scope: text("scope", { enum: MEMORY_SCOPES }).notNull(),
		/** The agent, repository or person it is about; null for the workspace. No foreign key. */
		scopeId: text("scope_id"),
		authorKind: text("author_kind", { enum: ["person", "agent"] }).notNull(),
		/** A person's user id, or an agent's id. */
		authorId: text("author_id").notNull(),
		/** The run an agent wrote it in, and that run's conversation. Runs outlive both. */
		runId: text("run_id"),
		conversationId: text("conversation_id"),
		/**
		 * What started that run, as it was read when the memory was written: the conversations it is
		 * read from may be gone later. Null for a person's memory.
		 */
		origin: text("origin", { enum: MEMORY_ORIGINS }),
		/** Where a person says it came from: a label, and a link to open. */
		sourceLabel: text("source_label"),
		sourceUrl: text("source_url"),
		/** A stable subject key shared by a replaceable series of notes. */
		topicKey: text("topic_key"),
		/** The memory this one directly replaces. No foreign key: deleted rows leave history. */
		supersedes: text("supersedes"),
		trusted: integer("trusted", { mode: "boolean" }).notNull(),
		/** The owner or admin who approved one that waited. */
		approvedBy: text("approved_by"),
		approvedAt: integer("approved_at"),
		/** The last person to edit it. */
		editedBy: text("edited_by"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		/** When it stops being recalled; null for never. */
		expiresAt: integer("expires_at"),
		forgottenAt: integer("forgotten_at"),
		/** The run whose agent took it back, which a run's limit on forgetting counts. */
		forgottenRunId: text("forgotten_run_id"),
	},
	(table) => [
		uniqueIndex("memories_id_idx").on(table.id),
		index("memories_state_idx").on(table.forgottenAt, table.trusted, table.createdAt),
		index("memories_scope_idx").on(table.scope, table.scopeId),
		index("memories_topic_idx").on(table.scope, table.scopeId, table.topicKey),
		index("memories_supersedes_idx").on(table.supersedes),
		// A run's limits count what it wrote and took back, and an account's deletion finds its runs'.
		index("memories_run_idx").on(table.runId),
		index("memories_forgotten_run_idx").on(table.forgottenRunId),
	],
);

export type ProjectRow = typeof projects.$inferSelect;
export type RepositoryRow = typeof repositories.$inferSelect;
export type GitLabConnectionRow = typeof gitlabConnections.$inferSelect;
export type RepositoryFileRow = typeof repositoryFiles.$inferSelect;
export type AgentRow = typeof agents.$inferSelect;
export type AgentDefinitionRow = typeof agentDefinitions.$inferSelect;
export type AssetRow = typeof assets.$inferSelect;
export type ScanRequestRow = typeof scanRequests.$inferSelect;
export type SetupRow = typeof setups.$inferSelect;
export type SetupApplicationRow = typeof setupApplications.$inferSelect;
export type ProviderKeyRow = typeof providerKeys.$inferSelect;
export type EnvSecretRow = typeof envSecrets.$inferSelect;
export type TeamRow = typeof teams.$inferSelect;
export type TriggerRow = typeof triggers.$inferSelect;
export type TriggerDeliveryRow = typeof triggerDeliveries.$inferSelect;
export type WikiGenerationRow = typeof wikiGenerations.$inferSelect;
export type WikiPageRow = typeof wikiPages.$inferSelect;
export type MemoryRow = typeof memories.$inferSelect;

/**
 * A signed pull_request_review delivery's durable receipt: one row per normalized
 * (provider, repository, pull request, review commit, review) tuple. Intake evidence is
 * immutable. Duplicate deliveries apply once.
 */
export const reviewReceipts = sqliteTable(
	"review_receipts",
	{
		id: text("id").primaryKey(),
		provider: text("provider").notNull(),
		/** The repository's id at the provider, as the delivery names it. */
		repositoryExternalId: text("repository_external_id").notNull(),
		pullNumber: integer("pull_number").notNull(),
		/** The commit the review was submitted on, lowercase hex. */
		reviewCommit: text("review_commit").notNull(),
		/** The review's id at the provider. */
		reviewId: text("review_id").notNull(),
		/** The reviewer's numeric user id at the provider. */
		reviewerId: text("reviewer_id").notNull(),
		receivedAt: integer("received_at").notNull(),
		/**
		 * The installation connection lifetime the receipt was recorded under, as the linking's
		 * nonce named it then. Null on rows from before this evidence existed: unknown, never
		 * guessed.
		 */
		installationConnection: text("installation_connection"),
		/** The workspace repository the binding named at intake, or null when unknown. */
		repositoryId: text("repository_id"),
		/** The signed submission time the provider carried, or null when it carried none. */
		submittedAt: integer("submitted_at"),
		/**
		 * The registry's evidence epoch of the repository's reachability lifetime at intake,
		 * so a remove and re-add can never pass one lifetime's receipt for another's. Null on
		 * rows whose provenance the registry could not confirm, or that predate the evidence.
		 */
		evidenceEpoch: text("evidence_epoch"),
		/** Write-once local admission history, carried with the receipt on workspace moves. */
		admissionClaim: text("admission_claim", { mode: "json" }).$type<ReviewContinuationClaim>(),
	},
	(table) => [
		uniqueIndex("review_receipts_once").on(
			table.provider,
			table.repositoryExternalId,
			table.pullNumber,
			table.reviewCommit,
			table.reviewId,
		),
	],
);

/**
 * Who may read a repository's code over MCP: one row per member or agent an owner or admin
 * named. A new grant gets a new id, so what was handed out under an earlier one ends with it.
 * Rows go when the repository is closed or no longer reached (`code-readers.ts`).
 */
export const codeReaders = sqliteTable(
	"code_readers",
	{
		repositoryId: text("repository_id")
			.notNull()
			.references(() => repositories.id),
		/** `member:<id>` or `agent:<id>`. */
		subject: text("subject").notNull(),
		grantId: text("grant_id").notNull(),
		grantedBy: text("granted_by").notNull(),
		grantedAt: integer("granted_at").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.repositoryId, table.subject] }),
		uniqueIndex("code_readers_grant_idx").on(table.grantId),
		index("code_readers_subject_idx").on(table.subject),
	],
);

/**
 * An admin's standing opt-in to continue a repository's agent pull requests after a failed
 * check (AGT-221). Bound to the registry and the connection it was made on: a repository that is
 * moved or connected again is off until an admin allows it again.
 */
export const checkContinuationOptIns = sqliteTable("check_continuation_opt_ins", {
	repositoryId: text("repository_id").primaryKey(),
	registryId: text("registry_id").notNull(),
	externalId: text("external_id").notNull(),
	installationId: text("installation_id").notNull(),
	connection: text("connection").notNull(),
	epoch: text("epoch").notNull(),
	enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
	checks: text("checks", { mode: "json" }).$type<DesignatedCheck[]>().notNull(),
	maxTurnsPerPr: integer("max_turns_per_pr").notNull().default(3),
	/** New with every change: a queued receipt counts only under the one it was made under. */
	revision: text("revision").notNull(),
	setBy: text("set_by").notNull(),
	setAt: integer("set_at").notNull(),
});

/**
 * One signed, failed check suite on a head an agent's pull request had: written by the webhook,
 * judged by the alarm. Nothing is started from it yet.
 */
export const checkReceipts = sqliteTable(
	"check_receipts",
	{
		id: text("id").primaryKey(),
		repositoryId: text("repository_id").notNull(),
		externalId: text("external_id").notNull(),
		pullNumber: integer("pull_number").notNull(),
		headSha: text("head_sha").notNull(),
		checkSuiteId: text("check_suite_id").notNull(),
		/** Kept to find the delivery on GitHub; it neither dedupes nor authorizes. */
		deliveryId: text("delivery_id"),
		optInRevision: text("opt_in_revision").notNull(),
		status: text("status", { enum: ["queued", "skipped", "started"] }).notNull(),
		/** Why it ended, one of a fixed list. */
		reason: text("reason").$type<CheckReceiptReason>(),
		attempts: integer("attempts").notNull().default(0),
		nextAttemptAt: integer("next_attempt_at").notNull(),
		receivedAt: integer("received_at").notNull(),
		settledAt: integer("settled_at"),
		/** The turn it started; written in the same transaction as the run. */
		runId: text("run_id"),
		/** Names the latest fresh read that cleared it: only that one's turn may begin. */
		attemptId: text("attempt_id"),
		clearedAt: integer("cleared_at"),
		/** The names of the failed checks that read cleared, for the run it starts. */
		checkNames: text("check_names", { mode: "json" }).$type<string[]>(),
	},
	(table) => [
		uniqueIndex("check_receipts_once").on(
			table.externalId,
			table.pullNumber,
			table.headSha,
			table.checkSuiteId,
		),
		index("check_receipts_due_idx").on(table.status, table.nextAttemptAt),
	],
);

/**
 * How many turns failed checks have started on each pull request: the cap's count. It is kept
 * apart from the receipts, which the cleanup removes.
 */
export const checkTurns = sqliteTable(
	"check_turns",
	{
		externalId: text("external_id").notNull(),
		pullNumber: integer("pull_number").notNull(),
		turns: integer("turns").notNull(),
	},
	(table) => [primaryKey({ columns: [table.externalId, table.pullNumber] })],
);

export const flows = sqliteTable("flows", {
	id: text("id").primaryKey(),
	name: text("name").notNull(),
	enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
	/** The latest of its versions. */
	version: integer("version").notNull(),
	createdBy: text("created_by").notNull(),
	createdAt: integer("created_at").notNull(),
	updatedAt: integer("updated_at").notNull(),
	/** The sealed secret its webhook deliveries are signed with; none until one is made. */
	webhookSealed: text("webhook_sealed"),
	/** When a flow that is on and scheduled starts next. */
	nextRunAt: integer("next_run_at"),
	/** Set on a flow someone deleted: the row stays for the runs it had, and for nothing else. */
	deletedAt: integer("deleted_at"),
});

/** A flow's definitions. A saved one never changes (a trigger in its migration refuses it). */
export const flowVersions = sqliteTable(
	"flow_versions",
	{
		flowId: text("flow_id")
			.notNull()
			.references(() => flows.id),
		version: integer("version").notNull(),
		definition: text("definition", { mode: "json" }).$type<FlowDefinition>().notNull(),
		createdBy: text("created_by").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.flowId, table.version] })],
);

export const flowRuns = sqliteTable(
	"flow_runs",
	{
		id: text("id").primaryKey(),
		flowId: text("flow_id")
			.notNull()
			.references(() => flows.id),
		version: integer("version").notNull(),
		state: text("state", { enum: FLOW_RUN_STATES }).notNull(),
		startedBy: text("started_by").notNull(),
		/** The same key starts one run of a flow. */
		startKey: text("start_key"),
		input: text("input").notNull(),
		startedAt: integer("started_at").notNull(),
		endedAt: integer("ended_at"),
	},
	(table) => [
		uniqueIndex("flow_runs_key_idx").on(table.flowId, table.startKey),
		index("flow_runs_flow_idx").on(table.flowId, table.startedAt),
	],
);

export const flowSteps = sqliteTable(
	"flow_steps",
	{
		runId: text("run_id")
			.notNull()
			.references(() => flowRuns.id),
		position: integer("position").notNull(),
		stepId: text("step_id").notNull(),
		state: text("state", { enum: FLOW_STEP_STATES }).notNull(),
		startedAt: integer("started_at"),
		endedAt: integer("ended_at"),
		result: text("result"),
		error: text("error"),
	},
	(table) => [primaryKey({ columns: [table.runId, table.stepId] })],
);

/** The answers flow runs wait for, one a step. */
export const flowApprovals = sqliteTable(
	"flow_approvals",
	{
		runId: text("run_id")
			.notNull()
			.references(() => flowRuns.id),
		stepId: text("step_id").notNull(),
		action: text("action").notNull(),
		digest: text("digest").notNull(),
		approver: text("approver", { enum: ["admin", "member"] }).notNull(),
		state: text("state", { enum: FLOW_APPROVAL_STATES }).notNull(),
		expiresAt: integer("expires_at").notNull(),
		decidedBy: text("decided_by"),
		decidedAt: integer("decided_at"),
	},
	(table) => [primaryKey({ columns: [table.runId, table.stepId] })],
);
