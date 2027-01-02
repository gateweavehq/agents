/**
 * What a workspace export takes from the registry (docs/workspace-export.md): each table's columns
 * by name, so that a new column or table is left out until someone decides about it here. The
 * test `export.test.ts` fails for one that is neither allowed nor named as left out.
 */

export interface ExportTable {
	/** The record's `type` in the file. */
	type: string;
	section: string;
	/** Columns that are written, by their name in the database. */
	columns: readonly string[];
	/** Columns that are not, so that leaving one out is a decision. */
	omitted: readonly string[];
	/**
	 * Which rows, as SQL over `?1`, the moment the export began, and `?2`, the person asking.
	 * A row removed after that moment still counts as there.
	 */
	where?: string;
}

const live = (column = "removed_at") => `(${column} IS NULL OR ${column} > ?1)`;
const liveAgents = `SELECT id FROM agents WHERE ${live()}`;
const liveAssets = `SELECT id FROM assets WHERE ${live()}`;
const liveRepositories = `SELECT id FROM repositories WHERE ${live()}`;

/**
 * The conversations the person asking can open (`getConversation` in `conversations.ts`): the
 * ones they started, without those nested turns ran in.
 */
export const OWN_CONVERSATIONS =
	"SELECT id FROM conversations WHERE started_by = ?2 AND root_id IS NULL AND agent_id IN (SELECT id FROM agents)";

function table(
	type: string,
	section: string,
	columns: string,
	omitted = "",
	where?: string,
): ExportTable {
	const list = (names: string) => names.split(" ").filter(Boolean);
	return { type, section, columns: list(columns), omitted: list(omitted), ...(where && { where }) };
}

/** In the order they are written: what a record refers to comes before it. */
export const EXPORT_TABLES: Record<string, ExportTable> = {
	projects: table("project", "projects", "id name description created_at updated_at"),
	repositories: table(
		"repository",
		"repositories",
		"id provider external_id owner name web_url default_branch private checks created_at updated_at",
		"installation_id scanned_commit scanned_at scan_error problems code_readable_at code_readable_by code_readable_installation removed_at",
		live(),
	),
	project_repositories: table(
		"project_repository",
		"projects",
		"project_id repository_id",
		"",
		`repository_id IN (${liveRepositories})`,
	),
	assets: table(
		"asset",
		"library",
		"id repository_id kind key name description path metadata version hash created_at updated_at",
		"removed_at",
		live(),
	),
	asset_versions: table(
		"asset_version",
		"library",
		"asset_id version hash commit files created_at",
		"",
		`asset_id IN (${liveAssets})`,
	),
	blobs: table(
		"blob",
		"library",
		"id size content",
		"",
		`id IN (SELECT json_extract(f.value, '$.blob') FROM asset_versions v, json_each(v.files) f WHERE v.asset_id IN (${liveAssets}))`,
	),
	agents: table(
		"agent",
		"agents",
		"id repository_id runtime key name description model path metadata created_at updated_at",
		"removed_at",
		live(),
	),
	agent_definitions: table(
		"agent_definition",
		"agents",
		"agent_id provider model instructions_asset_id instructions_version env_set_asset_id env_set_version sandbox repository_id engine memory files allowed_targets any_target outside_tasks",
		"",
		`agent_id IN (${liveAgents})`,
	),
	agent_pauses: table(
		"agent_pause",
		"agents",
		"agent_id paused_by paused_at",
		"",
		`agent_id IN (${liveAgents})`,
	),
	agent_assets: table(
		"agent_asset",
		"agents",
		"agent_id asset_id",
		"",
		`agent_id IN (${liveAgents}) AND asset_id IN (${liveAssets})`,
	),
	agent_mcp_servers: table(
		"agent_mcp_server",
		"agents",
		"agent_id asset_id version tools",
		"",
		`agent_id IN (${liveAgents}) AND asset_id IN (${liveAssets})`,
	),
	teams: table("team", "teams", "id name description lead_agent_id created_at updated_at"),
	team_members: table(
		"team_member",
		"teams",
		"team_id kind member_id",
		"",
		`kind <> 'agent' OR member_id IN (${liveAgents})`,
	),
	team_edges: table(
		"team_edge",
		"teams",
		"team_id from_id to_id kind",
		"",
		`from_id NOT IN (SELECT id FROM agents WHERE NOT ${live()}) AND to_id NOT IN (SELECT id FROM agents WHERE NOT ${live()})`,
	),
	setups: table("setup", "setups", "id name description runtimes created_at updated_at"),
	setup_assets: table(
		"setup_asset",
		"setups",
		"setup_id asset_id version",
		"",
		`asset_id IN (${liveAssets})`,
	),
	// `active` is written as false whatever it holds, and no secret, hint of one or next run.
	triggers: table(
		"trigger",
		"triggers",
		"id name prompt agent_id team_id active per_day events label assignee assignee_name per_issue schedule pull_request created_by created_at updated_at",
		"sealed secret_start schedule_error next_run_at mail_ingress form_key",
	),
	conversations: table(
		"conversation",
		"conversations",
		"id agent_id started_by title created_at updated_at team_id case_of replay_of",
		"root_id trigger_id issue press_key",
		`id IN (${OWN_CONVERSATIONS})`,
	),
	runs: table(
		"run",
		"runs",
		"id agent_id conversation_id started_by provider model status error steps input_tokens output_tokens cached_input_tokens cost cost_reported started_at ended_at parent_run_id parent_span_id root_run_id edge depth team_path trigger_id sandbox pull_request check_start case_of replay_of starting_revision",
		"evaluation_setup track_report reserved_cost reserved_seconds",
		`conversation_id IN (${OWN_CONVERSATIONS})`,
	),
	// A run or conversation that is not the person's own is not named.
	memories: table(
		"memory",
		"memories",
		"id text kind scope scope_id author_kind author_id run_id conversation_id origin source_label source_url topic_key supersedes trusted approved_by approved_at edited_by created_at updated_at expires_at forgotten_at",
		"seq forgotten_run_id",
	),
	mcp_checks: table(
		"mcp_check",
		"integrations",
		"asset_id version checked_at ok tools error",
		"",
		`asset_id IN (${liveAssets})`,
	),
	mcp_tool_policy: table("mcp_tool_policy", "integrations", "auto_accept set_by set_at", "id"),
	tool_call_rules: table(
		"tool_call_rule",
		"integrations",
		"id agent_id server_asset_id tool_name effect conditions daily_limit message created_at created_by",
	),
	model_key_caps: table("model_key_cap", "integrations", "daily_cap monthly_cap", "id"),
	gitlab_connections: table(
		"gitlab_connection",
		"integrations",
		"id base_url account created_by created_at",
		"sealed_token token_hint sealed_webhook_secret synced_at sync_error last_delivery_at",
	),
	track_source_destinations: table(
		"track_source",
		"integrations",
		"id track_origin workspace_id workspace_slug workspace_name team_id team_key team_name source_id source_name source_product",
		"sealed_key",
	),
	telemetry: table(
		"telemetry",
		"integrations",
		"endpoint header_names set_by set_at",
		"id sealed_headers last_export_at last_export_ok last_export_error",
	),
};

