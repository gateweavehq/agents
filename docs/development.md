# Development notes

For the commands and how a change lands, see [AGENTS.md](../AGENTS.md).

## Repository map

| Path                | What lives there                                                            |
| ------------------- | --------------------------------------------------------------------------- |
| `apps/web`          | The Worker: TanStack Start UI, Better Auth, D1, the gateway to the registry |
| `packages/model`    | The registry's vocabulary, entities and input schemas (zod). No server code |
| `packages/adapters` | Turn a repository's files into a scan: one adapter per coding agent. Pure   |
| `packages/registry` | `RegistryDO`: each workspace's projects, repositories, agents and assets    |
| `packages/github`   | The GitHub App's client: JWT, installation tokens, OAuth, webhooks          |
| `packages/runtime`  | `ConversationAgent`: each conversation with an agent, and its runs' traces  |
| `packages/ui`       | Agent screen parts on AI Elements, and the catalog a model may draw from    |
| `packages/cli`      | `@gateweave/agents`: applies and checks a setup in a working tree           |
| `setups/`           | Ready-made setups any workspace adds in one click, bundled into the Worker  |
| `sandbox/`          | The Dockerfile of the container each conversation's sandbox runs in         |
| `docs/`             | The product spec, the architecture, these notes and guides for users        |
| `scripts/`          | Repository tooling (`doctor`, `update-copy`, `shared-parts`)                |
| `.claude/skills/`   | Step-by-step playbooks for recurring tasks (plain Markdown, any agent)      |
| `wrangler.jsonc`    | The Worker's config, at the root because the Deploy button reads it there   |

Wrangler commands that use the build output (`deploy`, `versions upload`, `preview`) must run
from the repository root, where the build leaves its pointer next to `wrangler.jsonc`. Use
`bun run wrangler …`, which does that.

## The public demo

Gateweave's public demo is the `demo` environment in `wrangler.jsonc`: `bun run --cwd
apps/web deploy:demo` and `db:migrate:demo` mirror the staging scripts, and a release runs them
after production. Its code (`apps/web/src/server/demo/`) must stay inert unless
`AGENTS_DEMO` is `"1"`, and anything new that keeps a secret, sends email or reaches outside must
be refused there; see "The public demo" in `docs/architecture.md`.

## Code shared with Track

Auth, rate limiting, email, the Worker test harness and the UI primitives were copied from
[gateweavehq/track](https://github.com/gateweavehq/track) at `96e2263` (v0.2.0) and are owned
here now, the way shadcn/ui components are. When you fix a bug in one of them, check whether
Track has the same bug, especially in auth and rate limiting. `shared-parts.json` names the UI parts
that are still the same as Track's, and why one differs; `bun run check` fails when a copy changes
without a reason. `node scripts/shared-parts.mjs --update` brings Track's newest version. They become
shared packages only when a third product needs them (see "Decisions" in `docs/spec.md`).

## Code style

- TypeScript is strict, with `noUncheckedIndexedAccess`. Avoid `any` and non-null assertions.
- Biome formats: tabs, 100 columns, double quotes. Don't hand-format; run `bun run format`.
- Validate untrusted input at the boundary with zod. Inside, trust the types.
- Prefer `#private` fields, named exports and small modules. Default exports only where a
  framework requires them.
- Comments explain why, not what. Match the tone and density of the file you are editing.
- Generated files are not edited by hand: `routeTree.gen.ts`, `worker-configuration.d.ts`,
  `apps/web/src/server/db/auth-schema.ts` (`bun run --cwd apps/web auth:schema`),
  and everything under `migrations/` and `packages/registry/drizzle/` except the hand-written
  `migrations.d.ts` and custom migrations (`drizzle-kit generate --custom`, such as
  `0040_memory_search.sql`, for what Drizzle cannot express).
