# Invariants

The short list, and what else an agent needs first, is in [AGENTS.md](../AGENTS.md).

These are load-bearing. Breaking one breaks users' data or security, usually silently.

1. **Workspaces are private.** Every server function that reads or changes workspace data checks
   the caller's membership in D1 first (`currentMember` in `apps/web/src/server/access.ts`).
   Non-members get the same "not found" as a missing workspace.
2. **The registry has no public route.** `RegistryDO` trusts its caller, so the Worker reaches
   it (`registryFor`) only after that membership check, in the jurisdiction D1 notes for the
   workspace: the same name elsewhere is another, empty object, so never `getByName` on the
   binding itself ("Where a workspace lives" in `docs/architecture.md`). It still validates every input against
   the schemas in `packages/model`. Conversations (`ConversationAgent`) have no public route
   either: `apps/web/src/server/chat.ts` checks the session, the membership and that the
   conversation is the caller's, then passes the request on without its cookies. The Runs
   pages read a trace (`runTrace`) only for a run the caller may see. A backup Worker, such as
   Gateweave Backup's, reaches both only through the named `Backup` entrypoint
   (`apps/web/src/server/backup.ts`), which has no route: a service binding from a Worker in the
   same account is its access. It reads only what D1 and the registry list, and sends only reads,
   which the object checks and always rolls back (`packages/registry/src/backup.ts`). The daily
   run moves a workspace into the deployment's jurisdiction and forgets its sealed copies after
   seven days through the objects' `move…` methods (`apps/web/src/server/move.ts`); account erasure
   can also forget a sealed conversation.
3. **Registry writes stay synchronous.** Each runs inside `ctx.storage.transactionSync` with
   Drizzle's sync API (`.get()`, `.all()`, `.run()`), so it applies whole or not at all. Never
   `await` in the middle of a write. A scan awaits GitHub first and writes after, in a
   transaction of its own. Durable Object SQLite binds at most 100 parameters per
   query: join, or loop, instead of passing a list of ids to `inArray`.
4. **Server code never reaches the browser bundle.** In server functions, import server modules
   dynamically inside the handler, as `apps/web/src/lib/session.ts` does.
5. **One Better Auth instance is kept per isolate, built on first use and kept once its setup has
   finished** (`getAuth()`). workerd forbids I/O in global scope, and `test/startup-logs.test.ts`
   fails if a cold start logs an error. It also settles a promise only in the request that made
   it, so an instance kept earlier would fail every request after one cancelled during its setup.
6. **Migrations are append-only.** Generate them with Drizzle Kit and commit them. Never edit a
   migration that has been merged. Follow `.claude/skills/schema-change/SKILL.md`.
7. **GitHub installation ids are not trusted until GitHub vouches for them.** Anyone can call
   the setup URL with any id. Link an installation to a workspace only after a user token shows
   the person can reach it, as `apps/web/src/server/github/flow.ts` does, and act on webhooks
   only after their signature checks out.
8. **Secrets stay local.** Never commit `.dev.vars` or print its contents. Secrets the app holds
   for workspaces (model keys, environment-set secrets, which MCP servers' headers name) are
   sealed with `packages/registry/src/secrets.ts` before they are stored, opened only in the
   registry when a request needs them (a chat turn gets its key from `beginTurn`, in memory), and
   never sent to the browser, to files or to prompts and logs. Members see a key's last four
   characters, and which secrets of an environment set have a value, never the value.
