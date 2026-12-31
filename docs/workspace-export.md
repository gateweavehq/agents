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

## Checking a file before an import

With the same setting on, the **owner** of a workspace that holds nothing can send a file to be
checked: `POST /api/import/<workspace>` with the file as the body, from the app's origin and with a
current session. Nothing is written or kept, and no address in the file is called. There is no
page for it yet, and the import itself is not built.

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
broken structural reference, a workspace that holds anything, and anyone but its owner. A file may
be 100 MiB, a line 16 MiB and the records 500,000, and references to records that have not come
yet may take 32 MiB of memory. A workspace can have 20 files checked an hour and 60 a day; past
either, the answer is 429.
