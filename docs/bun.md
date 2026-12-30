# Bun

Agents installs its packages and runs its scripts with Bun 1.5.0, the version `packageManager`
names in `package.json`. Node.js 26 still runs the tools. In a clean checkout, CI runs:

```sh
bun install --frozen-lockfile
bun run audit:dependencies
bun run verify
```

## Who runs what

- Bun installs the packages in `bun.lock` and runs the scripts in each `package.json`.
- Node runs the tools those scripts start: Vite, Wrangler, Vitest, Playwright and `node --test`.
  Keep Node on PATH. Wrangler does not support Bun's runtime: under it, `wrangler dev` can't pass
  requests on to the Worker. The registry and runtime tests still run inside workerd
  through `@cloudflare/vitest-plugin`, and the Worker tests through Miniflare.
- `bun run --workspaces --if-present <script>` replaces `pnpm -r <script>`: `build`, `typecheck`
  and `test` run in every package that has the script. `bun run --cwd apps/web <script>`
  replaces `pnpm --filter @gateweave/agents-web <script>`, and `bun run wrangler` still runs the
  pinned Wrangler from the repository root.
- `bun run test` runs the same suites as before the move. A test file in `scripts/` must be named
  in that script. `scripts/repo-policy.test.mjs` fails when one is not, when a test file falls
  outside its runner's pattern, or when a folder has fewer test files than it had at the move.

## The workspace

`workspaces` in the root `package.json` lists the packages (`apps/*`, `packages/*` and
`scripts/review-replay`) and holds the `catalog` that packages name with `catalog:`. A package
names another with `workspace:*`. `bun pm pack`, which the CLI's publish workflow uses, turns both
into versions in the published `package.json`, as `pnpm pack` did.

## One copy of agents

Every package with `agents` also depends on its peers, so that `agents` resolves once: two copies
would not share their types, nor their code in the bundle. They are `@ai-sdk/react`,
`@modelcontextprotocol/server`, `vite`, and vite's own peers `@types/node` and `esbuild`, all from
the catalog. `bun run check` holds this through `scripts/check-one-agents.mjs`, which fails when
`bun.lock` has two versions of `agents` or `@cloudflare/ai-chat`, or when the isolated layout
installed one twice for different peers (`node_modules/.bun/agents@<version>+<hash>`).

## Changing dependencies

Pin direct versions. `bunfig.toml` keeps the 3-day release age (a poisoned release is usually found within
hours to a few days) and pnpm's isolated layout, where
a package sees only what it declares. `package.json` keeps:

- `overrides` keep transitive dependencies on patched versions.
  - Babel pins semver 6.3.1 and sharp pins 7.8.5. Use 6.3.2 and 7.8.6 respectively for
    GHSA-rfgr-cjwv-66j6. The overrides leave later versions alone.
  - undici below 7.30.1 has high advisories (GHSA-xjj6-f33q-929c, GHSA-4w7w-5xrc-9h26,
    GHSA-2m5v-pch6-74hx and others). It only comes in through miniflare, for local dev and tests.
  - ws below 8.23.0: GHSA-37g9-w4hg-h9qr.
  - esbuild up to 0.24.2 lets any website read a running esbuild dev server
    (GHSA-67mh-4wv8-2f99). drizzle-kit brings 0.18.20 through `@esbuild-kit/core-utils`, which only
    calls `transform` and `transformSync` and never starts that server.
- `trustedDependencies`: only esbuild and workerd run their install scripts. core-js-pure's only
  prints a banner, so `bun install` reports it as one blocked postinstall. sharp, which pnpm
  allowed, needs nothing: 0.35 has no install script and gets its binary from an optional
  package.
- `patchedDependencies`: `@better-auth/oauth-provider@1.7.30` carries the exact consent id from
  authorization codes through refresh-token rotation and claim hooks
  (`patches/@better-auth__oauth-provider@1.7.30.patch`), until the provider exposes approval
  lineage itself. Bun applies the same patch file. Where pnpm stopped on a patch for a version
  it did not install, Bun warns, exits 0 and installs the package unpatched, so
  `scripts/repo-policy.test.mjs` fails unless the patch's version is the one in `bun.lock`.
  Moving the better-auth group means porting the patch and renaming its key in the same change.

Bun applies the age filter when it resolves a new version. A frozen install can reuse a younger
entry that is already in the lock, so review newly locked versions and note any approved
exception on the pull request. `scripts/install-policy.test.mjs` checks both sides of the cutoff
against a loopback registry, and that only the allowed packages run their install scripts.

Dependabot updates the `bun` ecosystem, so its pull requests change `bun.lock` with
`package.json`. It waits the same 3 days, but
proposes a fix for a known security hole at once. Bun still refuses such a version: add the package's
name to `minimumReleaseAgeExcludes` in the same pull request, with the GHSA or CVE id in a comment,
and take it out once the version is 3 days old.
`repair:lock` cannot make the lock for such a fix, because it starts from `main` and takes no change to
`bunfig.toml`. If the lock needs a repair, start a branch from the latest `main`, add the exception and the
new version by hand, and run `bun install`.

Dependabot's updates drop Linux binary filters, and sometimes whole optional packages, from
`bun.lock`, while leaving the lockfile format number as it is. When the lock metadata test fails on
one, start a branch from the latest `main` and run `bun run repair:lock <number>` with the pull
request's number. It takes over the changes to `package.json` files, makes the lock again from
`main`'s, and stops at a version or hash that neither the pull request nor `main` has. Open the
result as a pull request of its own and close Dependabot's.

The audit reads the registry's response from `bun audit --json`. Critical findings always fail.
The policy needs exact dependency paths to accept a high finding, and Bun's report has none, so a
high finding blocks until it is fixed. The checked-in policy has no high exceptions. A failed
request or a malformed response also stops CI.

## Copies that Workers Builds deploys

A build command that starts with `pnpm` stops as soon as `package.json` names Bun, and the copy
keeps its old version. `npm run build` and `npm run deploy` work before and after the move, so the
guides and release notes name those two. See [Updating](self-hosting.md#updating).

## Repositories in the sandbox

This move is about how Agents itself is built. The sandbox image (`sandbox/Dockerfile`) still
carries pnpm and Yarn through Corepack for the repositories people connect, and the product still
reads `pnpm` commands in their checks and tool calls.

## Reverting the move

Revert the move's squash commit, then use a clean checkout with its restored `pnpm-lock.yaml`,
`pnpm-workspace.yaml`, package manager pin and CI commands. Run the audit before you deploy, and
check the restored pnpm against current advisories as well. No D1, binding, Durable Object or
deployed Worker changes with this move.

See [Bun's install settings](https://bun.com/docs/pm/cli/install#minimum-release-age),
[workspaces](https://bun.com/docs/pm/workspaces), [catalogs](https://bun.com/docs/pm/catalogs),
[install scripts](https://bun.com/docs/pm/lifecycle) and [Bun audit](https://bun.com/docs/pm/cli/audit).
