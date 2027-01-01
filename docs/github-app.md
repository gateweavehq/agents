# Connecting GitHub

Gateweave Agents reads the agent configuration in each repository, and applies setups by pull
request, through a GitHub App. Every
server (Gateweave Cloud, staging, your own deployment, your laptop) needs an app of its own,
because the app's URLs point at one server. Without one, everything else works and the
workspace's GitHub settings say that GitHub is not set up.

## What the app asks for

| Permission                   | Access         | Why                                                                  |
| ---------------------------- | -------------- | -------------------------------------------------------------------- |
| Repository → Metadata        | Read           | Required by GitHub. Lists the repositories the app reaches           |
| Repository → Contents        | Read and write | Reads the files that configure agents; commits a setup's to a branch |
| Repository → Pull requests   | Read and write | Opens the pull request that applies a setup, and follows its state   |
| Repository → Commit statuses | Read and write | Writes the trusted check-edit evidence status on the exact head      |
| Repository → Merge queues    | Read           | Receives merge-group webhooks when a repository uses a merge queue   |
| Organization → Members       | Read           | Checks that the person connecting an organization is an admin of it  |

No account permissions. Writing is only ever a new branch named `gateweave/…` and a pull request
from it: the app never writes to a default branch, and a commit changes only the files the setup
writes (see [Applying a setup](#applying-a-setup)). Reviews it posts on pull requests are comments
only, never approvals or requests for changes. It subscribes to four events, **Push** (to
read a default branch again when it changes), **Repository** (renames and default branch changes),
**Pull request** (to follow setups, write evidence statuses and restore draft status for a
reviewed head that Gateweave recorded as missing evidence) and **Merge group** (to write the same
status on the exact commit a merge queue would merge). Draft restoration runs when GitHub delivers
the event. GitHub sends installation events to every app without a subscription.

Continuing a pull request after a failed check is not active: the app asks for no checks permission
or event, and turns are switched off ([architecture](architecture.md#failed-checks)).

An app created before setups could be applied has only read access. Add the write
permissions and the **Pull request** event on its settings page; each account that installed it
then accepts the new permissions on GitHub before setups can be applied there. Reading goes on
working in the meantime. For the required evidence status, also add **Commit statuses: write**,
**Merge queues: read** and the **Merge group** event before requiring the status in a ruleset.
Without Commit statuses, GitHub refuses the status token: the Worker logs that once a day per
installation, with GitHub's answer, and writes no status.

An app created before connecting checked organization admins lacks **Organization → Members:
Read**. Add it on the app's settings page; each organization that installed the app then accepts
it on GitHub. Until it does, connecting that organization again is refused. Installations already
connected stay connected.

## Create the app

Open this link, with `https://HOST` replaced by your server's origin
(`https://agents.example.com`, or `http://localhost:4720` for local development) and
`ORGANIZATION` by the GitHub organization that will own the app. To own it with a personal account instead, start the link
with `https://github.com/settings/apps/new`.

```text
https://github.com/organizations/ORGANIZATION/settings/apps/new?name=Gateweave%20Agents
  &url=https://HOST
  &callback_urls[]=https://HOST/api/github/callback
  &setup_url=https://HOST/api/github/setup
  &setup_on_update=true
  &webhook_active=true
  &webhook_url=https://HOST/api/github/webhooks
  &public=false
  &metadata=read
  &contents=write
  &pull_requests=write
  &statuses=write
  &merge_queues=read
  &members=read
  &events[]=push
  &events[]=repository
  &events[]=pull_request
  &events[]=merge_group
```

The line breaks are for reading; remove them before you open it. GitHub fills in the form from
these parameters
([docs](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-using-url-parameters)).
Then, on the form:

1. **Name.** App names are unique on GitHub. Change it if it is taken.
2. **Webhook secret.** GitHub cannot fill it in from the link. Generate one with
   `openssl rand -hex 32` and paste it in.
3. **Request user authorization (OAuth) during installation** stays off. Turning it on replaces
   the setup URL, and connecting needs that step (see below).
4. **Expire user authorization tokens** stays on. The app never keeps a user token anyway.
5. **Where can this GitHub App be installed?** "Only on this account" suits one organization's
   own server. A server that other accounts connect to, such as Gateweave Cloud, needs "Any
   account" (`public=true` in the link).

Create the app, then on its settings page:

- Note the **App ID** and the **Client ID**.
- Note the **slug**: the last part of the app's public page, `github.com/apps/<slug>`.
- **Generate a new client secret** and copy it.
- **Generate a private key**. GitHub downloads a `.pem` file.

Webhooks cannot reach `localhost`. To try them locally, run a tunnel such as
`cloudflared tunnel --url http://localhost:4720` and use its address as the webhook URL.
Connecting works without them; changes on GitHub then show up only when you connect again.

## Give the server its settings

The server needs all six:

| Setting                     | Value                            |
| --------------------------- | -------------------------------- |
| `GITHUB_APP_ID`             | The App ID                       |
| `GITHUB_APP_SLUG`           | The slug                         |
| `GITHUB_APP_CLIENT_ID`      | The Client ID                    |
| `GITHUB_APP_CLIENT_SECRET`  | The client secret                |
| `GITHUB_APP_PRIVATE_KEY`    | The contents of the `.pem` file  |
| `GITHUB_APP_WEBHOOK_SECRET` | The webhook secret you generated |

Locally, uncomment them in `.dev.vars` and fill them in. Quote the private key across lines, or
put it on one line with each newline written as `\n`.

On Cloudflare, store each as a secret from the repository root, adding `--env staging` (or your
environment) as needed. Wrangler reads the value from standard input, so the key never lands in
your shell history:

```sh
bun run wrangler secret put GITHUB_APP_PRIVATE_KEY < gateweave-agents.private-key.pem
bun run wrangler secret put GITHUB_APP_WEBHOOK_SECRET
```

Then delete the downloaded `.pem`. You can generate a new key on GitHub at any time and revoke
the old one.

## How connecting works

1. A workspace admin chooses **Connect GitHub** in the workspace's settings. The server sends
   them to install the app, with a signed state that names the workspace.
2. GitHub sends them back to the setup URL with the installation's id. Anyone can open that URL
   with any id, so the server does not trust it yet and sends them on to authorize the app.
3. GitHub sends them back to the callback URL with a code. The server trades it for a user
   token, checks that this person controls the installation's account, and only then links it
   to the workspace and lists its repositories. It does not keep the token.

Who may connect an installation:

- **On a personal account**, only that account's owner.
- **On an organization**, only an admin of the organization (an owner, in GitHub's terms).
  Members, billing managers, outside collaborators and people whose invitation is still pending
  are refused, even when they can open some of its repositories. An organization member without
  admin rights can still request the app on GitHub; an admin then installs and connects it.

Every member of the workspace sees the agent configuration found in the repositories the
admin connects, private ones included, whether or not they can open those repositories on
GitHub. Choose the repositories on GitHub with that in mind.

After that, a push to a repository's default branch has the workspace read its agent files
again; only the files the push changed are downloaded.

Commits an agent makes in a sandbox (see
[Pull requests from the sandbox](architecture.md#sandboxes)) are by the app's bot account,
`gateweave-agents[bot]` for an app with that name, for a member of the workspace who asked for
them. A repository with a CLA check can allowlist that bot, since
those commits are the agent's work and not a contributor's.

## Applying a setup

An owner or admin chooses **Apply** on a setup's page and picks a repository. The workspace reads
the repository's default branch at its head and commits the setup's files on top of it, in a
branch of their own, then opens a pull request. Nothing reaches the default branch until someone
merges it.

- **Files the setup does not write are not touched.** A file the setup writes is replaced, except
  the shared MCP configuration (`.mcp.json`, `.cursor/mcp.json`, `.gemini/settings.json`,
  `.codex/config.toml`): there only the setup's servers are merged in, and the rest of the file
  stays as it is. A symbolic link or folder where the setup would write a file is left alone, and
  the pull request says so.
- **Applying again** while the pull request is open gives it a new commit, unless someone else
  pushed to its branch: then it is left alone until it is merged or closed.
- **An apply that failed half way** is taken up again: a setup has one branch name in each
  repository, and a pull request already open from it is used rather than a second one opened. A
  branch of that name holding other work is left alone: with an open pull request the answer says
  to delete or rename it, and without one another name is taken.
- **A pull request's state** (open, merged or closed) comes from the **Pull request** webhook, and
  is checked again on GitHub whenever the setup is applied there, so a missed delivery is caught
  up.
- **After the merge**, the repository's and the setup's pages show drift: whether the repository
  still holds what the setup writes, or someone edited or deleted its files, or the setup has
  moved on since. **Apply again** opens a new pull request.

An installation belongs to one workspace at a time. **Disconnect** forgets it and its
repositories; the app stays installed on GitHub until you uninstall it there, which also
disconnects it. The code is in `apps/web/src/server/github/flow.ts`.
