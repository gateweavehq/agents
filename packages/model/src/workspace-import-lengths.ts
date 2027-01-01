/**
 * How long an id or a name in a workspace export may be: what the form that writes it allows, so
 * that a file made by hand cannot bring in a longer one. Where no form limits a value (a person's
 * or a workspace's name, the audit log's words, a conversation's own ids), the limit is well above
 * what the app writes.
 */
import { MCP_CHECK_LIMITS } from "./inputs";
import { MAX_ASSIGNEE_NAME } from "./triggers";

/** A record the registry made, or a member of Track: a UUID or shorter. */
const ROW = 64;
/** Who did something: a user's or agent's id, or a name. */
const WHO = 200;
/** A project, agent, team or setup, as its form names it. */
const NAME = 100;
/** A library item, or an agent found in a repository. */
const ITEM = 200;
/** A repository's owner, name or branch. */
const REPOSITORY = 255;
/** A library item's key or path, and what the audit log names. */
const KEY = 1200;
/** Messages and traces: their ids come from chat clients and model providers. */
const CONTENT = 512;
/** A variable or header name, as the environment and MCP forms take it. */
export const WORKSPACE_IMPORT_SETTING_NAME = 100;

export const WORKSPACE_IMPORT_LENGTHS: Record<string, Record<string, number>> = {
	person: { userId: ROW, name: 1000, email: 320, role: NAME },
	audit_event: { actorId: WHO, action: NAME, targetType: NAME, targetId: KEY, targetLabel: KEY },
	project: { id: ROW, name: NAME },
	repository: {
		id: ROW,
		externalId: 100,
		owner: REPOSITORY,
		name: REPOSITORY,
		webUrl: 1000,
		defaultBranch: REPOSITORY,
	},
	project_repository: { projectId: ROW, repositoryId: ROW },
	asset: { id: ROW, repositoryId: ROW, name: ITEM, key: KEY, path: KEY },
	asset_version: { assetId: ROW },
	blob: { id: ROW },
	agent: { id: ROW, repositoryId: ROW, name: ITEM, key: KEY, path: KEY, model: ITEM },
	agent_definition: {
		agentId: ROW,
		model: ITEM,
		instructionsAssetId: ROW,
		envSetAssetId: ROW,
		repositoryId: ROW,
		allowedTargets: CONTENT,
	},
	agent_pause: { agentId: ROW, pausedBy: WHO },
	agent_asset: { agentId: ROW, assetId: ROW },
	agent_mcp_server: { agentId: ROW, assetId: ROW, tools: MCP_CHECK_LIMITS.name },
	team: { id: ROW, name: NAME, leadAgentId: ROW },
	team_member: { teamId: ROW, memberId: ROW },
	team_edge: { teamId: ROW, fromId: ROW, toId: ROW },
	setup: { id: ROW, name: NAME },
	setup_asset: { setupId: ROW, assetId: ROW },
	trigger: {
		id: ROW,
		name: 80,
		agentId: ROW,
		teamId: ROW,
		events: NAME,
		label: NAME,
		assignee: ROW,
		assigneeName: MAX_ASSIGNEE_NAME,
		createdBy: WHO,
	},
	conversation: {
		id: ROW,
		agentId: ROW,
		startedBy: WHO,
		teamId: ROW,
		caseOf: ROW,
		replayOf: ROW,
	},
	message: { conversationId: ROW, id: CONTENT, parentId: CONTENT },
	attachment_chunk: { conversationId: ROW, hash: CONTENT },
	trace_run: { conversationId: ROW, id: CONTENT },
	trace_span: { conversationId: ROW, id: CONTENT, runId: CONTENT },
	run: {
		id: ROW,
		agentId: ROW,
		conversationId: ROW,
		startedBy: WHO,
		model: ITEM,
		parentRunId: ROW,
		parentSpanId: CONTENT,
		rootRunId: ROW,
		teamPath: ROW,
		triggerId: ROW,
		caseOf: ROW,
		replayOf: ROW,
	},
	memory: {
		id: ROW,
		scopeId: WHO,
		authorId: WHO,
		runId: ROW,
		conversationId: ROW,
		supersedes: ROW,
		approvedBy: WHO,
		editedBy: WHO,
	},
	mcp_check: { assetId: ROW },
	mcp_tool_policy: { setBy: WHO },
	tool_call_rule: {
		id: ROW,
		agentId: ROW,
		serverAssetId: ROW,
		toolName: MCP_CHECK_LIMITS.name,
		createdBy: WHO,
	},
	gitlab_connection: { id: ROW, account: REPOSITORY, createdBy: WHO },
	track_source: {
		id: ROW,
		workspaceId: ROW,
		workspaceSlug: NAME,
		workspaceName: ITEM,
		teamId: ROW,
		teamKey: NAME,
		teamName: ITEM,
		sourceId: ROW,
		sourceName: ITEM,
		sourceProduct: ITEM,
	},
	telemetry: { headerNames: WORKSPACE_IMPORT_SETTING_NAME, setBy: WHO },
};

/** Characters are counted as the forms count them, so that an emoji is one. */
export const longerThan = (value: unknown, max: number) =>
	typeof value === "string" && value.length > max && Array.from(value).length > max;
