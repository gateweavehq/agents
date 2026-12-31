# AGENTS.md

Guidance for AI coding agents (and humans) working in this repository; `CLAUDE.md` and other
tool-specific files only add to it.

## The project

Gateweave Agents shows which AI agents work in which repositories, keeps their prompts, skills,
plugins, scripts and MCP servers in one place, and runs teams of agents on Cloudflare. It is part
of [Gateweave](https://gateweave.com), and everything ships as one Worker.

[The spec](docs/spec.md) says what it is meant to become, [the architecture](docs/architecture.md)
how it is built today, and [the development notes](docs/development.md) where the code lives.

## Commands

Requirements: Node.js 26 (see `.node-version`; 22+ works) and Bun 1.5. Run from the repository
root unless noted.

| Command               | Purpose                                                                      |
| --------------------- | ---------------------------------------------------------------------------- |
| `bun install`         | Install dependencies                                                         |
| `bun run doctor`      | Check the local toolchain and setup, with fixes for anything missing         |
| `bun run dev:setup`   | One-time: create `.dev.vars` and migrate the local D1 database               |
| `bun run dev`         | Run the app on http://localhost:4720 (Workers, D1 and Durable Objects local) |
| `bun run dev:sandbox` | Run it with real sandboxes on local Docker (first start builds the image)    |
| `bun run check`       | Biome lint and format check (`bun run format` fixes most findings)           |
| `bun run typecheck`   | Type-check every package (regenerates Wrangler and route types first)        |
| `bun run test`        | Run every test suite                                                         |
| `bun run test:e2e`    | Build, then run the browser tests (Playwright, Chromium) on port 4722        |
| `bun run test:smoke`  | Check a live deployment from outside (`AGENTS_SMOKE_URL=https://…`)          |
| `bun run build`       | Production build                                                             |
| `bun run verify`      | Check, typecheck, test, build. CI also runs `audit:dependencies` and e2e     |
| `bun run deploy`      | Build, apply D1 migrations, deploy                                           |
| `bun run wrangler`    | The pinned Wrangler, run from the repository root                            |

Scope a command to one package with `bun run --cwd <folder> <script>`, for example
`bun run --cwd apps/web test`, or by name with `bun run --filter <name> <script>`. Run
`bun run verify` before you consider a change done.

## How a change lands, ships and goes back

- `main` is protected: a pull request with a green `check`, squash or rebase merged. Every green
  build of `main` is deployed to staging.
- A release is a `release: Agents <version>` change that adds the `CHANGELOG.md` entry. Publishing
  the GitHub release deploys its tag to production, then to the public demo.
- `@gateweave/agents` is published to npm by pushing a `cli-v<version>` tag.
- To go back, revert through a pull request; production gets it with the next release. D1
  migrations are not undone, so the older code must work with the newer schema.

## What waits for the owner

Publishing a release, pushing a `cli-v*` tag (only admins can), and Cloudflare secrets and
repository settings.

## Traps

Each breaks users' data or security, usually silently. [Invariants](docs/invariants.md) has the
whole rule; read it before touching one.

- Check membership in D1 (`currentMember`) before reading or changing workspace data, as
  workspaces are private.
- Reach `RegistryDO` through `registryFor`, never `getByName`: the same name in another
  jurisdiction is another, empty object. It trusts its caller.
- Never `await` inside a registry write, so that it applies whole or not at all.
- Import server modules inside server function handlers, or they reach the browser bundle.
- Build Better Auth on first use (`getAuth()`): workerd forbids I/O in global scope.
- Never edit a merged migration, as databases have already run it.
- Don't trust a GitHub installation id until GitHub vouches for it: anyone can send any id.
- Never commit `.dev.vars`; workspace secrets are sealed and never reach the browser or logs.
- The public demo's code stays inert unless `AGENTS_DEMO` is `"1"`, and it must refuse anything new
  that keeps a secret, sends email or reaches outside ([why](docs/development.md#the-public-demo)).

## How we build

- Branch from `main` as `feat/…`, `fix/…`, `docs/…` or `chore/…`, with
  [Conventional Commits](https://www.conventionalcommits.org) that say why. Fill in the pull request
  template and mention the issue key; work is planned on the Gateweave board.
- Commits, pull requests and comments carry no AI attribution: no `Co-authored-by` trailer naming an AI and no "Generated with" line.
- A `CHANGELOG.md` entry for an outside pull request (not from the owner or a bot) ends with
  `thanks @login`, unless the contributor asked not to be thanked.
- Every bug fix gets a test that fails without it. Never weaken or skip a test.
- [Code style](docs/development.md#code-style), [testing](docs/development.md#testing) and
  [the code shared with Track](docs/development.md#code-shared-with-track) are in the notes.
- The playbooks in `.claude/skills/` are plain Markdown: `schema-change`, `add-adapter`,
  `run-locally` and `open-pull-request`.