- Dependencies are pinned to exact versions. Shared ones go in the `catalog` under `workspaces`
  in the root `package.json`, and packages name them with `catalog:`. Installs use Bun; see
  [bun.md](bun.md) for its settings. `drizzle-orm` stays on 0.45 while 1.0 is a
  release candidate. Moving later is its own change: Wrangler reads 1.0's folder per migration
  through `migrations_pattern`, but the names each D1 has recorded and the tests' migration loader
  would have to follow.
- UI code copied into the repository (components, blocks, hooks) must come from an MIT or
  Apache-2.0 source, such as shadcn/ui, Magic UI or SmoothUI. Note the source and keep its
  copyright notice in a comment at the top of the file. Paid or restricted kits (Aceternity UI,
  shadcn.io blocks, shadcnstudio Pro) cannot ship in an AGPL repository.

## Testing

- Test behavior through public APIs, not internals.
- `packages/registry` tests run inside workerd (`@cloudflare/vitest-plugin`) against a real
  `RegistryDO`. Call it over RPC; for a call expected to throw, use `runInDurableObject`, because
  the test pool reports an exception thrown inside a Durable Object as unhandled. Alarms may run
  on their own before `runDurableObjectAlarm` does, so assert on what a scan left behind, not on
  whether the alarm was still waiting.
- `packages/runtime` tests run inside workerd too, against a real `ConversationAgent` and
  `RegistryDO` over a real WebSocket. The model's API is a spy on `fetch`, which works because
  the Durable Object and the test share an isolate there.
- `packages/model` and `packages/github` tests run in Node.
- `packages/cli` tests run in Node and call `run` on folders in the system's temporary folder.
- `packages/adapters` tests run in Node, on in-memory repositories. Every test that checks output
  also checks that `scanResult` accepts it.
- `apps/web` has unit tests in `src/` and Worker tests in `test/`. The Worker tests build the app
  and run it in workerd through Miniflare, with every outbound request failing as a deployed
  Worker's request to its own hostname does; see `test/agents-worker.ts`. Tests that connect
  GitHub pass a `FakeGitHub` (`test/fake-github.ts`), which answers for github.com and
  api.github.com and checks the app's JWT, PKCE and who can reach which installation. Give its
  repositories `files` to test scans; it serves their branches, trees and blobs. Tests that use
  model keys pass a `FakeModels` (`test/fake-models.ts`), which lists models for the keys it
  knows and streams Anthropic's answers for chat.
- `apps/web/e2e` has browser tests: Playwright drives Chromium against the production build.
  They cover what the other suites cannot: a page a policy breaks (`e2e/fixtures.ts` fails a test on any refusal) and what someone
  sees when a socket closes. `bun run test:e2e` builds and runs them; the first time, run
  `bun run --cwd apps/web playwright install chromium`. They are not part of
  `bun run verify`; CI runs them as the `e2e` job. Every test signs up its own user and workspace.
  A browser run cannot reach `FakeModels`, so a test's agent has a made-up Anthropic key and a turn
  ends in Anthropic's refusal, or in a failed request without a network. What someone wrote is
  stored by then, and that is what these tests read. To run them in two checkouts at once, give
  each its own port with `AGENTS_E2E_PORT`. Every worker has a server and an empty local database
  of its own, on ports 4722, 4822 and so on (`e2e/own-servers.ts`), as many as the machine has
  cores and memory for, at most eight; `AGENTS_E2E_WORKERS` sets another number, and `--workers`
  can only lower it.
- `apps/web/smoke` holds the smoke tests, for a live deployment rather than a local build:
  `AGENTS_SMOKE_URL=https://agents.example.com bun run test:smoke`. They load the sign-in page, and
  check that accounts are looked up and that the chat gateway and `/mcp` turn away strangers. On
  the demo, they also open a sandbox and chat with one of its agents. They sign in to nothing and
  change nothing outside the demo. Gateweave Cloud's deploys run them after the demo's.
- Every bug fix gets a test that fails without the fix. Never weaken or skip a test to make a
  change pass.