/** Tables nothing is written from, and why. */
export const LEFT_OUT_TABLES: Record<string, string> = {
	repository_files: "a scan writes it again",
	setup_applications: "history, for a full copy",
	scan_requests: "a queue",
	provider_keys: "managed secrets",
	model_key_cap_alerts: "which emails went out",
	env_secrets: "managed secrets",
	env_secret_generations: "internal to secrets",
	registry_passes: "internal",
	conversations_to_destroy: "a deletion queue",
	tool_calls: "run history, for a full copy",
	tool_call_limit_counters: "today's counts",
	tool_call_limit_uses: "today's counts",
	evaluation_drafts: "saved cases, for a full copy",
	trigger_deliveries: "history, for a full copy",
	mail_ingress_receipts: "replay protection",
	release_receipts: "release pilot state",
	release_transport_ids: "release pilot state",
	release_links: "a delivery queue with secrets' slots",
	devin_watchdog_sessions: "deployment state",
	pull_request_reviews: "history, for a full copy",
	outside_tasks: "history, for a full copy",
	mcp_tool_pins: "trusted again from what a server says",
	mcp_oauth: "sign-ins, which are made again",
	track_connections: "sign-ins under way",
	track_report_outbox: "a delivery queue",
	wiki_generations: "written again from the repository",
	wiki_pages: "written again from the repository",
	code_readers: "access grants, which are given again",
	review_receipts: "webhook receipts",
	check_continuation_opt_ins: "bound to this registry and connection",
	check_receipts: "webhook receipts",
	check_turns: "counts",
	flows: "a pilot that is off, not in the export yet",
	flow_versions: "a pilot that is off, not in the export yet",
	flow_runs: "run history, for a full copy",
	flow_steps: "run history, for a full copy",
	flow_approvals: "run history, for a full copy",
};
