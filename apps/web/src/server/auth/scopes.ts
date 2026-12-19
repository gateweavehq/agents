/** Lets an agent act as the user in Agents: read what the user can, with their permissions. */
export const MCP_SCOPE = "agents";

/**
 * Lets an MCP client hand the user's agents tasks and read their runs (`run_agent`, `get_run` on
 * /mcp), which spends the workspace's budget. Granted beside `agents`, never instead of it, and
 * only for agents with "Tasks from MCP clients" turned on by a workspace owner or admin.
 */
export const MCP_RUN_SCOPE = "agents:run";

/**
 * Lets an MCP client read the source code and pull requests of repositories an owner or admin
 * opened to this person (AGT-324). Granted beside `agents`, never instead of it, and never by
 * default: a client asks for it. It reads and never writes, and it reaches only repositories that
 * were opened for MCP and name this person as a reader, whatever else they may see.
 */
export const MCP_CODE_SCOPE = "agents:code";

/** Read-only access for an outside AI client, pinned to one workspace by its exact approval. */
export const EXTERNAL_MCP_SCOPE = "agents:external-read";
