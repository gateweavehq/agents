# Self-hosting

Agents runs on your own Cloudflare account as one Worker. It uses:

- a D1 database for accounts and the list of workspaces;
- a Durable Object for each workspace's registry and for each conversation with an agent;
- a Workflow that writes repository wikis, one step per model request;
- if you turn sandboxes on, a container for each conversation whose agent has one.

Agents call models with each workspace's own provider keys, so model usage is billed to the
workspace's accounts with the providers, not to yours. Only Workers AI (optional) and sandboxes
(optional, Workers Paid plan) cost your account more than the Worker itself.

There are two ways to deploy: the button, which also sets up deploys on every push, or the
command line. [From zero to a first pull request](first-pull-request.md) lists every step from
there to an agent that opens a pull request, with what each needs.

## Deploy with the button

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/gateweavehq/agents)

The button copies this repository to your GitHub or GitLab account and connects the copy to
Workers Builds, so every push to its main branch deploys. On the form:

- **Git account** is the first field, the account the copy goes to. If nothing is connected yet,
  connect GitHub or GitLab there.
- **Project name** names the Worker. It answers on `<project name>.<your subdomain>.workers.dev`.
- **D1 database**: choose **+ Create new** and give it a name. The form picks an existing database
  when one in your account has the name in `wrangler.jsonc` (`gateweave-agents`), so check it
  before you deploy.
