# Workspace export

An owner or admin can download a workspace as one file, from **Settings → Workspace**. The
deployment has to offer it first: set `AGENTS_WORKSPACE_EXPORT` to `1`
([self-hosting](self-hosting.md)). A file can be checked for an import, which
is not made yet ([below](#checking-a-file-before-an-import)).

The file may contain secrets that people typed or pasted into prompts, instructions, scripts,
memory or messages, and it contains personal data. Keep it as you would the workspace.

## The format

JSON Lines in UTF-8, one object per line, no blank lines.

1. The **header**: `format` (`gateweave-agents-workspace-export`), `version`,
   `minImporterVersion`, `requiredFeatures`, `scope`, `exportedAt` and `workspace` (id, slug, name,
   jurisdiction).
2. **Records**: `{ "type": …, "section": …, "data": … }`. A conversation that was deleted while the
   file was being written is `{ "type": "missing", "section": "conversation", "id": … }`.
3. The **manifest**, last: `counts` per section and `sha256` of every byte before its line. A file
   without one, or with another hash, is not whole.

`version` changes only on a breaking change. An importer refuses a file that requires a feature it
does not know, and ignores record types it does not know.

Each field that names another record is `structural` (a broken one means a broken file) or
`historical` (kept as an unresolved marker): `WORKSPACE_EXPORT_REFERENCES` in
`packages/model/src/workspace-export.ts`. User ids are resolved through the `person` records.

## What a configuration export holds

| Section         | Records                                                                                 |
| --------------- | --------------------------------------------------------------------------------------- |
| `people`        | members' ids, names, emails and roles, as a guide: an import adds nobody from it        |
| `audit`         | the workspace's audit log                                                               |
| `projects`      | projects, connected repositories and which belongs where                                |
| `library`       | assets, their versions and files' contents, without removed assets                      |
| `agents`        | agents, definitions, pauses and what they use, without removed agents                   |
| `teams`         | teams, members and edges                                                                |
| `setups`        | setups and their pins                                                                   |
| `triggers`      | every trigger, written as inactive, without its secret                                  |
| `conversations` | **only those the person downloading started**, with messages, files and traces          |
| `runs`          | only the runs of those conversations                                                    |
| `memories`      | the workspace's memory; a run or conversation that is not the person's own is left null |
| `integrations`  | MCP checks and tool rules, spending caps, GitLab, Track and telemetry settings          |

Never written, plain or sealed: provider keys, environment secrets, triggers' signing secrets,
OAuth clients, tokens and verifiers, GitLab tokens, telemetry headers, Track keys, and the hints
shown for any of them. Addresses of GitLab and telemetry endpoints are written without a user part
or query.

Also left out: other members' conversations, wiki pages (written again from the repository),
removed agents and assets, deliveries, reviews, outside tasks, the tool call ledger, saved cases,
code readers, trusted MCP tool definitions and queues. Every column is named in
`packages/registry/src/export-columns.ts`; a new one is left out until it is added there.

A column allowlist cannot find a secret inside text that a person or an agent wrote.

## How it is made

The request is checked for the app's origin, a current session and the owner or admin role, is
limited to 5 downloads an hour and 20 a day per workspace, and is written to the audit log before
the first byte. It is streamed as it is read and no copy is kept. The session and role are checked
again while it runs; if they no longer hold, the file ends without its manifest.

The workspace is not frozen while the file is written. Rows added after it began are left out, and
a row changed or deleted meanwhile is written as it is when its turn comes.

A Worker may make a limited number of requests to Durable Objects for one download, and each
conversation takes at least three, so a person with some thousands of conversations may get a file
that ends early.

## Importing a file

With the same setting on, an **owner or admin** of a workspace that holds nothing can send a file
for a dry run: `POST /api/import/<workspace>` with the file as the body, from the app's origin and with a
current session. Nothing is written or kept, and no address in the file is called. The page for it
is **Settings → Workspace → Import a workspace file**: choose the file, read the dry run, confirm,
and read the result.

The answer is JSON. For a file that can be imported, `report` says:

- `comesIn`, records by type, and `ignored`, records of types this server does not know;
- `unresolved`, historical references that lead to nothing and would be kept as markers, and
  `missingConversations`;
- `people`: how many `person` records stand for a member of this workspace (by a verified address,
  or your own) and how many stay names without rights. A file adds no account, member or
  invitation, and its user ids are not taken over;
- `held`: every agent arrives paused, every trigger inactive, and memories that agents wrote wait
  for a person's yes;
- `toDoAgain`: provider keys and environment sets whose secrets to enter, sign-ins to make,
  repositories to connect and triggers that need a new secret.

Otherwise `problem` has a `code` and a message with the line where it was found, and never the
file's own words. Refused are: no manifest or a wrong hash or count, an unknown version or
required feature, the scope `full`, a record that does not parse, a repeated key or record, a
broken structural reference, a workspace that holds anything, and anyone who is neither an owner nor an
admin. A file may
be 100 MiB, a line 16 MiB and the records 500,000, and references to records that have not come
yet may take 32 MiB of memory. An id or a name longer than the app's own forms take refuses the
whole file (`workspace-import-lengths.ts` in `packages/model`). A workspace can have 20 files checked
an hour and 60 a day; past either, the answer is 429.

### Applying it

The dry run also answers `plan`, `confirm` and `later`. The same file sent again to
`/api/import/<workspace>?confirm=<confirm>` is applied, if neither the file nor what would happen in
the workspace changed; otherwise the answer is 409 and nothing is written.

For now an import takes over **the agents run by Gateweave, their teams, setups, and the library's
instructions, prompts, MCP servers and environment sets**. `later` counts the records of other types
it leaves in the file: triggers, memory, conversations, runs, projects, repositories and the rest.

- It only creates. Ids are new, made from the workspace and the file's ids, so the same file finds
  what it made before (`state: "already"`, records a person removed since included) and makes
  nothing twice.
- Every agent arrives paused and takes no outside tasks. `plan.leftOff` names, for each agent, the
  settings to make again: environment set, MCP servers, repository, who it may hand work to and
  outside tasks.
- Instructions and prompts come with their versions.
- An MCP server comes with its address and with the headers that only name a variable, alone or
  after `Bearer`, `Basic` or `Token`. Any other header is named in `plan.leftOff` and left out, since
  its value may be a secret. It arrives used by no agent and without a sign-in or key, so nothing
  calls it until a person gives it one and adds it to an agent. A server that runs as a local command
  is not imported.
- An environment set comes with its names and no values: each variable is empty and each secret is
  not set. Only its current version is taken. Nothing uses it until a person picks it for an agent.
- A team comes whole or not at all: if an agent or team in it cannot be taken over, it is not
  created.
- A setup is created with the pins that could be taken over, and `plan.leftOff` names the others.
  Nothing is written to a repository.
- Skills and other library items of other kinds are named in `plan.cannot`.
- `plan.cannot` names what is refused and why. A refused record leaves nothing of itself; an agent
  whose instructions cannot be taken over is not created without them.
- An import takes 8 million characters of library files, 2,000 library items, 1,000 agents made in
  the app (with up to 1,000 versions), 500 teams and 500 setups. An agent found in a repository comes
  back with a scan and is not counted. Both settings pages state these limits, and a refusal names
  the one that was passed.
- A file whose last line has no line break after it ended in the middle of a line, as a download
  that stopped does, and the check says so rather than that the line is not JSON.
- An applied import is written to the audit log before anything comes in.
- Nothing of it runs by itself.
