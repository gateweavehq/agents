# Ready-made setups

Each folder here is a setup that every workspace can add in one click from its Setups page. The
app bundles these folders into the Worker; the Durable Object stores nothing until someone adds one.

## Format

```
setups/<slug>/
  setup.json        the manifest
  AGENTS.md         the files of its assets, in any layout you like
  skills/review/    a skill is a folder, with SKILL.md at its top
  servers/acme.json an MCP server is one file
```

`setup.json` is the `setupManifest` schema in `packages/model/src/inputs.ts`:

- `name` and `description`: what the Setups page shows.
- `runtimes`: the coding agents it configures, from `claude-code`, `codex`, `gemini-cli`,
  `cursor`, `copilot` and `devin`.
- `assets`: each has a `kind` (`instructions`, `skill` or `mcp-server` are the kinds that can be
  written), a `name`, an optional `description`, and a `path` to a file or folder relative to
  `setup.json`. The name of a library asset is unique per kind, and an asset keeps its name when
  setups share it, so give instructions a name of their own (for example "Review rules") rather
  than `AGENTS.md`, or two setups would become versions of one asset.
- `askUrl` (optional, MCP servers only): for a server that is at a different address in every
  install, such as a self-hosted one, what to ask for. Its file is plain JSON with an example
  `url`. Whoever adds the setup gives their address, in a dialog on the Setups page or with
  `--url <server>=<url>` in the CLI, and it replaces the example.

An MCP server is stored the way the registry stores a scanned one: values under `env` and
`headers` are `<redacted>`, and the files a setup writes then refer to an environment variable
for each (a header `Authorization` becomes the variable `AUTHORIZATION`, which holds the whole
header value, such as `Bearer <token>`). A header can name its own variable instead, as
`"Authorization": "Bearer ${GATEWEAVE_MAIL_KEY}"`, which keeps two servers from sharing one
`AUTHORIZATION`. Never put a real token in a folder.

A setup owns the instruction files it writes (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`), so one
with instructions replaces a repository's. A setup meant to add to what a repository has, as
`mail` does, has none: it writes its skills, and merges its servers into the MCP configuration.

The `mail` setup's skill is Gateweave Mail's own (`plugins/gateweave-mail/skills/mail/SKILL.md` in
[gateweavehq/mail](https://github.com/gateweavehq/mail)), named `gateweave-mail` here. Mail's tests
hold that skill to its tools, so when it changes there, copy it here again.

## Rules the tests enforce

`packages/adapters/test/ready-made.test.ts` reads every folder here, so a new one is tested by
adding it. For each folder:

- `readSetupFolder` accepts it.
- `writeAssets` reports no problems for its runtimes.
- Every file it writes is one the scanner reads (`wantsFile`).
- It has no dotfiles.
- `detect` finds each asset again in what it writes, for each runtime.
- The MCP configuration it writes holds no literal token.
- Every MCP server passes the allowlist in `packages/adapters/src/ready-made-policy.ts`: a fixed
  network server uses HTTPS without credentials or a custom port, and a listed host; an `askUrl`
  example may use `example.com` or a host under it, a command server uses a listed command with
  exactly its arguments and only
  variable references in `env`, and every server key is in the policy's closed set.
- Every address it asks for (`askUrl`) can be given, as its example is.

`apps/web/src/server/ready-made.test.ts` checks that the app can load every folder.

## Propose a setup

1. Branch from `main` as `feat/setup-<slug>`.
2. Add `setups/<slug>/` as above. Write the text yourself, copy nothing you may not relicense
   under AGPL-3.0, and include no secrets.
3. Run `bun run verify`.
4. Open a pull request (see [CONTRIBUTING.md](../CONTRIBUTING.md)) that says who the setup is for,
   why each asset is in it, and where each asset came from (including "written for this setup").
   A maintainer reads every instruction file before merge: a setup with instructions replaces a
   repository's `AGENTS.md` for the agents that use it, so its words are part of the review.