- **BETTER_AUTH_SECRET** signs sessions. Paste a generated value, such as the output of
  `openssl rand -base64 32`, not something you type: until you set a `SECRETS_KEY` it also
  encrypts what workspaces store, and a server refuses to do that with a secret that is short or
  plainly not random. Keep it secret and keep a copy. Changing it later signs everyone out, and
  on a server without a `SECRETS_KEY` it also makes everything workspaces stored unreadable (see
  [The key that encrypts workspaces' secrets](#the-key-that-encrypts-workspaces-secrets)).
- Leave the build and deploy commands as they are. The deploy command applies the database
  migrations before the new code goes live.

When the build finishes, open the Worker's address, create an account and then a workspace.
Nothing else has to be set first: workspaces can save model keys and secret values at once. For
anything beyond a first try, give the server a `SECRETS_KEY` of its own before they do;
[The key that encrypts workspaces' secrets](#the-key-that-encrypts-workspaces-secrets) says why
and how. The first account runs the server. Until it changes that, anyone who can reach the address can sign up and create
workspaces of their own, and a workspace is only visible to its members. See
[Who may sign up](#who-may-sign-up) to close that.

**Preview builds.** The button turns them on: a push to any other branch builds a Preview with its
own URL. A Preview gets none of the Worker's bindings or secrets, so its address only says that it
is not set up, and it cannot reach your data. To make Previews work, create another D1 database and
apply the migrations to it, name it and the Durable Objects under `previews` in `wrangler.jsonc` as
[Cloudflare's guide](https://developers.cloudflare.com/workers/previews/resources/) shows, and give
them a secret of their own with `bun run wrangler preview base-config secret put BETTER_AUTH_SECRET`.
If you don't need them, untick **Enable Preview builds** on the form, or turn them off later under
Settings › Build › Branch control.

**Dependabot.** The copy brings this repository's `.github/dependabot.yml`, so Dependabot opens a
pull request on it within minutes, and weekly after that. You don't need them: a release brings
updates that were tested together, and what you merge can conflict with the next update. Delete the
file unless you want them, and close what it opened.

## Deploy from the command line

Requirements: Node.js 26 (22+ works) and Bun 1.5. [The quickstart](quickstart.md) walks through
these steps and on to an agent's first answer through Workers AI.

```sh
git clone https://github.com/gateweavehq/agents.git
cd agents
bun install
bun run wrangler login
bun run deploy
```

`bun run wrangler` runs the Wrangler version Agents pins, from the repository root. The Worker and its
database are named `gateweave-agents`, and the Workflow that writes wikis `gateweave-agents-wiki`.
To use other names, change `name`, `database_name` and the Workflow's `name` under `workflows` in
`wrangler.jsonc` before the first deploy. A second deployment on the same account needs all three:
a Workflow's name is unique in the account, so the second deployment cannot use the first one's.

The first deploy does three things:

1. It creates the D1 database, the Durable Object namespaces and the wiki Workflow.
2. It generates `BETTER_AUTH_SECRET`, which is never shown.
3. It applies the migrations.

Every later `bun run deploy` builds, applies new migrations, and only then deploys. Durable
Objects migrate their own storage when each one wakes.

Registry migrations are additive, so rolling code back leaves their columns in place. That is not
always behaviorally neutral. After memory replacement exists, an older version does not understand
the replacement links and can recall both an earlier fact and its replacement. Before rolling back
across that version, delete every note shown as replacing another, newest first, until no
replacement links remain; otherwise keep the newer code running or accept that duplicate recall.
Never drop the added columns or migration rows by hand.

Finish any workspace moves before deploying an update with registry migrations. A registry
that is frozen for a move refuses migration writes until the move ends.

Workspaces can save model keys and secret values at once, encrypted under a key made from
`BETTER_AUTH_SECRET`. That secret was generated and never shown, and Cloudflare does not show a
secret again, so nobody can keep a copy of it: delete or recreate the Worker, and everything
workspaces stored is unreadable for good. For anything beyond a first try, set a key you do hold
a copy of before workspaces save anything:

```sh
openssl rand -base64 32   # keep this value somewhere safe, then give it to the server:
bun run wrangler secret put SECRETS_KEY
```

[The key that encrypts workspaces' secrets](#the-key-that-encrypts-workspaces-secrets) has the
rest.

Open the Worker's address, create an account and then a workspace. The first account runs the
server. Until it changes that, anyone who can reach the address can sign up and create workspaces
of their own, and a workspace is only visible to its members. See
[Who may sign up](#who-may-sign-up) to close that.

## Where the database lives

Every read and write of an account or a session goes to one place, the D1 database's primary, and
D1 puts it close to whoever asked for the database unless told otherwise. That may be far from your
people. Measured from a Worker with the primary in Eastern Europe, one read takes about 20 ms from
Frankfurt, 110 ms from Virginia, 240 ms from Tokyo and 290 ms from Sydney
([how](https://github.com/gateweavehq/track/issues/231#issuecomment-6708513383)).

To choose, make the database yourself before the first deploy, with a location hint (`wnam`, `enam`,
`weur`, `eeur`, `apac` or `oc`):

```sh
bun run wrangler d1 create gateweave-agents --location apac
```

Then pick it instead of **+ Create new** on the button's form, or put its id in `wrangler.jsonc` as
`database_id`.

### Keeping data in one jurisdiction

Cloudflare can keep data inside the EU, the US or FedRAMP data centers. Each part of Agents is set
on its own:

- **The database**: `bun run wrangler d1 create gateweave-agents --jurisdiction eu`, before the first
  deploy, then use it as above. A database's jurisdiction can't change once it exists.
- **Workspaces**: set `DURABLE_OBJECT_JURISDICTION` to `eu`. Each workspace's registry and
  conversations, their sandboxes, the sandbox meter and the rate limits are kept there. New
  workspaces are made there. Ones made before move there in the daily run at 03:29 UTC, three at a
  time, each paused for a few seconds while it is copied; one with a turn under way waits for the
  next day. The old objects seal at once, refuse sockets and writes, and run no alarms. Seven days
  after the move, the daily run erases their data and the old sandbox keys. Unsetting the
  jurisdiction later leaves workspaces where they are and the cleanup still runs. Leave it unset
  in `.dev.vars`: local runtimes have no jurisdictions.
- **Repository wikis**: add `"jurisdiction": "eu"` to the Workflow in `wrangler.jsonc`. A Workflow's
  jurisdiction is fixed when it is made, so an existing one needs a new `name` as well.
- **Sandboxes' containers** follow their Durable Objects, so the setting above covers them too.
  A sandbox's container is started by its Durable Object, and Cloudflare runs such a container
  [where the object runs](https://developers.cloudflare.com/containers/concepts/placement/#jurisdictional-constraints).
  Gateweave Cloud's have run only in EU data centers since its move. The jurisdiction does not
  cover where the container image is stored, and the sandbox's image holds only its code.

If your team works far from the database, the Worker can run near it instead of near each
visitor, so the queries a page makes one after another don't each cross an ocean. Find where the
database answers with `bun run wrangler d1 execute DB --remote --command "select 1" --json`, whose
`served_by_colo` is an airport code, then set `"placement": { "region": "…" }` in
`wrangler.jsonc` to a cloud region near it. Gateweave Cloud's databases answer from Frankfurt, so
it uses `aws:eu-central-1`. Static files are still served from near each visitor. See
[Cloudflare's placement docs](https://developers.cloudflare.com/workers/configuration/placement/).

## Settings

Everything except `BETTER_AUTH_SECRET` is optional. Set them in the Cloudflare dashboard (Workers &
Pages › your Worker › Settings › Variables and Secrets), or from the repository root:

```sh
bun run wrangler secret put BETTER_AUTH_URL
```

Keep tokens, keys and email addresses as secrets. The limits can be plain variables, and both stay
through a deploy, because `wrangler.jsonc` sets `keep_vars`. A server older than v0.13.1 lost its
plain variables on every deploy, and a limit that is not set is no limit, so look through them
after updating.

| Name                                | What it does                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`                | Signs sessions. Required: a generated value of at least 32 characters. Also encrypts workspaces' secrets while `SECRETS_KEY` is unset.                                                                                                                                                                                                                |
| `BETTER_AUTH_URL`                   | The address people use, such as `https://agents.example.com`. Inferred from each request when unset, and then `/mcp` is off.                                                                                                                                                                                                                          |
| `EXTERNAL_MCP`                      | `1` serves the staging-only read-only external MCP façade at `/mcp/external`. Leave it unset in production while the client compatibility matrix is unfinished.                                                                                                                                                                                       |
| `CODE_MCP`                          | `1` offers the tools that read a workspace's code over MCP (`list_code_repositories`, `list_tree`, `read_file`) to tokens with `agents:code`. On a GitHub repository's page, the person who connected its installation opens it under "Readable over MCP" and names its readers.                                                                      |
| `CODE_MCP_PULLS`                    | `1`, together with `CODE_MCP`, adds the pull request tools (`list_pull_requests`, `read_pull_request`, `read_pull_request_diff`). Leave it unset until their own activation checks are done; without `CODE_MCP` it does nothing.                                                                                                                      |
| `CODE_MCP_OWNERS`                   | GitHub accounts, comma-separated, such as `acme,acme-labs`. The initialize result of a client that may read code names them, so its model reads their code with these tools rather than a GitHub connector. Optional.                                                                                                                                 |
| `OAUTH_CIMD`                        | `1` accepts OAuth Client ID Metadata Documents beside dynamic client registration. It needs `BETTER_AUTH_URL`; without one the setting is ignored. Leave it unset in production until the client compatibility matrix verifies CIMD sign-in, refresh, revoke and rollback.                                                                            |
| `SECRETS_KEY`                       | Encrypts what workspaces entrust to the server (32 random bytes, base64). Set it for anything beyond a first try; see [below](#the-key-that-encrypts-workspaces-secrets).                                                                                                                                                                             |
| `SECRETS_FROM_AUTH_SECRET`          | `off` stops the server from encrypting under a key made from `BETTER_AUTH_SECRET`: without a `SECRETS_KEY` it then keeps no secrets at all.                                                                                                                                                                                                           |
| `GITHUB_CLIENT_ID`                  | Turns on "Sign in with GitHub", with `GITHUB_CLIENT_SECRET`.                                                                                                                                                                                                                                                                                          |
| `GITHUB_CLIENT_SECRET`              | The client secret of the same GitHub OAuth app.                                                                                                                                                                                                                                                                                                       |
| `OIDC_ISSUER`                       | Turns on an OpenID Connect provider, with the two below. See [below](#sign-in-through-an-openid-connect-provider).                                                                                                                                                                                                                                    |
| `OIDC_CLIENT_ID`                    | This deployment's client ID at the provider.                                                                                                                                                                                                                                                                                                          |
| `OIDC_CLIENT_SECRET`                | Its client secret there.                                                                                                                                                                                                                                                                                                                              |
| `OIDC_PROVIDER_NAME`                | What the sign-in button calls it. Unset: "single sign-on".                                                                                                                                                                                                                                                                                            |
| `GITHUB_APP_ID`                     | The GitHub App that connects workspaces to repositories: its id. All six are needed; see [github-app.md](github-app.md).                                                                                                                                                                                                                              |
| `GITHUB_APP_SLUG`                   | The app's slug.                                                                                                                                                                                                                                                                                                                                       |
| `GITHUB_APP_CLIENT_ID`              | The app's client id.                                                                                                                                                                                                                                                                                                                                  |
| `GITHUB_APP_CLIENT_SECRET`          | The app's client secret.                                                                                                                                                                                                                                                                                                                              |
| `GITHUB_APP_PRIVATE_KEY`            | The app's private key.                                                                                                                                                                                                                                                                                                                                |
| `GITHUB_APP_WEBHOOK_SECRET`         | The app's webhook secret.                                                                                                                                                                                                                                                                                                                             |     |
| `EMAIL_FROM`                        | Turns on email (invitations, password reset), such as `Gateweave Agents <agents@example.com>`.                                                                                                                                                                                                                                                        |
| `LEGAL_NOTICE_URL`                  | The address of your legal notice. See [below](#your-legal-pages).                                                                                                                                                                                                                                                                                     |
| `PRIVACY_POLICY_URL`                | The address of your privacy policy.                                                                                                                                                                                                                                                                                                                   |
| `TERMS_URL`                         | The address of your terms.                                                                                                                                                                                                                                                                                                                            |
| `SIGN_UP_REQUEST_URL`               | Where "Ask for access" leads while sign-up is by invitation: an https address. See [below](#who-may-sign-up).                                                                                                                                                                                                                                         |
| `AI_GATEWAY_URL`                    | Sends model calls through a Cloudflare AI Gateway: `https://gateway.ai.cloudflare.com/v1/<account>/<gateway>`.                                                                                                                                                                                                                                        |
| `AI_GATEWAY_TOKEN`                  | The gateway's token, when it is authenticated.                                                                                                                                                                                                                                                                                                        |
| `WORKERS_AI_TOKEN`                  | Offers Workers AI models to every workspace, paid by your account. A Cloudflare API token with Workers AI.                                                                                                                                                                                                                                            |
| `CLOUDFLARE_ACCOUNT_ID`             | The account that pays for Workers AI. Taken from `AI_GATEWAY_URL` when unset.                                                                                                                                                                                                                                                                         |
| `WORKERS_AI_WORKSPACES`             | The ids of the workspaces that may use Workers AI, separated by commas; `sandbox` for those `SANDBOX_WORKSPACES` invites. Every workspace when unset.                                                                                                                                                                                                 |
| `WORKERS_AI_DAILY_DOLLARS`          | US dollars each workspace may spend on Workers AI in a day (UTC), at its list prices.                                                                                                                                                                                                                                                                 |
| `SANDBOX_WORKSPACES`                | The ids of the workspaces that may use sandboxes, separated by commas. Every workspace when unset.                                                                                                                                                                                                                                                    |
| `SANDBOX_DAILY_MINUTES`             | Minutes of sandbox time each workspace may use in a day (UTC).                                                                                                                                                                                                                                                                                        |
| `SANDBOX_MONTHLY_MINUTES`           | Minutes of sandbox time each workspace may use in a month (UTC). Unset or empty leaves it unlimited.                                                                                                                                                                                                                                                  |
| `SANDBOX_MONTHLY_BUDGET`            | US dollars the server may spend on sandboxes in a month (UTC).                                                                                                                                                                                                                                                                                        |
| `SANDBOX_ALERT_EMAIL`               | Who hears when sandboxes have spent 80% and then all of the monthly budget. Needs email.                                                                                                                                                                                                                                                              |
| `SANDBOX_IDLE_MINUTES`              | Minutes without a request after which a sandbox stops (5 when unset).                                                                                                                                                                                                                                                                                 |
| `SANDBOX_TURN_COST`                 | US dollars a turn reserves against the workspace's model-key and Workers AI caps. No reservation when unset.                                                                                                                                                                                                                                          |
| `SANDBOX_TURN_SECONDS`              | Seconds a turn reserves at sandbox admission, including projected idle time. No reservation when unset.                                                                                                                                                                                                                                               |
| `TARGET_RULE`                       | `log` (the default) or `enforce` for destinations the agent learned only from outside content. See [below](#tool-destinations).                                                                                                                                                                                                                       |
| `FILES_ONLY_RUNS`                   | `1` lets through turns of agents set to work on a repository's files without a sandbox. Unset everywhere for now.                                                                                                                                                                                                                                     |
| `AGENTS_MAIL_ORIGIN`                | The exact HTTPS origin of the Gateweave Mail deployment whose signed events a drafting agent takes, with no trailing slash. See [below](#email).                                                                                                                                                                                                      |
| `POSTHOG_DISABLED`                  | Set to `1` to pause PostHog AI and MCP exports without removing the settings.                                                                                                                                                                                                                                                                         |
| `AGENTS_WORKSPACE_EXPORT`           | `1` lets owners and admins download their workspace as a file, from its settings ([what it holds](workspace-export.md)). Off when unset, and always off on the public demo.                                                                                                                                                                           |
| `FLOWS`                             | `1` turns on [flows](flows.md), which are not finished. Leave unset.                                                                                                                                                                                                                                                                                  |
| `AGENTS_DEMO`                       | Never for self-hosting. `1` is Gateweave's public demo switch, set by the demo environment.                                                                                                                                                                                                                                                           |
| `AGENTS_RELEASE_PILOT`              | Private synthetic Flows staging pilot only. One JSON scope with `workspaceId`, `triggerId`, repository `gateweave-fixture/mmo-71`, and an exact `flowRevision` (1–128 letters, digits, dots, underscores, colons or hyphens). Leave unset in normal deployments.                                                                                      |
| `AGENTS_RELEASE_PILOT_SCRIPTED`     | Private text-only release script. Set the exact same JSON scope as `AGENTS_RELEASE_PILOT` on Agents staging with demo mode off. Use a fresh signed release tag to enroll the trigger. Removing the setting leaves the enrolled trigger blocked until its exact scope is restored.                                                                     |
| `AGENTS_RELEASE_LINKS`              | Staging-only JSON mapping of two synthetic releases to distinct Track sources and secret slots. See below.                                                                                                                                                                                                                                            |
| `AGENTS_RELEASE_LINK_KEY_A`         | Scoped Track source bearer key for the release mapped to slot `a`. Staging secret.                                                                                                                                                                                                                                                                    |
| `AGENTS_RELEASE_LINK_KEY_B`         | Scoped Track source bearer key for the release mapped to slot `b`. Staging secret.                                                                                                                                                                                                                                                                    |
| `AGENTS_DEVIN_WATCHDOG`             | Private observe-only two-session Devin watchdog pilot JSON, pinning one workspace id, one organization id and exactly two bindings. Session ids stay in this deployment secret, never in the repository. Leave unset in normal deployments.                                                                                                           |
| `AGENTS_DEVIN_WATCHDOG_TOKEN`       | Private bearer token the registry uses only to read the two pinned Devin sessions. The observer never sends messages. Leave unset in normal deployments.                                                                                                                                                                                              |
| `AGENTS_DEVIN_DISPATCHER`           | Draft staging-only dispatcher opt-in JSON naming one workspace and exactly two opaque lane/session handles. It contains no credential. No live admission or billing evidence source is wired yet, so leave unset in normal deployments.                                                                                                               |
| `AGENTS_DEVIN_MESSAGE_SENDER`       | Draft scoped sender JSON for the same organization and exactly the same two session bindings as the watchdog. Session ids stay in this deployment secret. Leave unset in normal deployments.                                                                                                                                                          |
| `AGENTS_DEVIN_MESSAGE_SENDER_TOKEN` | Draft bearer token separate from the observer read token. The dispatcher fails closed without it and never retries uncertain sends. Leave unset in normal deployments.                                                                                                                                                                                |
| `AGENTS_DEVIN_TRACK_HOOK`           | Draft staging-only JSON pinning each dispatcher lane to one Track task, revision and lane registration; the registry reads Track admission for those lanes only. Leave unset in normal deployments.                                                                                                                                                   |
| `AGENTS_DEVIN_TRACK_READ_TOKEN`     | Draft bearer token the registry uses only to read that Track admission. It sends nothing. Leave unset in normal deployments.                                                                                                                                                                                                                          |
| `REVIEW_GATE_UNPASSED`              | `1` closes the pull request review gate on this server: **Review pull requests** is not offered and setting it up is refused, naming this setting. Only the exact value `1` counts; any other value, or none, leaves the recorded gate in charge. It exists so the closed-gate refusal can be tested, and it can never open the gate. Leave it unset. |
| `INVITATION_CONTACT`                | Where a workspace asks for an invitation to Workers AI or sandboxes: an email address or an https URL. Settings > Models links to it. Keep an address as a secret.                                                                                                                                                                                    |
| `DURABLE_OBJECT_JURISDICTION`       | Keeps workspaces in a jurisdiction, such as `eu`. See [above](#keeping-data-in-one-jurisdiction).                                                                                                                                                                                                                                                     |

The ordinary release pilot admits one direct agent turn, or a team lead with no callable edges.
Its permanent receipt pins the accepted route, prompt, root agent configuration, repository,
referenced MCP server identities, OAuth connection identity, and opaque generations of only the
environment secrets those servers reference. The registry checks that context at admission,
preparation, and the final start. A team with callable edges is refused because a delegate's own
runtime configuration is resolved later at dispatch and is outside this receipt's contract.
Ordinary team workflows are unaffected. The receipt contains no credential values or headers.
Agents staging admits a recognized synthetic fixture release only through the verified scripted
scope, including on a trigger that has never received a fixture. The scripted trigger must target
a single Gateweave agent. Teams, sandbox, files, memory, environment sets, and MCP are unsupported.
Use a fresh signed release tag. The scripted pilot refuses every tag previously reserved by the
ordinary pilot, including completed runs.

Before rolling back to a build without scripted releases, stop fixture delivery and pause the
exact enrolled trigger and its target agent. Keep both paused across the rollback. Drain all
accepted fixture deliveries and check that each scripted run has ended. In each fixture
conversation, check for no `running` row in `trace_runs` and no fixture entry in `otel_outbox`.
An older Runtime can close and export an interrupted trace on restart without recognizing its
local-only marker. Roll back only after these checks pass.

#### Committed release links in staging

The optional Agents producer requires the staging origin `https://agents-staging.gateweave.com` in
`BETTER_AUTH_URL`, demo mode off, and the complete `AGENTS_RELEASE_PILOT` scope. The URL accepts the
default port `:443` and a final slash. Supply the origin without credentials, a path, a query, or a
fragment.
Set `AGENTS_RELEASE_LINKS` to a JSON array of exactly two mappings. For example:

```json
[
	{ "tag": "v0.0.0-fixture-a", "sourceId": "track-source-a", "secretSlot": "a" },
	{ "tag": "v0.0.0-fixture-b", "sourceId": "track-source-b", "secretSlot": "b" }
]
```

Use the exact Track `agentsSourceId` for each release. Tags, source IDs and slots must each be
distinct. Tags use the pilot's `v0.0.0-` fixture format. Store the scoped Track bearer keys in
the staging Worker secrets `AGENTS_RELEASE_LINK_KEY_A` and `AGENTS_RELEASE_LINK_KEY_B`. Rotate
each key in its existing slot for the same Track source identity. The Registry pins the
source ID and slot at run commit. A changed mapping suspends that queued link until the original
mapping is restored. Enable the mapping before a fixture's run commits. Previously committed
runs are never backfilled.

Each committed link retries independently against Track staging's
`/api/flows-pilot/ingest`. The Registry requires HTTP 200 with a bounded `{"ok":true}` receipt.
Network failures, invalid receipts, HTTP 404, 408, 429 and 5xx use backoff from five seconds up to
one hour, honoring numeric `Retry-After` within that cap. Missing credentials or a changed
scope are checked again after five minutes. Redirects, conflicts and other non-retryable statuses
leave a terminal unacknowledged record. The Registry logs delivery outcomes and expired lease
recovery using the synthetic release key. The Registry schedules the first alarm in the same
storage turn that commits the run and its link. A sender interrupted during delivery can replay
the same bytes once its 30-second lease expires. The Registry also rebuilds its schedule when it
wakes. A workspace move pauses delivery until the destination starts, and Cloudflare can deliver
alarms late.

The private named entrypoint `ReleaseLinks` offers `acknowledged(workspaceId, releaseKey)` to
an authorized same-account Worker service binding. The key is
`release:gateweave-fixture/mmo-71@<tag>:linkedin`. It returns a boolean for the exact current
workspace, pilot scope and source mapping. The binding is intentionally absent from deployment
configuration.

Leave `AGENTS_DEMO` unset. It turns a deployment into Gateweave's public demo, where anyone gets a
sandbox of made-up data that is deleted after a day, agents answer from a script, and nobody can
sign up or sign in (see "The public demo" in [architecture.md](architecture.md#the-public-demo)).

### The key that encrypts workspaces' secrets

Workspaces entrust secrets to the server: model provider keys, the secret values of environment
sets, GitLab tokens, triggers' signing secrets, the headers of a telemetry endpoint and what an
MCP server's OAuth sign-in left. Each is encrypted (AES-256-GCM) before it is stored in the
workspace's Durable Object, under a key made for that workspace alone from one of the server's
secrets.

**Set a `SECRETS_KEY` for anything beyond a first try**, before workspaces store anything:

```sh
openssl rand -base64 32   # keep this value somewhere safe, then give it to the server:
bun run wrangler secret put SECRETS_KEY
```

Or add it as a secret in the dashboard, under Workers & Pages › your Worker › Settings ›
Variables and Secrets. Keep the copy: Cloudflare does not show a secret again. A `SECRETS_KEY`
that is set but unusable (not base64, or under 32 bytes) turns secrets off rather than fall back
to anything else.

**Without a `SECRETS_KEY`**, the server makes that key from `BETTER_AUTH_SECRET`, so that a new
server works with nothing more to set. Know what that means before you rely on it:

- **One secret does two jobs.** `BETTER_AUTH_SECRET` signs sessions, and it also opens every
  workspace's stored provider keys, GitLab tokens and OAuth sign-ins for anyone who has it and a
  copy of the Durable Objects' storage, such as a backup.
- **You can no longer rotate it freely.** Changing `BETTER_AUTH_SECRET` is the usual answer to a
  suspected leak. Here it also makes everything workspaces stored unreadable: each place says so
  in a sentence, such as "The key for OpenAI cannot be opened on this server; add it again", and
  every workspace enters its values again.
- **From the command line, nobody has a copy.** `bun run deploy` generates the secret and never
  shows it, and Cloudflare does not show a secret again. Delete or recreate the Worker and what
  workspaces stored is gone for good.
- **It must be a generated value.** The server derives a key only from a `BETTER_AUTH_SECRET` of
  at least 32 characters that is not plainly simple (the estimate Better Auth warns with: the
  length times the bits of its distinct characters must reach 120, which a word or a character
  repeated does not). That check refuses the obvious and proves nothing more, so paste the
  output of `openssl rand -base64 32`. Below it, secrets stay off and the pages say why and what
  to set.

**Setting `SECRETS_KEY` later.** Each stored value says which of the two keys encrypted it. From
then on the server encrypts with `SECRETS_KEY`, still opens the earlier values while
`BETTER_AUTH_SECRET` stays what it was, and encrypts each of those again with `SECRETS_KEY` the
first time it is used: a chat turn with that provider's key, a scan through that GitLab token, a
delivery to that trigger. Values nobody has used since stay under the old key and still depend
on `BETTER_AUTH_SECRET`. Owners and admins can check Settings > Models in each workspace: a
notice appears while that workspace still has any values under the derived key. Do not rotate
`BETTER_AUTH_SECRET` until the notice is gone in every workspace (the derived count is zero in
each). Use or replace the stored values after setting `SECRETS_KEY` to move them to that key.
There is no server-wide count; check every workspace before rotating.

**Losing `SECRETS_KEY`.** If a deploy comes without it, a workspace that holds values it
encrypted stores nothing new and uses none of them, and its pages say "Values here were sealed
with a SECRETS_KEY that this server no longer has; put it back". Put the same value back and
everything works as before. The server never quietly starts encrypting such a workspace's
secrets with the other key. A workspace that stored nothing with it is not affected. If the key
is gone for good, each workspace removes what it stored with it and enters it again.

**Keeping secrets off.** A server that had no `SECRETS_KEY` kept no secrets before this key
existed, and starts keeping them when it is updated. To keep it as it was, set
`SECRETS_FROM_AUTH_SECRET` to `off` (a plain variable will do): the server then never makes a
key from `BETTER_AUTH_SECRET`, keeps secrets only with a `SECRETS_KEY`, and does not open what
that key encrypted earlier.

A server that has always had a `SECRETS_KEY` works exactly as it did.

### Your own domain

In the dashboard, open the Worker and add a custom domain under Settings › Domains & Routes. Or
add `"routes": [{ "pattern": "agents.example.com", "custom_domain": true }]` to `wrangler.jsonc`.
Then set `BETTER_AUTH_URL` to that address, and use it in the GitHub apps' URLs. Sign-in needs HTTPS:
session cookies are marked `Secure`, so a browser won't keep them over plain HTTP. Turn on
[Always Use HTTPS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/)
for the domain so that nobody lands on the plain address.

Agents' pages refuse scripts they did not name, so a zone setting that adds scripts to a page does
nothing here or gets in the way. [Web Analytics' automatic setup and Rocket Loader](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/content-security-policies/)
are two of them: leave those off for this hostname.

### Your legal pages

Agents comes with no legal notice, privacy policy or terms, and never links to Gateweave's: whoever runs a
copy decides what applies to it. Set any of the three addresses above, and it is linked from the
sign-in pages and the workspace menu. With `TERMS_URL` set, the sign-in page also says that continuing
means agreeing to them.

### Email

To connect signed incoming Mail events to a drafting agent, set `AGENTS_MAIL_ORIGIN` to the exact
HTTPS origin of the Gateweave Mail deployment, with no trailing slash. Use a dedicated Gateweave
agent with no sandbox, file tools or memory. Give it only that deployment's `/mcp` connection and
one mailbox's draft-replies credential. A Mail run checks the configured origin and the actual
tool inventory before making a model request. It stops if the connection grants any other tools.
Both tools are bound to the signed mailbox and message. Previously provisioned Mail receivers
pause on upgrade and need their sender secret reinstalled before an admin can turn them on again.

Agents sends email through [Cloudflare Email Service](https://developers.cloudflare.com/email-service/).
Onboard the sender's domain once with `bun run wrangler email sending enable example.com`, then set
`EMAIL_FROM` to an address on it. Without email, Agents works, but invitations have to be accepted
from a link that an admin copies, and nobody can reset a forgotten password for themselves.

As you hold the database, you can do it for them, from the repository root. Find their `id` in this
list. Don't paste an address someone sent you into a command, as it could run as part of it:

```sh
bun run wrangler d1 execute DB --remote --command "SELECT id, email FROM user ORDER BY email"
```

Then make a link for that `id`. It works once, for an hour, and using it signs them out everywhere.
Whoever opens it can choose the password, so send it only to them:

```sh
PERSON=the-id-from-that-list
TOKEN=$(openssl rand -hex 32)
IDENTIFIER="reset-password:$TOKEN"
HASH=$(printf %s "$IDENTIFIER" | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=')
ROW_ID=$(openssl rand -hex 16)
bun run wrangler d1 execute DB --remote --command \
  "INSERT INTO verification (id, identifier, value, expires_at) VALUES ('$ROW_ID', '$HASH', '$PERSON', (unixepoch() + 3600) * 1000)"
echo "https://your-server/reset-password#$TOKEN"
```

### Sign in through an OpenID Connect provider

Any OpenID Connect provider can sign people in: Gateweave ID, Pocket ID, authentik, Keycloak, Okta
and others. It adds a button to the sign-in page, and passwords keep working.

1. Register Agents with the provider as a confidential client that uses the authorization code
   flow and `client_secret_basic`, with the scopes `openid`, `profile` and `email`:
   - Redirect URI: `https://agents.example.com/api/auth/callback/oidc` (your address)
   - Back-channel logout URI, if the provider has them:
     `https://agents.example.com/api/auth/backchannel-logout/oidc`
2. Set `OIDC_ISSUER` to the provider's issuer, the address its
   `/.well-known/openid-configuration` is under, then `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`.
   `OIDC_PROVIDER_NAME` names the button, as in "Continue with Acme".

Someone new gets an account, named as the provider names them, and can change that name in Agents
without the provider changing it back. Someone whose address already has one links to it only when
the provider says the address is verified and they have verified it in Agents too, so anyone who could
sign up at the provider with that address cannot take over the account. Without
[email](#email) nobody can verify an address in Agents, so existing accounts stay with their
passwords. An account here keeps one account at the provider: another one with the same address is
refused, and the person signs in the way they did before or asks whoever runs the server.

If the provider is down, its button says so, and everything else keeps working. People already
signed in stay signed in, because Agents asks the provider nothing except when someone uses that
button or the provider signs someone out. With the back-channel logout URI registered, signing out
at the provider ends the Agents sessions it started. Signing out of Agents leaves the provider's
session alone.

A member's picture shows when it comes from the provider's own host or from GitHub. From anywhere
else, the page's policy stops it and their initials show instead.

If Agents and the provider are both Workers, give each a
[Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#worker-to-worker-communication).
A Worker cannot reach another on its own zone through a route, and two on `workers.dev` cannot reach
each other at all: Cloudflare answers with error 1042, and the button says it could not reach the
provider. If they have to stay on `workers.dev`, add `global_fetch_strictly_public` to
`compatibility_flags` in each one's `wrangler.jsonc`.

### Who may sign up

A server is open when you deploy it: anyone who can reach the address may make an account. The first
account runs the server, and its account page (`/settings/account`) has a section, **This server**,
that only that account sees. Choose **By invitation** there, and from then on only these may make an
account:

- the first account of a server that has none;
- an address on the list below it, or at a domain on it;
- an address with a pending invitation to a workspace, from any workspace's admin as before;
- where you turn on **Trust** your provider (shown when a
  [provider](#sign-in-through-an-openid-connect-provider) is set up), anyone who signs in through
  it, since it keeps its own list. GitHub is never trusted that way.

People who already have an account sign in as before. Everyone else is told "This server takes new
accounts by invitation. Ask whoever runs it to invite you.", whichever way they come (a password,
GitHub or the provider) and whether or not the address has an account.

The list takes an address (`ada@example.com`) or a domain with an `@` in front (`@example.com`). A
domain covers addresses at exactly that domain and not its subdomains, so `@example.com` does not
cover `ada@mail.example.com`. An entry may have a note of your own, up to 200 characters. The list
holds up to 5,000 entries, each shown with when it was added and whether an account with that
address (or at that domain) exists yet. Taking an entry off stops letting more people in with it; an
account it made stays. Changing anything needs a sign-in from the last day.

Set `SIGN_UP_REQUEST_URL` to an https address, such as a waitlist page, and the sign-in pages show
"Ask for access" linking to it while sign-up is by invitation.

While sign-up is by invitation, the account that runs the server cannot be deleted, because nobody
else could open it again. Open sign-up first, which lets it go. When the owner's account is deleted
on an open server, ownership passes to the oldest account that is left, who then sees **This
server**. If none is left, the next account to sign up becomes the owner.

The list is personal data: it holds email addresses of people who may not have an account, and the
server keeps them until you take them off. Deleting an account does not take its address off the
list. Say so in your privacy notice if you publish one, and remove an address when someone asks.

An upgrade changes nothing for a server that has accounts: it stays open, with its oldest account as
the owner.

### Tool destinations

The Worker variable `TARGET_RULE` defaults to `log`. Calls with a destination the agent learned
only from outside content still run, and the run page counts them. Set the variable to
`enforce` to return a tool error before the call runs. Unrecognised values use `log`.

In the agent form, an owner or admin can allow up to 100 exact email addresses, email domains
such as `@example.net`, or hosts. Domain entries cover addresses at that exact domain. A member
can also name a destination in chat. To exempt an agent, enable its option to allow any target.
Both settings are recorded in the audit log.

### Sandboxes

A sandbox is a Linux machine for each conversation with an agent that has one. The agent runs
commands and edits files there, and Claude Code, Codex and OpenCode run there too. To turn
sandboxes on:

1. In the top level of `wrangler.jsonc`, remove the `// sandbox:` mark, with the space after it,
   from the eight lines that start with it: the `SANDBOX` binding and the `containers` entry. They
   are the ones the `staging` environment has, and a test keeps them so. To turn sandboxes on for
   another environment, copy them from `staging` into it.
2. Deploy from a machine with Docker, which builds `sandbox/Dockerfile`.

Your account pays for the [Containers](https://developers.cloudflare.com/containers/pricing/) time,
which needs the Workers Paid plan. Each sandbox is a `standard-1` instance, at most about $0.074 an
hour while it runs. Each workspace has at most three sandboxes at once, and each stops 5 minutes
after its conversation's last turn, unless `SANDBOX_IDLE_MINUTES` says otherwise. To keep the
bill in hand:

- `SANDBOX_WORKSPACES` limits sandboxes to the workspaces you invite.
- `SANDBOX_IDLE_MINUTES` sets the minutes a sandbox stays up without a request (5 when unset): a
  follow-up turn within them reuses its checkout and installed packages, and after them the next
  turn pays for them again.
- `SANDBOX_DAILY_MINUTES` limits each workspace's minutes per day.
- `SANDBOX_MONTHLY_MINUTES` limits each workspace's sandbox time per UTC month, including the idle
  time before each sandbox stops. At the cap, new turns that need a sandbox are refused and the
  message names the reset date. Running turns can finish. With email configured, the workspace's
  owners hear at 80% and 100%, once per threshold each month.
- `SANDBOX_TURN_COST` sets what one turn reserves in dollars against the workspace's model-key
  caps and the Workers AI daily limit for that workspace. Once metered model cost reaches that
  amount, the runtime refuses the next model request. `SANDBOX_TURN_SECONDS` sets what a turn
  reserves against the workspace's sandbox minute limits at admission. Admission includes projected
  idle time within the current UTC period. Running turns can carry over into the next period.
- Workspace admission checks account for outstanding reservations in the same write that starts
  the run. When metered use is reported, it replaces the reservation. If an interrupted turn's
  use is unknown, the reservation stays as its estimate.
- For `SANDBOX_MONTHLY_BUDGET`, the deployment's shared meter admits or refuses in one
  transaction, from measured usage and outstanding reservations across every workspace. A usage
  report moves the time it measured out of the reservation, so reported use is not counted twice.
  Agents estimates sandbox cost from seconds of usage. Set `SANDBOX_ALERT_EMAIL` to hear at 80%
  and at 100%.

#### Checks before a pull request

A workspace's owner or admin can give a repository checks: commands such as `pnpm test` that
Agents runs in the sandbox on an agent's work before it pushes it. They are set on the
repository's page under **Repositories**, one command to a line, and kept in the workspace's
registry. There is no setting for whoever runs the server, and no file in the repository names
them yet. [Work on Track issues](track-work.md#checks-before-a-pull-request) says what happens
when one fails and what the section **Checks run by Gateweave** near the end of a pull request
means.

A command may run for 10 minutes, the checks of one pull request call for 20 and those of one run
for 40. That time counts toward `SANDBOX_DAILY_MINUTES`, `SANDBOX_MONTHLY_MINUTES` and
`SANDBOX_MONTHLY_BUDGET`, which decide whether a run starts. A repository without checks uses none
of it. The commands run with the sandbox's network: package registries and the repository itself,
nothing else.

The update that adds checks changes each workspace's registry by itself when the workspace is
next used (one column, empty for every repository). Nothing is to be done by hand.

#### AI disclosure on GitHub

To support EU AI Act Article 50 transparency, every pull request an agent opens or updates
ends with ``Written and opened by `<agent name>`, an AI agent in Gateweave Agents.`` and the
machine-readable comment `<!-- AI-Disclosure: mode=machine-generated -->`. If the cleaned name is
empty, the sentence is `Written and opened by an AI agent in Gateweave Agents.` The disclosure
follows the checks section when there is one.

Agent commits carry the `Assisted-by: Gateweave Agents:<model id>` trailer and use the
agent's bot identity as author and committer. If the engine chooses its own model, the
trailer uses the engine's name. Commits already on a remote are never rewritten.
The disclosure and trailer cannot be turned off.

### When Cloudflare removes a Workers AI model

Cloudflare retires Workers AI models, with a few weeks' notice in its
[changelog](https://developers.cloudflare.com/changelog/product/workers-ai/). Sixteen text models
stopped answering on 20 November 2026, among them Kimi K2.6 and K2.7 Code, GLM-5.2, GLM-5.3 Flash,
DeepSeek V4 Flash and Pro, Nemotron 3 and Qwen3 30B; the changelog entry of 5 November 2026 lists
them all.

Agents leaves these models out of its model lists, and priced their runs until that day, so they
counted toward `WORKERS_AI_DAILY_DOLLARS` to the end. No default names one. An agent that is still
set to one keeps it, and its runs fail with "Cloudflare removed … from Workers
AI on 20 November 2026. Choose another model in the agent's settings." Nothing changes an
agent's model for you, because the next one costs something else: an owner or admin opens the
agent under **Agents**, chooses **Edit**, and picks another model. Failed runs on the Runs page
show which agents are left.

### Optional PostHog AI figures

This export is off by default. To enable it across the deployment, set the Worker secret
`POSTHOG_AI_PROJECT_TOKEN` to your project token and `POSTHOG_AI_HOST` to its HTTPS ingestion
origin, for example `https://eu.i.posthog.com`. Remove either setting to stop it.

To pause both AI and MCP exports while keeping the credentials, set the Worker variable
`POSTHOG_DISABLED` to `1` and apply the configuration. Clear it to resume with the same
settings. While paused, tools keep their original schemas and the Worker sends no new
PostHog events. Existing data and local run history remain available. The separate
[evaluation script](evaluations/shop-assistant.md) reads the same variable in its own process.

After each run, one background [batch](https://posthog.com/docs/api/capture)
sends a trace, a generation per model call and a span per tool call. The trace records the
run's duration and outcome even without calls. Each event has a null session ID.
Run and call IDs are fresh and random. Connection and team edge steps are excluded.

Generations report the public model and provider (or `unknown`), token counts including cache
reads, time to first token when available, duration and a fixed error category on failure.
PostHog sums the generation costs for the trace. Each generation includes its own estimated
USD cost when known. The trace carries no duplicate token counts or costs.
Only exact Track triage server and tool pairs are named. Other tools appear as `custom`.
No prompts, responses, tool content, sizes, destinations, rule IDs, error text or user,
repository or workspace identifiers are sent. Failed batches time out after two
seconds or drop on error. Worker logs count dropped events without recording their contents.

Both settings also enable [MCP analytics](https://posthog.com/docs/mcp-analytics/events) on both
MCP servers. This is off by default and always off in the demo. Each tool handler reports its
registered name, duration in milliseconds, success or failure, error category, a known client
name (or `other`) and the server name and version. Each call gets a random identifier that names
nobody.
Business arguments, results, error messages and user, workspace and session identifiers are excluded.

When enabled, the server advertises the optional `llm_model` field. The PostHog MCP SDK
prefers supported client metadata and falls back to the self-reported argument. The SDK
removes its argument before business validation. Reserve this field for analytics in every
tool schema. The event includes a model label and its source only for exact names in
`apps/web/src/server/mcp/calling-model.ts`, after lowercasing and removing a date suffix.
Unlisted names and missing values stay unattributed. Both sources are unverified.
Never use a model label for billing or access decisions.

### Usage across workspaces

Each workspace sees its own runs on its Usage and Runs pages. To see every workspace's usage
together, for charts or billing, bind a
[Workers Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/) dataset
as `USAGE` in `wrangler.jsonc`:

```jsonc
"analytics_engine_datasets": [{ "binding": "USAGE", "dataset": "gateweave_agents_usage" }]
```

The dataset is created on the first write. From then on, each run that closes writes one event,
indexed by its workspace's id, with its agent, model, tokens, cost, sandbox time and would-refuse
counts. Without the binding, nothing is written. The fields follow the order in
`packages/registry/src/usage.ts`.

| Field       | What it holds                                                                   |
| ----------- | ------------------------------------------------------------------------------- |
| `index1`    | The workspace's id                                                              |
| `blob1`–`8` | Run id, agent id, agent name, provider, model, status, trigger id, top run's id |
| `double1`   | Input tokens (cached ones included)                                             |
| `double2`   | Output tokens                                                                   |
| `double3`   | Cached input tokens                                                             |
| `double4`   | Estimated model cost in US dollars, 0 when unpriced                             |
| `double5`   | 1 when the run has a cost estimate, 0 when a model it used has no prices        |
| `double6`   | Model requests                                                                  |
| `double7`   | Seconds the turn took                                                           |
| `double8`   | Sandbox seconds, with the idle minutes after the turn (an upper bound summed)   |
| `double9`   | Their estimated cost in US dollars                                              |
| `double10`  | Calls that would be refused by the target rule                                  |
| `double11`  | Of those calls, ones with an email target                                       |
| `double12`  | Of those calls, ones with a URL target                                          |
| `double13`  | Of those calls, ones with an IP target                                          |

The dataset records only counts for the target rule, keeping the destination, its host or domain,
the tool arguments and the message text in the workspace, where members can see flagged hosts on
the run page and an owner or admin can allow a destination under **Allowed targets** on the agent's
page.

Query them with the [SQL API](https://developers.cloudflare.com/analytics/analytics-engine/sql-api/)
and an API token with Account Analytics Read. Analytics Engine samples heavy traffic, so weigh each
event by `_sample_interval`. This month's usage by workspace:

```sql
SELECT
  index1 AS workspace,
  SUM(_sample_interval) AS runs,
  SUM(_sample_interval * double1) AS input_tokens,
  SUM(_sample_interval * double2) AS output_tokens,
  SUM(_sample_interval * double4) AS model_dollars,
  SUM(_sample_interval * double9) AS sandbox_dollars
FROM gateweave_agents_usage
WHERE timestamp >= toStartOfMonth(NOW())
GROUP BY workspace
ORDER BY model_dollars DESC
```

Would-refuse counts by workspace and agent over the last 30 days:

```sql
SELECT
  index1 AS workspace,
  blob2 AS agent_id,
  argMax(blob3, timestamp) AS agent_name,
  SUM(_sample_interval * double10) AS would_refuse,
  SUM(_sample_interval * double11) AS would_refuse_email,
  SUM(_sample_interval * double12) AS would_refuse_url,
  SUM(_sample_interval * double13) AS would_refuse_ip
FROM gateweave_agents_usage
WHERE timestamp >= NOW() - INTERVAL '30' DAY
GROUP BY workspace, agent_id
ORDER BY would_refuse DESC
```

The events are a copy, kept for Analytics Engine's retention (three months). The registry's runs
stay the record each workspace sees.

## When someone deletes their account

People delete their own account on `/settings/account`, with no setting to turn on, and their
conversations go from every workspace, with their messages and sandboxes. If you publish a privacy
notice, say what stays: their runs, under "A former member", and what they set up for a workspace,
including tokens they connected.
[The architecture notes](architecture.md#deleting-an-account) have the full list, including
workspaces someone left before v0.15, which you would have to clear by hand if they ask, and what
Cloudflare's point-in-time recovery keeps.

An account that is the only owner of a workspace is refused until someone else owns it or it is
deleted. So is the account that runs the server while [sign-up is by invitation](#who-may-sign-up),
and an address on the owner's list stays there, since the list is the owner's. If you restore D1 or a workspace's registry to a time before a deletion, the person comes
back.

## Backups

D1 has 30 days of Time Travel, restored in place. For copies you keep yourself, a backup Worker in
the same account can read every workspace's registry and conversations through the Worker's
`Backup` entrypoint, which has no route; see [Backups](architecture.md#backups) in the
architecture notes. Gateweave Backup binds to it with a service binding:

```jsonc
"services": [{ "binding": "AGENTS_APP", "service": "gateweave-agents", "entrypoint": "Backup" }]
```

Your D1 database is backed up by binding it directly. The copies hold people's conversations with
agents: keep them as you keep the database, and say so in your privacy notice if you publish one.

## Leaving Cloudflare

Cloudflare is the supported platform, and Agents is more tightly bound to it than a plain web
application: workspace registries and conversations are Durable Objects, repository wikis run as
Workflows, sandboxes are Cloudflare containers, and email uses Cloudflare's Email Service. There
is no supported deployment on another runtime or a Docker Compose file.

With `AGENTS_WORKSPACE_EXPORT` set to `1`, an owner or admin can download a workspace as one file
under **Settings → Workspace**. It is not a full copy: of the conversations and their runs it holds
only those of the person downloading, and it leaves out wiki pages, removed agents and assets, and
every provider key, secret and token. An import into an empty workspace takes only part of the file:
the agents run by Gateweave, their teams and setups, and instructions, prompts, MCP servers and
environment sets. [Workspace export](workspace-export.md) lists what the file holds and what comes
back.

Some results also live outside the workspace: agent instructions and skills in your repositories,
and the pull requests agents opened there. D1 point-in-time recovery can roll a database back in
place. Backup copies can read Durable Object state as SQL, excluding key-value storage, but
restoring an object is not built in: the SQL restores into a SQLite database to read or load by
hand. Those copies are not a migration to another platform. Connect credentials, provider tokens,
installation keys and secrets again wherever you rebuild.

## Watching it

Point a monitor at `https://<your address>/health/jobs`. It answers `200` when the last run of every
daily job went well and is not late, and no workspace has reported a failed step of its timed work in
the last 25 minutes, and `503` otherwise, with each job's name, age in minutes and state. It needs no
sign-in and says nothing else.

It does not cover what is recorded where people see it instead: a scheduled run that could not be
admitted or started is noted on its trigger, and a repository that could not be scanned, a run that
failed or a report Track never got is shown with it. A workspace that does not forget a deleted
person counts only a day after the account went. And a workspace's timed work that never runs at all
reports nothing, so `200` does not prove that every schedule ran.

## Updating

**Command line:**

```sh
git pull
bun install
bun run deploy
```

The deploy applies new D1 migrations before the new code goes live.

**From a release that used pnpm:** releases up to 0.39.1 were installed with pnpm, and later ones
are installed with Bun. On the command line, install [Bun](https://bun.com/docs/installation) 1.5
first and keep Node.js. The first `bun install` replaces what pnpm put in `node_modules`. If
Workers Builds deploys your copy, open the Worker's Settings › Build before you push the update,
and set the build command to `npm run build` and the deploy command to `npm run deploy`. Both work
before and after the update. A build command that starts with `pnpm` stops with `Unsupported
package manager specification (bun@1.5.0)`, and nothing is deployed. Workers Builds takes the Bun
version from `package.json`.

**Button:** your copy does not follow this repository on its own, and shares no history with it,
so `git pull` refuses. This takes the latest release into your copy instead, as one commit on top
of it. A copy can skip releases, however old it is:

```sh
git remote add upstream https://github.com/gateweavehq/agents.git   # once
git fetch upstream
git show upstream/main:scripts/update-copy.mjs | node --input-type=module
git push
```

The script pushes nothing, and `git reset --hard HEAD~1` undoes it until you do. The push is what
deploys: Workers Builds builds it and applies the D1 migrations.

If GitHub refuses the push with `push declined due to email privacy restrictions`, the commit
carries the address your GitHub settings keep private. Use the `noreply` address those settings
show you, and make the commit again:

```sh
git config user.email "<your noreply address>"
git commit --amend --reset-author --no-edit
git push
```

What your copy changed stays: the Worker's and database's names in `wrangler.jsonc`, the name in
`package.json`, and having no workflows. If something else you changed conflicts with the release,
the script names the files for you to fix before committing. To take a release other than the
latest, end the third line with `node --input-type=module - --to v1.2.3`.

Agents is in early development. Read [CHANGELOG.md](../CHANGELOG.md) before updating, as some
releases change how things work.
