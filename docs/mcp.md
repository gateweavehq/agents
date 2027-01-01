# MCP reference

`/mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server, so AI agents can
work with Gateweave Agents as the person who connected them. This page says how to connect one and
lists the tools it gets. How the server is built is in
[AI agents (MCP)](architecture.md#ai-agents-mcp).

This is the other direction from the library's "MCP servers", where Agents' own agents reach other
servers.

## How to connect

### The MCP URL

| Where              | URL                                                                        |
| ------------------ | -------------------------------------------------------------------------- |
| Gateweave Cloud    | `https://agents.gateweave.com/mcp`                                         |
| A self-hosted copy | `/mcp` on the address people use, such as `https://agents.example.com/mcp` |

Gateweave Cloud takes new accounts by invitation for now, with a waitlist at
[gateweave.com/waitlist](https://gateweave.com/waitlist). The address works for an account that
already exists.

On a self-hosted copy, `/mcp` exists only when `BETTER_AUTH_URL` is set to the address people use,
without the `/mcp` path (such as `https://agents.example.com`), because a token must name one
canonical URL. Without it `/mcp` answers `404`. See
[self-hosting](self-hosting.md).

### Sign-in and scopes

The client signs in with OAuth: Agents is the authorization server. The client registers itself,
sends the person to authorize with PKCE, and they approve it on the consent screen, which names
the app, says where the grant will go, and is never skipped. Session cookies are never accepted
at `/mcp`.

| Scope         | What it lets the client do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agents`      | Read: see the names of the workspaces the person belongs to and read their repositories' wikis, which may describe private code. It cannot change anything.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `agents:run`  | Run: give the person's agents tasks and read their runs. Starting a task needs the agent's "Tasks from MCP clients" setting to be on, which a workspace owner or admin can turn on, and those tasks spend the workspace's budget. Reading a run needs only workspace membership: a member reads their own runs, an owner or admin reads every one. Granted beside `agents`, never instead of it.                                                                                                                                                                   |
| `agents:code` | Code: read the source code and pull requests of repositories an owner or admin opened for MCP and named the person a reader of (AGT-324). It reads and never writes, it reaches no other repository, and a client gets it only by asking: it is never a default. Granted beside `agents`, never instead of it. Its tools are off unless the deployment turns them on: `CODE_MCP` offers `list_code_repositories`, `list_tree` and `read_file`, and `CODE_MCP_PULLS`, with `CODE_MCP`, adds `list_pull_requests`, `read_pull_request` and `read_pull_request_diff`. |

A token without `agents:run` is not offered `run_agent` or `get_run` at all.

Code is read by members only. An owner or admin can name an agent a code reader too, but an agent
reads nothing until agent access over MCP is offered: the code tools answer only for the person
the token was approved by.

When the operator endpoint is the only resource, omitting `scope` from the authorization
request defaults to `openid profile email offline_access agents agents:run`. When the external
endpoint is also enabled, clients must specify their scopes. To read code, the client must
explicitly request `agents:code` alongside `agents` and the person must approve it.
Registration alone does not grant access. Refreshing a token cannot add code access.

New authorization codes and refresh-token rows carry the exact approval that authorized them, and
refresh-token rotations keep that lineage. A new token that carries `agents:code` always names it
as `consent_id`, and `/mcp` offers the code tools only to a token that does. For other operator
tokens, exact approval binding is staged only while the external facade is enabled: in that mode a
new operator access token names it too. Either way, `/mcp` accepts a bound token only while that
exact approval still exists for the same person and client and allows the scopes the token
carries. A later approval is another approval and does not adopt
credentials issued under the one it replaced.

Tokens issued before staging do not name an approval. During migration they remain on the older
user/client compatibility check whether or not the external facade is enabled. Production
enforcement of exact binding is not enabled yet.

### Client setup

With Claude Code:

```sh
claude mcp add --transport http gateweave-agents https://agents.gateweave.com/mcp
```

For another client, a generic JSON config:

```json
{
	"mcpServers": {
		"gateweave-agents": {
			"type": "http",
			"url": "https://agents.gateweave.com/mcp"
		}
	}
}
```

Use your own address from the table above on a self-hosted copy. The client finds the
authorization server from the `401` that `/mcp` answers without a token, and asks for the scopes
it wants.

## What an agent can stop and start

An agent may stop things; only a signed-in person starts them again. Resuming a paused agent or
trigger, raising or removing a limit, changing or switching off a rule, and accepting a held tool
definition are done on Agents' own pages by a person with the role for it. No MCP tool does any of
them.

`run_agent` is the one MCP tool here that changes something: it starts a new run, and a paused
agent refuses a new task. Asking again for a task that started before the pause returns that run. No tool here pauses an agent or lowers a limit yet; a person does that too.

## External AI clients (staging only)

`/mcp` is Agents' operator surface: with the `agents` scope it can read what the approved person
can, and with `agents:run` it can start work and spend budget. Agents also has a separate,
narrower façade at `/mcp/external` for outside AI applications. It is a security boundary, not
another alias of the operator server, and it is only served where the deployment sets
`EXTERNAL_MCP` to `1`. Gateweave Cloud staging sets it; production does not while the client
compatibility matrix is unfinished.

The external contract is deliberately small:

- OAuth uses the same issuer, PKCE, dynamic registration, consent and revocation as `/mcp`, but
  requires the `agents:external-read` scope. Before consent, the person chooses exactly one
  workspace on `/oauth/workspace`. The approval, access token, refresh token lineage and every
  call stay pinned to that workspace; choosing another workspace is another approval.
- `tools/list` offers only `list_workspaces` and `get_run`, with typed input and output schemas.
  Task creation, replies, stopping runs, administration, credential, deployment, repository-write
  and raw operator tools are not registered.
- `list_workspaces` returns only the pinned workspace. `get_run` reports status, agent, steps,
  tokens, cost, timing and whether there is an error. The agent's answer and raw error text are
  not exposed. A slug outside the pinned workspace, including another workspace the person belongs
  to, is refused.
- Every accepted tool call is counted per client and person, and a call naming a workspace
  outside the grant is refused and still counts against these limits; refused calls use up the
  caller's allowance for real calls (60 a minute and 1000 a day) and per
  client and workspace (30 a minute and 500 a day) through the durable rate limiter. A call over
  the limit fails with a typed tool error.
- Every accepted tool call writes one `external_mcp_audit` row with a correlation id, user id,
  OAuth client id, consent id, truncated workspace slug, truncated tool name, SHA-256 hash of the
  canonical input, outcome and timestamps. It does not store the input or result payloads. Hidden
  tool names are audited before the MCP server rejects them, after the quota check. Refusal audits
  are limited to one per refusal kind per client, person and workspace a minute; repeated refusals
  only consume the caller's request allowance. Bodies over 1 MiB are refused, and audit rows are deleted after thirty days.
- When the OAuth consent is withdrawn or deleted, the next external call is challenged as invalid
  even before the JWT would expire. Refresh tokens issued under that consent cannot widen beyond
  the same pinned workspace and read-only scope.

Do not point clients at `/mcp/external` in production yet. The first rollout proof is the staging
compatibility matrix: fresh connect, reconnect, refresh, revoke and rollback for each intended
client.

## Recipes

Two tasks, each with the steps, a prompt to paste and what you should see:

- [Find where something is handled, from a repository's wiki](recipes/ask-the-wiki.md)
- [Give an agent a task from your editor and follow its run](recipes/run-from-your-editor.md)

## Tools

The table is generated from the server's own `tools/list`, under both values of whether the token
carries `agents:run`. Do not edit it by hand: a test fails when it differs, and names the command
that rewrites it. In the input column, a name ending in `?` is optional. A tool with no output
schema answers in text.

<!-- mcp-tools:start -->
| Tool                     | What it does                                                                                                                                                                                                                                    | Input                                                                                                  | Output                                                       | Needs                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `list_workspaces`        | Lists the Agents workspaces you belong to.                                                                                                                                                                                                      | none                                                                                                   | `workspaces`                                                 | `agents`                                                                                                               |
| `read_wiki_structure`    | Lists the pages of a repository's wiki, numbered, in one of your workspaces.                                                                                                                                                                    | `repoName`, `workspace?`                                                                               | text                                                         | `agents`                                                                                                               |
| `read_wiki_contents`     | Gives a repository's wiki in one of your workspaces: every page, or the one asked for, each headed by its number, with the source files it was written from and citations of their lines.                                                       | `repoName`, `workspace?`, `page?`                                                                      | text                                                         | `agents`                                                                                                               |
| `ask_wiki_question`      | Finds the pages of a repository's wiki, or of up to 10 repositories' wikis, that bear on a question, and gives them, best first, for you to answer from.                                                                                        | `repoName`, `question`, `workspace?`                                                                   | text                                                         | `agents`                                                                                                               |
| `list_wiki_repos`        | Lists the repositories that have a wiki in your workspaces, or in the one named, with how many pages each has and the commit it was written from.                                                                                               | `workspace?`                                                                                           | text                                                         | `agents`                                                                                                               |
| `run_agent`              | Gives an agent of one of your workspaces a task and starts its run, the way a trigger would.                                                                                                                                                    | `workspace`, `agent`, `task`, `requestId`                                                              | `status`, `runId`, `conversationId`, `retryAfter`, `message` | `agents:run`; the agent's "Tasks from MCP clients" setting turned on                                                   |
| `get_run`                | Reads a run of one of your workspaces: its state, the agent's answer once it has one, its steps and tokens, and its link on the Runs page.                                                                                                      | `workspace`, `runId`                                                                                   | `status`, `message`, `run`                                   | `agents:run`                                                                                                           |
| `list_code_repositories` | List the Gateweave repositories whose code you may read: an owner or admin of your workspace opened each one for MCP and named you as a reader.                                                                                                 | `workspace?`                                                                                           | text                                                         | `agents:code`; the deployment's `CODE_MCP`; an owner or admin opened the repository and named you                      |
| `read_file`              | Read a file from a Gateweave repository you may read, at a branch or tag of that repository.                                                                                                                                                    | `workspace`, `repository`, `path`, `ref?`, `snapshot?`, `expected_commit?`, `start_line?`, `end_line?` | text                                                         | `agents:code`; the deployment's `CODE_MCP`; an owner or admin opened the repository and named you                      |
| `list_tree`              | List one folder of a Gateweave repository you may read, at a branch or tag of that repository or at a snapshot: each entry's name, type and size.                                                                                               | `workspace`, `repository`, `ref?`, `snapshot?`, `path?`                                                | text                                                         | `agents:code`; the deployment's `CODE_MCP`; an owner or admin opened the repository and named you                      |
| `list_pull_requests`     | List the pull requests of a Gateweave repository you may read, newest first, 30 to a page: number, title as data written by its author, author, draft, head and base commits and when it was last updated.                                      | `workspace`, `repository`, `state?`, `cursor?`                                                         | text                                                         | `agents:code`; the deployment's `CODE_MCP` and `CODE_MCP_PULLS`; an owner or admin opened the repository and named you |
| `read_pull_request`      | Read a pull request of a Gateweave repository you may read, at its current head: its state, head, base and merge-base commits, whether it comes from a fork, its title and description as data written by its author, and the files it changes. | `workspace`, `repository`, `number`                                                                    | text                                                         | `agents:code`; the deployment's `CODE_MCP` and `CODE_MCP_PULLS`; an owner or admin opened the repository and named you |
| `read_pull_request_diff` | Read the diff of a Gateweave pull request, at exactly the head and base read_pull_request gave.                                                                                                                                                 | `workspace`, `repository`, `number`, `head_sha`, `base_sha`, `paths?`, `cursor?`                       | text                                                         | `agents:code`; the deployment's `CODE_MCP` and `CODE_MCP_PULLS`; an owner or admin opened the repository and named you |
<!-- mcp-tools:end -->

The code tools hand out two kinds of continuation: a `snapshot`, from `read_pull_request` or
`list_tree`, which `read_file` and `list_tree` take, and a `next_cursor`, from
`read_pull_request_diff` or `list_pull_requests`. Each lasts 15 minutes and is bound to the reader,
the OAuth client and approval, the repository, its installation and the reader's grant, and the
tool it was made for; a diff's cursor also to the pull request, its head and base and the options,
and a list's to its `state`. One that has expired or no longer matches answers
`{"invalid_cursor": true}`, whichever kind it is. For a `snapshot`, ask for a new one:
`read_pull_request` or `list_tree` with a `ref`. `list_tree` given a snapshot hands the same one
back. For a diff cursor, read the pull request again for its current head and base, then start
`read_pull_request_diff` over without a `cursor` and follow the `next_cursor` that answer gives.
`read_pull_request` itself hands out no diff cursor.

`list_pull_requests` gives 30 pull requests a page and follows at most 20 pages; an answer with
more beyond that says `incomplete`. A list that repeats a pull request, as one can when a new one
is opened between two pages, is refused: start again without a `cursor`.

Every call, a continuation's included, also asks whether whoever opened the repository still holds
the sharing authority it was opened with: the repository is reached through the GitHub installation
it was opened under, that installation is still linked to the workspace by the person who opened
it, and they are still an owner or admin there. A linker who changed or is gone refuses it, even if
the person who opened it is still an admin. While these conditions fail, the repository is missing
from `list_code_repositories`, and reads and continuations of it are refused in the same words as a
repository you may not read. If the original link or role comes back, the same sharing works again
without reopening. A real change of installation is different: it clears the sharing, and the
repository has to be opened again under the new installation. To withdraw access for good, close the
repository or revoke the reader.

Where `CODE_MCP` is on, an owner or admin of the workspace sees on a repository's page who read it
over MCP, newest first, 50 at a time: the person, the client, the tool, the pull request and commit,
the size, the outcome and the time. It holds no path and no content. Someone who left the workspace
is still named; once their account is deleted the row says "A former member". A call refused before
it reached a repository the caller may read is not listed. The rows are deleted after 30 days.
