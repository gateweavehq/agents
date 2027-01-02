# Changelog

Notable changes to Gateweave Agents, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org). Until 1.0, any release may change how things work:
read its entry before updating a self-hosted copy.

Each version's [GitHub release](https://github.com/gateweavehq/agents/releases) carries the same
notes. Publishing a release deploys it to Gateweave Cloud.

## [0.49.14] - 2027-01-02

- A flow step can ask an agent
- Every browser test worker gets its own server
- Let the checks run on Depot when CI_RUNNER says so
- Load one browser for the browser tests
- Pages for flows, their steps and their runs
- Press Send in the chat tests as a person does
- Run the packages' tests side by side
- Stop a run, delete a flow, keep unsaved changes
- Store flows, their versions and their runs
- Tests that could not fail now notice broken access rules
- The engine, off until FLOWS is set

## [0.49.13] - 2027-01-01

- Search finds words in any order and with or without accents, in Ctrl K, the sign-up list and the tool calls.
- Search engines list only the pages anybody may open, and shared links show the right title and description.

## [0.49.12] - 2027-01-01

Somebody who is stuck finds the people who run the server, and a run that worked is no longer lost when its report is.

### Added

- **Where to ask for help.** Where the server names its legal notice, a page that failed to load, a refused sign-in, the
  request for a new password and the mails about an account point to it. Without it every page and mail reads as before.

### Fixed

- **A run's end and its pull request** are kept and sent again for about a day when the first report fails, so a run that
  worked no longer turns into an interrupted one.
- **`/health/jobs`** shows when runs fail in a row for a fault of the server's own: its AI Gateway address, its Workers AI
  token or a sandbox that does not start. A workspace's own key, model or credit is not counted.

All in [#745](https://github.com/gateweavehq/agents/pull/745) and [#746](https://github.com/gateweavehq/agents/pull/746).

### If you run your own

- No database migration and no new setting.

## [0.49.11] - 2027-01-01

Agents works from a phone, with the keyboard alone and with a screen reader.

### Fixed

- **Closing a dialog** gives the focus back to what opened it, a menu's button included, or to the section's heading when that
  is gone.
- **The phone's menu** takes the focus, closes with Escape and gives the focus back.
- **The chat says** when an agent is replying and when it has replied.
- **Send and Stop** are one button that keeps the focus. The second press of a double one no longer stops the answer just asked
  for.
- **Buttons that act on a row** say on which one.
- **A run that a restart cut short** says so, and is not run a second time by itself. A person's chat goes on as before.
- **A person can own 20 workspaces.** Those they already own stay.
- **Asking for a new password** has its own number of mails per address, and mail is counted once however the address is
  spelled. An account in its first day sends 10 invitation mails; more invitations still work as links.
- **An MCP client registration** of more than 16 KB is refused, and a client nobody allowed is removed after two days.
- **A page left open over an update** loads the new version by itself once, or says so and offers a reload. The text in a
  conversation's message box and in the agent editor is kept until it is sent or saved, and removed at sign-out.
- **Triggers and GitLab deliveries** are counted for the whole server, 300 in ten seconds from one network.

All in [#737](https://github.com/gateweavehq/agents/pull/737), [#739](https://github.com/gateweavehq/agents/pull/739),
[#740](https://github.com/gateweavehq/agents/pull/740) and [#741](https://github.com/gateweavehq/agents/pull/741).

### If you run your own

- No database migration and no new setting.

## [0.49.10] - 2027-01-01

Wikis stay within the workspace's spending caps, and an owner is invited only by an owner.

### Fixed

- **Model-key caps** now hold for wikis too. One that reaches a cap stops, keeps the pages it has and says why.
- **Owner invitations** can be made only by an owner, whichever way they are sent.
- **Applying a setup again** after a lost answer uses the pull request that is already open instead of opening a second one. A
  branch that holds other work is never written.
- **A run closed because its time was over** gives its sandbox budget back and writes its usage.
- **A renamed GitHub account** is shown under its new name.

All in [#733](https://github.com/gateweavehq/agents/pull/733) and [#734](https://github.com/gateweavehq/agents/pull/734).

### If you run your own

- No database migration and no new setting.

## [0.49.9] - 2027-01-01

Removing something from the library also ends what it held, and settings do what the panel says.

### Fixed

- **Environment sets and MCP servers** cannot be removed while an agent uses them, and the answer names those agents.
  Removing one deletes its stored secrets or its sign-in. One removed earlier is listed again until what it holds is ended.
- **Deleted conversations** whose clean-up failed are cleared later by themselves.
- **Questions first.** Disconnecting an MCP server and deleting a tool rule say what ends. For the last allow rule they say
  that every call is allowed again.
- **Spending caps.** A cap that is not a plain number allows nothing everywhere.
- **Telemetry.** A run is sent only to the endpoint it was queued for.
- **Notices about your account or spending** have a sending allowance of their own and count as told only once they went.
  They go to confirmed addresses.
- **Caps and budgets.** The mail that a cap is reached also goes when less is left than one turn needs. A changed cap is
  told anew.
- **The audit log** notes when GitHub suspends the app and when it lifts that.

All in [#728](https://github.com/gateweavehq/agents/pull/728), [#729](https://github.com/gateweavehq/agents/pull/729) and [#730](https://github.com/gateweavehq/agents/pull/730).

### If you run your own

- `AGENTS_DEVIN_TRACK_HOOK` and `AGENTS_DEVIN_TRACK_READ_TOKEN` are now in the settings table.
- No database migration.

## [0.49.8] - 2027-01-01

A short answer from GitHub no longer removes agents, and confirming an address now takes a press.

### Added

- **Read repositories.** A GitHub connection whose repositories could not be read says so, and a button reads them again.

### Fixed

- **Confirming an address.** The link in a verification mail opens a page, and the address is confirmed there by a press,
  in the account's own session or with its password. Links already sent keep working. Resetting the password of an account
  whose address was never confirmed also removes its other sign-ins and what apps were granted.
- **Agents in a repository** stay when GitHub answers only in part. The answer is asked for again.
- **GitHub and GitLab** calls have a time limit, and a merge queue entry survives a passing fault. A GitLab change without an
  answer says that it may have been made.
- **Signing out** starts a new page, so nothing an earlier account had loaded shows to the next one.
- **Invitations** count only while whoever sent them may still invite. Leaving a workspace or removing someone names what
  stays connected with that person's own account.
- **Workspace import** says its limits before you choose a file, and that a file was cut off when it was.
- **First steps.** An empty home page says what somebody who was invited does, a URL that is taken says so, and a model
  account without credit is named as such.
- **Pages** no longer fail for everyone after a visitor left while the first one loaded.
- **`/health/jobs`** shows when account mail is refused.

All in [#719](https://github.com/gateweavehq/agents/pull/719), [#720](https://github.com/gateweavehq/agents/pull/720), [#721](https://github.com/gateweavehq/agents/pull/721),
[#722](https://github.com/gateweavehq/agents/pull/722), [#723](https://github.com/gateweavehq/agents/pull/723),
[#724](https://github.com/gateweavehq/agents/pull/724), [#725](https://github.com/gateweavehq/agents/pull/725) and [#726](https://github.com/gateweavehq/agents/pull/726).

### If you run your own

- No migration and no new setting.

## [0.49.7] - 2027-01-01

Names in any script keep their letters, and dates say which day and year they mean.

### Fixed

- **Addresses and file names.** "Işık" became `is-k`. Turkish, Vietnamese, German and Nordic letters now become Latin ones
  in a suggested address, a setup's branch name and a prompt's file name. Existing addresses do not change, and the form
  says when a name has no Latin letter.
- **Search.** Memory and calls find "Işık" by `isik` and "Straße" by `strasse`, and words inside Chinese, Japanese and
  Thai text.
- **Call export.** Excel reads names in the CSV as they are written.
- **Initials** take a whole character, not half an emoji.
- **Dates.** "Recalled until" says in which time zone its day ends, downloaded files carry your day, and a date of another
  year names the year.

All in [#716](https://github.com/gateweavehq/agents/pull/716) and [#717](https://github.com/gateweavehq/agents/pull/717).

### If you run your own

- The memory index of a workspace is rebuilt once, by itself. No new setting.

## [0.49.6] - 2027-01-01

`GET /health/jobs` now says failed when a workspace's work fails item by item, and stays ok when one repository or receiver refuses.

### Fixed

- **Work that failed without a word.** When every scheduled run failed to start, every report or scan failed for the
  server's own key, or GitHub refused the server's token, the answer was still ok. It is failed now.
- **No false alarm.** A workspace's step counts from its second failure in a row and is clear again as soon as it works. One
  repository's, receiver's or installation's own refusal turns nothing red.
- **Daily jobs** are late after a day and an hour, no longer after two days.
- **Moves between regions.** Ones that keep failing no longer hold up the rest, and a workspace that has waited for more than
  seven days is reported. So is a workspace deletion that still fails a day on.

All in [#714](https://github.com/gateweavehq/agents/pull/714).

### If you run your own

- Migration `0022` only adds two tables and a column, and runs with the deploy. The version before still works on it. No new
  setting.

## [0.49.5] - 2027-01-01

One step that fails no longer stops the rest of the timed work, and you can watch the jobs from outside.

### Added

- **`GET /health/jobs`** says for each daily job when it last ran and whether it worked, and whether a workspace has
  reported a failed step: names, ages and states, nothing else. It answers 200 when all are well and 503 otherwise, so any
  monitor can watch it.

### Fixed

- **Schedules.** One schedule that could not be started held up the others in its workspace. Now the others run, and the one
  that failed says so on its trigger and waits for its next time.
- **Timed work.** A step that failed stopped the steps after it, and the workspace's next wake-up was not set. Each step now
  runs on its own and is tried again after five minutes.
- **Reports to Track.** A report that Track never took was deleted without a word. It is now kept for 30 days and shown on
  its run and its trigger.
- **GitHub events.** One that could not be handled is now in the workspace's audit log. It is not sent again by itself.

All in [#711](https://github.com/gateweavehq/agents/pull/711).

### If you run your own

- Migration `0021` and the registry's migration `0086` only add, and run with the deploy. The version before still works on
  them. No new setting.

## [0.49.4] - 2027-01-01

One press makes one: triggers, runs, invitations and members.

### Fixed

- **Triggers.** A trigger form sent again after a lost answer made a second trigger, and a schedule then ran its agent
  twice each time. The same form now gives the trigger there is.
- **Replay and Run again.** One press starts one run, also when the request is repeated.
- **GitLab connections.** The same connection sent twice was kept twice. Connecting a GitLab with the account and token it
  is already connected with is now refused.
- **Invitations and members.** There is one open invitation for an address and one membership for a person. The request
  that comes second is told "already invited" or "already a member". An invitation that ran out makes way for a new one.

All in [#708](https://github.com/gateweavehq/agents/pull/708) and [#709](https://github.com/gateweavehq/agents/pull/709).

### If you run your own

- Migration `0020` and the registry's migration `0085` run with the deploy. If your database holds two memberships of one
  person, the one with the most rights stays and the other is deleted. Of two open invitations the one that lasts longest
  stays, and the others are marked canceled.
- No new setting.

## [0.49.3] - 2026-12-31

Sign-in and account buttons say so when the connection drops, instead of staying busy without a word.

### Fixed

- **A request without an answer.** When a sign-in, sign-out or account request got no answer, for example without a
  connection, the button stayed busy and the page said nothing. It now says so and can be pressed again. A sign-out that
  failed no longer looks like one that worked. ([#706](https://github.com/gateweavehq/agents/pull/706))
- **Deliveries of quiet triggers.** Old deliveries were deleted only when the next one arrived, so a trigger that went
  quiet kept them. They are now deleted after seven days. ([#705](https://github.com/gateweavehq/agents/pull/705))

### If you run your own

- No migration and no new setting.

## [0.49.2] - 2026-12-31

A visitor who leaves early can no longer cause errors for others.

### Fixed

- **Errors after a cancelled page.** When someone left while the server was still setting up, sign-in, connecting GitHub,
  the code tools and calls to GitHub could fail for later requests of the same server instance.
  ([#700](https://github.com/gateweavehq/agents/pull/700), [#701](https://github.com/gateweavehq/agents/pull/701))

### If you run your own

- No migration and no new setting.

## [0.49.1] - 2026-12-31

Safer imports and mails.

### Fixed

- **Workspace import.** A file whose ids or names are longer than the app itself writes is refused before anything is
  stored. ([#697](https://github.com/gateweavehq/agents/pull/697))
- **Track connect notice.** It is worded from our own records only.
- **Invitation emails.** Each email counts towards its sender's 100 a day, also when an invitation is sent again. More
  invitations still work as links. ([#698](https://github.com/gateweavehq/agents/pull/698))

### If you run your own

- No migration and no new setting.

## [0.49.0] - 2026-12-31

Setups can now go to GitLab repositories as merge requests, and many messages say what Agents really does.

### Added

- **Apply a setup to a GitLab repository.** Agents opens a merge request, as it opens a pull request on GitHub. The
  token needs the `api` scope and the Developer role. This was tested against a stand-in for GitLab, so try it in a
  test project first. ([#691](https://github.com/gateweavehq/agents/pull/691))

### Fixed

- **Removing an agent** also removes its schedules and triggers. Those that earlier removals left behind are deleted
  once. ([#695](https://github.com/gateweavehq/agents/pull/695))
- **Inviting someone again with another role** uses the new role. The earlier invitation ends, and its link stops
  working.
- **A budget that is nearly used up** says how much is left and what one turn needs, not that it is used up.
- **A mail about a passed limit** reaches each owner once, also when one address failed.
- **A verification link that failed** says why, and offers a new one.
- **Assistants you allowed** shows what each one can read and do.

### Switched off until you turn it on

- **Bring a workspace's setup into a new workspace.** With `AGENTS_WORKSPACE_EXPORT=1`, owners and admins import the
  file they exported: a dry run first, then agents, teams, setups, MCP servers and environment names. Keys and
  conversations are never in it. ([#692](https://github.com/gateweavehq/agents/pull/692),
  [#694](https://github.com/gateweavehq/agents/pull/694))

### If you run your own

- No D1 migration.
- After going back to 0.48.0, deleted triggers of removed agents stay deleted.

## [0.48.0] - 2026-12-31

Chat replies can show a table, bars and a button that asks before it acts. Notes say where they come
from. Several larger parts are in place but switched off until a deployment turns them on.

### Added

- **Tables and bars in a chat reply.** An agent can answer with a table or a simple bar chart. While the
  reply arrives you see a calm placeholder instead of half-written data.
  ([#680](https://github.com/gateweavehq/agents/pull/680))
- **A button for the next step.** A reply can offer to start a chat with another agent of the workspace or
  to open one of its pages. Pressing it first says what will happen; nothing starts without your yes.
  ([#682](https://github.com/gateweavehq/agents/pull/682))
- **Notes with evidence.** An agent can keep the link, commit, issue or page a note comes from. The Memory
  page shows it, and says so when there is none. ([#678](https://github.com/gateweavehq/agents/pull/678))

### Switched off until you turn it on

- **Continue a pull request after a failed check.** With `CHECK_CONTINUATION`, an agent can work on its own
  pull request again when a check you named fails, 1 to 5 times. Each repository allows it separately.
  ([#675](https://github.com/gateweavehq/agents/pull/675),
  [#676](https://github.com/gateweavehq/agents/pull/676),
  [#677](https://github.com/gateweavehq/agents/pull/677))
- **More for code over MCP.** With `CODE_MCP`, clients can list folders, and with `CODE_MCP_PULLS` also pull
  requests. Owners and admins see on the repository's page who read its code.
  ([#683](https://github.com/gateweavehq/agents/pull/683),
  [#688](https://github.com/gateweavehq/agents/pull/688))
- **Take your workspace's setup with you.** With `AGENTS_WORKSPACE_EXPORT=1`, owners and admins download the
  configuration as one file. Keys and other people's conversations are not in it. Such a file can be
  checked before an import; the import itself is not there yet.
  ([#687](https://github.com/gateweavehq/agents/pull/687),
  [#689](https://github.com/gateweavehq/agents/pull/689))

### If you run your own

- The new migrations run by themselves and only add.
- You can go back to 0.47.0.

## [0.47.0] - 2026-12-31

A run that went wrong can be kept as a case and run again later, to see whether today's setup does
better.

### Added

- **Run a saved case again.** An owner or admin writes the case's message once on its run page and starts it again with today's
  setup. The run begins at the commit the case started from and changes nothing outside: no push, no
  pull request, no connected tools. If the commit is gone from GitHub, the run stops and is not counted
  as failed. Only a case whose run kept its setup and its starting commit can run again, so older runs
  cannot. ([#672](https://github.com/gateweavehq/agents/pull/672),
  [#673](https://github.com/gateweavehq/agents/pull/673))
- **See where a setup stands.** The page lists the case's runs, and the agent's page names saved cases that have
  not run with the current setup. A run that stopped
  early counts as run. Nothing starts by itself. ([#673](https://github.com/gateweavehq/agents/pull/673))

### If you run your own

- The new migrations run by themselves and only add.
- You can go back to 0.46.0. Saved cases stay, but they cannot be run again there.

## [0.46.0] - 2026-12-31

A rule can limit how often an agent uses a tool in a day, and a person keeps to one account at the
sign-in provider.

### Added

- **Daily limits for tool calls.** A rule on tool calls can now say how many calls each agent may make
  in a UTC day, and the rules page shows today's count. A call over the limit does not run. A call
  that runs and fails is counted, because it may still have done something. If the count cannot be
  checked, the call does not run. ([#667](https://github.com/gateweavehq/agents/pull/667))

### Fixed

- **The `apply` hint after `check` keeps your folder.** Copying it could write to the current folder
  instead of the one you checked. ([#594](https://github.com/gateweavehq/agents/pull/594))

### Security

- **One provider account for each person.** If you sign in through an OpenID Connect provider, a
  second provider account with the same address is refused, and the sign-in page says what to do.
  Joining a password account for the first time works as before.
  ([#668](https://github.com/gateweavehq/agents/pull/668))

### If you run your own

- Migration 0079 adds two tables and one column to each workspace's registry. It runs by itself.
- You can go back to 0.45.0, but it does not know daily limits: those rules stop working there.

## [0.45.0] - 2026-12-31

A scan reads JetBrains Junie projects, and a run that hit a limit shows the last lines of its log.

### Added

- **JetBrains Junie in a repository scan.** The scan finds a `.junie` project's instructions, rules,
  skills, commands, subagents and MCP servers. It only reads them: a setup does not write Junie files.
  Shared files such as `AGENTS.md` alone do not add a Junie agent.
  ([#655](https://github.com/gateweavehq/agents/pull/655))

### Fixed

- **A run stopped by the time limit or by a full memory shows the end of its log.** Before, the
  message named only the limit. ([#659](https://github.com/gateweavehq/agents/pull/659))

### Security

- `ws` 8.23.4 and `js-yaml` 4.3.3 close high advisories.
  ([#663](https://github.com/gateweavehq/agents/pull/663))

### If you run your own

- There is no migration, and no new variable, secret or binding.
- You can go back to 0.44.1, but it does not know Junie: its next scan removes the Junie agents and
  their access to code. After another update the agents come back, and a member has to give them that
  access again.

## [0.44.1] - 2026-12-30

### Fixed

- **A tool call that a Workers AI model prints as text is no longer shown as the answer.** The run now
  fails with a message that says what to do. The text is never carried out.
  ([#648](https://github.com/gateweavehq/agents/pull/648))

### If you run your own

- There is no migration, and no new variable, secret or binding, so you can go back to 0.44.0
  without losing anything.

## [0.44.0] - 2026-12-27

An evaluation says what it is for before its first run, and PostHog shows a run as one trace.

### Added

- A run without an evaluation says what an evaluation is for and how to start one. ([#643](https://github.com/gateweavehq/agents/pull/643))
- With the two PostHog settings set, the model and tool calls of one run arrive as one trace. No questions, answers or arguments are sent. ([#645](https://github.com/gateweavehq/agents/pull/645))

## [0.43.1] - 2026-12-27

The figures for PostHog that 0.43.0 promised now arrive.

### Fixed

- With the two PostHog settings set, the figures about model and MCP tool calls were never sent. They are now, and a failed attempt leaves a line in the log. ([#644](https://github.com/gateweavehq/agents/pull/644))

## [0.43.0] - 2026-12-27

Search reaches every page from the keyboard, chats have room on tablets, and self-hosters can send figures about model and tool calls to PostHog.

### Added

- **Search with Ctrl K.** Find pages, settings, projects, repositories, agents, teams and your own chats by name, from anywhere or with Search in the menu. ([#623](https://github.com/gateweavehq/agents/pull/623))
- **Figures for PostHog, off by default.** With `POSTHOG_AI_PROJECT_TOKEN` and `POSTHOG_AI_HOST` set, a deployment sends the model, tokens, cost, duration and kind of error of each model call. No question, answer, name or workspace is sent. ([#639](https://github.com/gateweavehq/agents/pull/639))
- The same two settings send the name, duration and result of each MCP tool call, without its arguments or its answer. ([#640](https://github.com/gateweavehq/agents/pull/640))

### Fixed

- An open chat has room between 768 and 1023 px: the menu and the conversations take turns there. On a phone, New leads to the choice of an agent. ([#629](https://github.com/gateweavehq/agents/pull/629))
- Times and numbers are written the same way by the server and the browser, so pages no longer draw twice. ([#631](https://github.com/gateweavehq/agents/pull/631))
- A run with more than 100 replays shows its totals again. ([#638](https://github.com/gateweavehq/agents/pull/638))

## [0.42.0] - 2026-12-26

Three screens are clearer: what a run did, what an agent answers in the chat, and what to do first in a new workspace.

### Added

- **First steps.** The Overview of a new workspace asks what you want to do first and shows the steps of that goal, with a button on the next one. A step is ticked when the workspace holds what it asks for, and a step you may not do names who can. ([#616](https://github.com/gateweavehq/agents/pull/616))
- **Plans, figures and choices in the chat.** An agent can show a plan, a few figures or a list of choices as a drawn part of its reply. It can only name parts of our own catalog: anything else stays plain text. A choice fills your message box, and you send it. Text from a person, a tool or a trigger is never drawn. ([#615](https://github.com/gateweavehq/agents/pull/615))

### Changed

- **The run page** shows steps, nested runs, test results and policy findings as cards of one kind. Long tool names stay inside their card, also on a phone. ([#613](https://github.com/gateweavehq/agents/pull/613))
- The message box grows with its text.

### Fixed

- **Searching the sign-up list and the MCP calls** no longer fails when the search is longer than 48 bytes. ([#619](https://github.com/gateweavehq/agents/pull/619))

### Internal

- Provider keys and spending caps, the Track setups, the review setup and row ids are checked with Valibot instead of zod. Each refusal says the same words as before.

### Upgrade

No migration in this release, and no new variable, secret or binding. Rolling back to 0.41.3 loses nothing but the changes above.

## [0.41.3] - 2026-12-26

A small release. A refused request no longer repeats what was sent.

### Fixed

- **Refusals name the field, not the value.** Since 0.41.2, when the server refused a request from the web app because a value had the wrong form, its answer to that browser contained the whole input. It now names the field and the rule only, in the words used before. [#606](https://github.com/gateweavehq/agents/pull/606)

### Internal

- The tools an agent calls, the MCP tools and the review findings are described and checked with Valibot instead of zod. What the model and every MCP client see is the same, compared over more than 5,800 recorded inputs. [#606](https://github.com/gateweavehq/agents/pull/606)

### Upgrade

No migration in this release, and no new variable, secret or binding. Rolling back to 0.41.2 loses nothing but the changes above.

## [0.41.2] - 2026-12-26

A small release. A check round that could not be verified is no longer called failed, and the chat loads less JavaScript.

### Fixed

- **"Not verified" instead of "failed".** When no check failed but the sandbox could not say whether the checkout was still the same commit, the round was reported as failed. The tool's answer, the evidence and the chat card now say that it was not verified. It still counts toward the three rounds of a run, so what is pushed and when a draft opens stay the same. [#598](https://github.com/gateweavehq/agents/pull/598)

### Changed

- **The chat loads less.** The part that shows an agent's Markdown drops from 50 to 27 kB (gzip). Replies look the same, and links are still limited to http and https. [#601](https://github.com/gateweavehq/agents/pull/601)

- **Sandboxes have Node 26.15.1**, instead of Node 24. pnpm and Yarn still come in the version a repository's `packageManager` names. [#604](https://github.com/gateweavehq/agents/pull/604)

### Internal

- Page addresses are read with Valibot instead of zod, with the same result for every recorded case. [#602](https://github.com/gateweavehq/agents/pull/602), [#604](https://github.com/gateweavehq/agents/pull/604)
- 29 tests send hostile text through the MCP tools' text fields. [#597](https://github.com/gateweavehq/agents/pull/597)
- Builds and tests run on Node 26, TypeScript is 7.1.2, and new package versions wait three days instead of fourteen. A security fix can be let in earlier by name. [#599](https://github.com/gateweavehq/agents/pull/599), [#604](https://github.com/gateweavehq/agents/pull/604)

### Upgrade

No migration in this release, and no new variable, secret or binding. Rolling back to 0.41.1 loses nothing but the changes above.

## [0.41.1] - 2026-12-25

A small release of fixes. New set-ups start from the current DeepSeek model, and evidence statuses that GitHub refuses are no longer sent again every hour.

### Changed

- **DeepSeek V4.1 Flash 1214 for new set-ups.** From 28 December 2026 Cloudflare serves requests for `deepseek-v4.1-flash-1017` with 1214, at the same prices. The review dialog, the Track connect step and the Track triage dialog now preselect 1214. Saved agents are not changed and keep working. [#595](https://github.com/gateweavehq/agents/pull/595)
- **A shorter way to a first answer.** The quickstart offers a workspace's own Anthropic, OpenAI or Google key before the Workers AI token. A copy turns sandboxes on by removing a mark in `wrangler.jsonc`; as the file stands, a deploy has no sandbox, as before. [#591](https://github.com/gateweavehq/agents/pull/591)

### Fixed

- **Statuses GitHub refuses.** When the GitHub App lacks the "Commit statuses" permission, each check evidence status failed and was tried again every hour without end. A refusal that a retry cannot heal now ends the job, is logged once, and that installation takes no new status jobs for a day. Other failures are still tried again. [#593](https://github.com/gateweavehq/agents/pull/593)
- **Connect Track.** When Track's MCP endpoint is off, the step says which setting to change. [#591](https://github.com/gateweavehq/agents/pull/591)
- **Sandbox idle minutes.** Settings › Models named 5 minutes even where `SANDBOX_IDLE_MINUTES` sets another number. It now shows the server's value. [#592](https://github.com/gateweavehq/agents/pull/592)

### Upgrade

No migration in this release, and no new variable, secret or binding. Rolling back to 0.41.0 loses nothing but the fixes above.

## [0.41.0] - 2026-12-25

A small release of fixes. A new workspace's overview now offers the quickstart's first run, every page has a tab title of its own again, and a failed Claude Code or Codex turn says why it stopped.

### Fixed

- **A new workspace's first run.** With no repositories, the overview offered only Connect GitHub or GitLab, though the quickstart's first run needs no repository. An owner or admin now also gets "Talk to an agent": choose a model, define an agent, open Chat. A member gets Open Chat and is told who defines agents and who connects repositories. Once agents exist, it says "Chat with your agents". The New agent dialog says that instructions are optional and links the library. [#586](https://github.com/gateweavehq/agents/pull/586)
- **Tab titles.** The workspace list, sign-in, the invitation pages and "Page not found" kept the tab title of the page before them, which a screen reader announces as the page's name. A page without a title of its own now shows "Gateweave Agents". [#584](https://github.com/gateweavehq/agents/pull/584)
- **Why a Claude Code turn failed.** When Claude Code's result carried a list of errors, the outcome said only that Claude Code could not finish. It now quotes those errors, with any key in them masked. [#585](https://github.com/gateweavehq/agents/pull/585)
- **Why a Codex turn stopped.** A Codex turn cut off by its time or memory limit after any warning blamed the warning. It now names the limit, and still quotes the warning when Codex stopped by itself. [#583](https://github.com/gateweavehq/agents/pull/583)

### Internal

- agents 0.36.0, @cloudflare/ai-chat 0.12.6, Wrangler 4.173.1, Miniflare 5.20261208.1, the Workers plugin for Vitest 1.11.3, Playwright 1.66.0 and @types/node 26.6.12. The MCP server package stays at 2.4.0, the version agents 0.36.0 pins, so it is not installed twice. [#579](https://github.com/gateweavehq/agents/pull/579)
- The review replay records the tokens, cost and time of each model call, per row and per run. [#581](https://github.com/gateweavehq/agents/pull/581)
- The lock repair says why it cannot go on when main no longer has a file it patches. [#578](https://github.com/gateweavehq/agents/pull/578)
- Docs-only: why Wrangler stays on Node.js, and how deployed copies build. [#580](https://github.com/gateweavehq/agents/pull/580)

### Upgrade

No migration in this release, and no new variable, secret or binding. Rolling back to 0.40.0 loses nothing but the fixes above.

## [0.40.0] - 2026-12-24

**Before you update a copy that Workers Builds deploys:** this release builds with Bun. If the build command under the Worker's Settings › Build starts with `pnpm`, change it to `npm run build` and the deploy command to `npm run deploy` first. Both also work with the release you run now. Otherwise the build stops and your copy keeps its old version. See [Updating](https://github.com/gateweavehq/agents/blob/main/docs/self-hosting.md#updating).

Agents is now installed and run with Bun 1.5 instead of pnpm. Agents itself works as before.

### Changed

- **Built with Bun.** `bun install` and `bun run deploy` take the place of `pnpm install` and `pnpm run deploy`, and `bun run wrangler` that of `pnpm wrangler`. The locked versions, the overrides and the patch are the same, and Node.js stays: Wrangler, the build and the tests run on it. A new version of a package still has to be 14 days old before an install takes it. See [docs/bun.md](https://github.com/gateweavehq/agents/blob/main/docs/bun.md). [#572](https://github.com/gateweavehq/agents/pull/572)

### Security

- **Stored values sealed with a key derived from `BETTER_AUTH_SECRET`.** Since 0.37.0, owners and admins see a notice on the Models settings page while a workspace still has values encrypted with a key derived from `BETTER_AUTH_SECRET`; 0.37.0 to 0.39.1 left this note out. Changing `BETTER_AUTH_SECRET` makes those values unreadable. Self-hosters should set a `SECRETS_KEY` and keep a copy of it securely: each such value is then sealed again with `SECRETS_KEY` the next time it is used. Keep `BETTER_AUTH_SECRET` unchanged until the notice is gone. See [The key that encrypts workspaces' secrets](docs/self-hosting.md#the-key-that-encrypts-workspaces-secrets). [#435](https://github.com/gateweavehq/agents/pull/435)

### Upgrade

Install [Bun](https://bun.com/docs/installation) 1.5 if you deploy from the command line, then run `bun install` and `bun run deploy`. The first `bun install` replaces what pnpm put in `node_modules`. There is no migration, and no new variable, secret or binding, so you can go back to 0.39.1 without losing anything.

## [0.39.1] - 2026-12-24

A corrections release: two small fixes in the interface, truthful sandbox timing on the agent page, and the guides corrected where they were wrong — above all about who pays for model usage. The sign-in library and the AI SDKs are updated.

### Fixed

- The agent page now says how many minutes this server actually keeps a sandbox awake while an agent is idle, reading the server's own `SANDBOX_IDLE_MINUTES` instead of naming the default. [#567](https://github.com/gateweavehq/agents/pull/567)
- Where sign-up is closed, the sign-in page asks for an invitation instead of offering a sign-up that cannot succeed. [#563](https://github.com/gateweavehq/agents/pull/563)
- When the settings page cannot reach the server, it says so instead of showing empty settings. [`fb2bb2c`](https://github.com/gateweavehq/agents/commit/fb2bb2c8)

### Documentation

- **Who pays for model usage, stated plainly.** A Workers AI model is billed to the Cloudflare account that `WORKERS_AI_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` name, by the token, on that account's bill; usage of a provider key a workspace adds is paid to that provider, never to Cloudflare. With `WORKERS_AI_DAILY_DOLLARS` set, each workspace may spend that much on Workers AI in a day (UTC), checked as each turn starts — a turn already let in can go past it. The guides previously said model usage is never on the Cloudflare bill, which is wrong for Workers AI. [#564](https://github.com/gateweavehq/agents/pull/564)
- Five smaller corrections in the same pass: the wiki Workflow's name is unique per account, so a second deployment must rename it too; the removed Workers AI models are written of in the past tense, as they no longer answer; and three smaller points. The Track guides name the settings menu Models. [#564](https://github.com/gateweavehq/agents/pull/564), [#566](https://github.com/gateweavehq/agents/pull/566)

### Internal

- **Sign-in library updated.** better-auth and its plugins move from 1.7.29 to 1.7.30, and the patch Gateweave carries on `@better-auth/oauth-provider` — which keeps the consent a token was granted under on the token itself — is ported to 1.7.30. `jose` 6.3.0 to 6.3.1. The AI SDKs for Anthropic, Google, OpenAI and MCP are updated, as are the smaller development dependencies. [#565](https://github.com/gateweavehq/agents/pull/565)
- Dependabot waits 14 days before proposing a version, matching the install-time minimum age. [#562](https://github.com/gateweavehq/agents/pull/562)

### Upgrade

No migration in this release, and no new setting or secret. The existing optional `AGENTS_MAIL_ORIGIN` is now listed in the self-hosting guide's settings table and in `.dev.vars.example`. Rolling back to 0.39.0 loses nothing but the corrections above.

## [0.39.0] - 2026-12-24

Gateweave Agents adds rules on MCP tool calls: a workspace can refuse or allow an agent's call by the input it carries, and each enforced decision is noted in the call's ledger. It also stages reading a repository's code and pull requests over MCP for people an owner or admin names. That work ships off: no tool reads code unless the deployment sets `CODE_MCP`. HTML pages now refuse camera, microphone, location, payment and USB access.

### Added

- **Rules on MCP tool calls.** On the MCP page, owners and admins can write rules that refuse or allow an agent's MCP tool calls by their input. A rule can name an agent, a server and a tool, and holds up to eight conditions on the input: equals, contains, prefix and exists, and their negations. Refuse rules always win. Once an allow rule matches a call's scope, a call in that scope that no allow rule accepts is refused; the page warns before the workspace's first allow rule is saved. A rule whose agent or server is removed, or whose tool leaves the server's accepted pin, goes inert and is shown struck through. Each workspace can have up to 100 rules. Every enforced decision is recorded on the call (`rule_id`, `rule_effect`); members cannot read rule conditions. This is a guardrail against mistakes, not a security boundary: a prefix match on a URL is not a host check. [#532](https://github.com/gateweavehq/agents/pull/532)
- **Reading code over MCP, staged and off.** A new OAuth scope, `agents:code`, is granted only when a client asks for it beside `agents` and the person approves it; it is never a default, and registration or a refresh does not add it. [#541](https://github.com/gateweavehq/agents/pull/541), [#542](https://github.com/gateweavehq/agents/pull/542)
  - **Opening a repository.** On a GitHub repository's page, the person who linked its installation, while still an owner or admin, can make it "Readable over MCP" and name readers. Any owner or admin can close it or remove a reader. A repository closes, and its readers are dropped, when it leaves the installation or is reached through another one. A member who leaves loses their grants. Four audit actions record these changes. [#540](https://github.com/gateweavehq/agents/pull/540), [#546](https://github.com/gateweavehq/agents/pull/546)
  - **The tools.** With `CODE_MCP=1`, a token with `agents:code` can use `list_code_repositories` and `read_file`. The pull request tools, `read_pull_request` and `read_pull_request_diff`, also need `CODE_MCP_PULLS=1`. They read branches, tags and pull request heads, never write, and return content as untrusted repository data. [#544](https://github.com/gateweavehq/agents/pull/544), [#545](https://github.com/gateweavehq/agents/pull/545), [#560](https://github.com/gateweavehq/agents/pull/560)
  - **Checks on every read.** Each read checks:
    - the caller's membership and grant;
    - that the installation is still linked by the person who opened the repository;
    - that this person is still an owner or admin;
    - that the repository is still reached through the installation it was opened under.

    Reads are limited per person and per day, recorded in a D1 audit table, and the records are pruned after 30 days. Only members can be readers today; named agents are shown as not reading yet. [#543](https://github.com/gateweavehq/agents/pull/543), [#547](https://github.com/gateweavehq/agents/pull/547)

### Fixed

- HTML pages send `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`. Agents uses none of these features, so nothing in use changes. Passkeys, the clipboard and notifications are not affected. [#556](https://github.com/gateweavehq/agents/pull/556)
- An expanded event payload on the Runs page can be scrolled with the keyboard and shows a focus outline. [#534](https://github.com/gateweavehq/agents/pull/534)

### Internal

- Dependencies must be 14 days old before an install accepts them, and the old exceptions are gone. The dependency audit fails closed on output it cannot read. 27 dependency updates, and `tsx`, which nothing ran, is dropped from the web app. [#555](https://github.com/gateweavehq/agents/pull/555), [#550](https://github.com/gateweavehq/agents/pull/550), [#528](https://github.com/gateweavehq/agents/pull/528), [#525](https://github.com/gateweavehq/agents/pull/525), [#537](https://github.com/gateweavehq/agents/pull/537), [#558](https://github.com/gateweavehq/agents/pull/558)
- Staging-only: the Devin dispatcher checks Track and provider evidence before resuming a session. [#533](https://github.com/gateweavehq/agents/pull/533)
- CI and deploy jobs can run on self-hosted runners when the repository variable `CI_RUNNER` is `self`. Four unused copied UI components are removed. pnpm 12.28.0. [#549](https://github.com/gateweavehq/agents/pull/549), [#548](https://github.com/gateweavehq/agents/pull/548), [#552](https://github.com/gateweavehq/agents/pull/552)
- Docs and test-only changes: [#531](https://github.com/gateweavehq/agents/pull/531), [#551](https://github.com/gateweavehq/agents/pull/551), [#529](https://github.com/gateweavehq/agents/pull/529), [#530](https://github.com/gateweavehq/agents/pull/530), [#538](https://github.com/gateweavehq/agents/pull/538).

### Upgrade

This version adds one D1 migration, 0019, and three Registry migrations, 0076 to 0078. `pnpm run deploy` applies the D1 migration before it deploys. The Registry migrations run inside each workspace's registry when it next wakes after the deploy. Finish workspace moves before deploying, because a registry frozen for a move refuses migration writes. Every migration only adds; none rewrites or removes a row.

- **Existing data.**
  - **D1 0019** adds an empty `code_mcp_audit` table.
  - **Registry 0076** adds an empty `tool_call_rules` table, and two empty columns on `tool_calls`. Earlier calls show no rule. A workspace has no rules until an owner or admin writes one, so tool calls behave as before.
  - **Registry 0077** adds an empty `code_readers` table and two empty columns on `repositories`. Every existing repository starts closed for reading over MCP.
  - **Registry 0078** adds one more column. It fills that column only for repositories already open for reading, and an upgrade from 0.38.0 has none.
- **New optional settings.** `CODE_MCP` (`1` offers `list_code_repositories` and `read_file`), `CODE_MCP_PULLS` (`1` also offers the pull request tools, and only together with `CODE_MCP`) and `CODE_MCP_OWNERS` (GitHub accounts named to clients that may read code). All are unset by default, which keeps reading code over MCP off. Nothing has to be set.
- **Rolling back to 0.38.0.** 0.38.0 runs on the new schema:
  - it applies no migration over newer ones;
  - it names its columns when it reads and writes;
  - it leaves the new tables alone.

  Its registry tests pass on a database migrated to 0078. The only extra failures are two tests that rewind the schema by hand and do not know the new tables. What you lose:
  - **Rules on tool calls are no longer enforced.** A refuse rule stops refusing, and an allow list stops closing.
  - The code-reading tools are gone. 0.38.0 ignores `agents:code` on tokens it accepts.
  - While old code runs, a workspace move refuses to start ("The two objects' tables differ"), so no data is lost. Moves resume after the newer version is deployed again.

  Never drop the added tables, columns or migration rows by hand.

## [0.38.0] - 2026-12-10

Gateweave Agents now pins the tools of each library MCP server: once a server's tools are first seen, a new or changed tool is kept away from the model until an owner or admin accepts it, unless the workspace chooses to accept changes automatically. Also new are a workspace-wide page of MCP calls, replaceable memory notes and a way to check whether a coding run's pull request matches an expected file.

### Changed

- **A library MCP server's tools are pinned.** The first successful check or turn connection of a server version records each tool's name, description and schemas as the baseline. After that, a turn offers the model only the tools whose live definition still matches the accepted one. A tool that is added, changed or removed is held out. Every member sees the difference on the MCP page; owners and admins accept it. An owner or admin can instead let the workspace accept differences automatically; that is off by default, and each such acceptance is logged as automatic. If the registry cannot record a server's first observation, none of its tools are offered on that turn. If a later observation cannot be recorded, the last accepted pin still applies. While a difference waits, the server's unchanged tools keep working. Editing a remote server keeps its pin when the transport and URL stay the same. A server whose tool definitions are too large to pin (a description over 2,000 characters, an input or output schema over 10,000 or not an object, all definitions over 100,000, or two tools with one name) now fails its MCP check and its turn connections. Tool lists are read across pages, up to 200 tools; a server that still offers more pages but returns a page with no new tools before reaching 200 fails. [#510](https://github.com/gateweavehq/agents/pull/510)

### Added

- **An MCP calls page.** It lists the workspace's gateway MCP calls newest first with agent, run, server, tool, outcome, timing and byte sizes, filters them, and exports the filtered rows as CSV. Arguments, results and error text are not copied into it. Owners and admins see every call; members see calls from runs they started. There is no retention limit yet; a call's row goes when its run is deleted. [#511](https://github.com/gateweavehq/agents/pull/511)
- **Memory notes can replace each other.** A note about a fact that changes, such as a URL, can carry a topic key and replace the current note for that key. Agents recall the newest trusted note in the chain. A replacement that waits for approval does not hide the older approved note until it is approved. Agents can also give a note an end date. [#487](https://github.com/gateweavehq/agents/pull/487)
- **Evaluation drafts gain a setup, an expected file and a check.** Owners and admins can see on a draft the instructions, provider, model and policies the first sandbox coding run used, when that run started from a trusted clean checkout. An owner or admin can set the expected content of one tracked file, and then ask the Run page whether the pull request head recorded by the run still matches it. The result is pass, fail, invalid or blocked; nothing is replayed, no model is called, and the file's content and path stay off the page. [#482](https://github.com/gateweavehq/agents/pull/482), [#484](https://github.com/gateweavehq/agents/pull/484), [#488](https://github.com/gateweavehq/agents/pull/488)

### Fixed

- Comparison evidence for a pull request that closes without merging is kept for 30 days and then removed, and is removed at once when the pull request merges. Close, reopen and synchronize webhooks now check the pull request's current state at GitHub first. [#473](https://github.com/gateweavehq/agents/pull/473)
- The web app's fingerprinted `/assets/*` files are sent with a long immutable cache lifetime, so repeat visits stop re-fetching them. Pages and other files are unchanged. [#523](https://github.com/gateweavehq/agents/pull/523)
- The web app retries a single database read that fails with `SQLITE_BUSY`, and never retries a write. [#505](https://github.com/gateweavehq/agents/pull/505)

### Internal

- Sandbox usage accounting moves out of `registry-do.ts` into the budget code, with no schema, migration, RPC or sandbox-meter change. [#526](https://github.com/gateweavehq/agents/pull/526) Other pieces of the registry coordinator move the same way: [#476](https://github.com/gateweavehq/agents/pull/476), [#483](https://github.com/gateweavehq/agents/pull/483), [#485](https://github.com/gateweavehq/agents/pull/485), [#489](https://github.com/gateweavehq/agents/pull/489), [#490](https://github.com/gateweavehq/agents/pull/490), [#491](https://github.com/gateweavehq/agents/pull/491), [#492](https://github.com/gateweavehq/agents/pull/492), [#493](https://github.com/gateweavehq/agents/pull/493), [#494](https://github.com/gateweavehq/agents/pull/494), [#495](https://github.com/gateweavehq/agents/pull/495), [#496](https://github.com/gateweavehq/agents/pull/496), [#497](https://github.com/gateweavehq/agents/pull/497), [#506](https://github.com/gateweavehq/agents/pull/506), [#507](https://github.com/gateweavehq/agents/pull/507), [#512](https://github.com/gateweavehq/agents/pull/512), [#514](https://github.com/gateweavehq/agents/pull/514), [#522](https://github.com/gateweavehq/agents/pull/522), [#524](https://github.com/gateweavehq/agents/pull/524).
- Staging-only work for a Devin session watchdog and dispatcher, and for rehearsing signed releases without a model: [#486](https://github.com/gateweavehq/agents/pull/486), [#498](https://github.com/gateweavehq/agents/pull/498), [#499](https://github.com/gateweavehq/agents/pull/499), [#500](https://github.com/gateweavehq/agents/pull/500), [#501](https://github.com/gateweavehq/agents/pull/501), [#502](https://github.com/gateweavehq/agents/pull/502), [#504](https://github.com/gateweavehq/agents/pull/504).
- CI now runs a dependency audit policy check, and the CLA check allows the maintainer's own Devin commits on branches in this repository. [#509](https://github.com/gateweavehq/agents/pull/509), [#515](https://github.com/gateweavehq/agents/pull/515). Test-only changes: [#503](https://github.com/gateweavehq/agents/pull/503), [#508](https://github.com/gateweavehq/agents/pull/508).

### Upgrade

This version adds eight Registry migrations, 0068 to 0075, and no D1 migration. They run inside each workspace's registry when it next wakes after the deploy; `pnpm run deploy` itself has no migration to apply. Finish workspace moves before deploying, because a registry frozen for a move refuses migration writes.

- **MCP pins start on their own.** Nothing has to be set up. Each library MCP server version gets its baseline on its first successful check or turn connection; until then none of its tools is trusted. After the baseline, a server that changes its tools needs an owner or admin to accept the change, unless the workspace turns on automatic acceptance. A server whose tool definitions are too large to pin (a description over 2,000 characters, an input or output schema over 10,000 or not an object, all definitions over 100,000, or two tools with one name) now fails its MCP check and its turn connections. Tool lists are read across pages, up to 200 tools; a server that still offers more pages but returns a page with no new tools before reaching 200 fails.
- **New optional settings.** `AGENTS_DEVIN_WATCHDOG`, `AGENTS_DEVIN_WATCHDOG_TOKEN`, `AGENTS_DEVIN_DISPATCHER`, `AGENTS_DEVIN_MESSAGE_SENDER`, `AGENTS_DEVIN_MESSAGE_SENDER_TOKEN` and `AGENTS_RELEASE_PILOT_SCRIPTED` are private and for staging pilots. `docs/self-hosting.md` says to leave the Devin ones unset in normal deployments. Nothing else has to be set.
- **Rolling back.** Registry migrations are additive, so older code leaves the new tables, columns and triggers in place. Rolling back turns MCP tool pinning off: older code offers every tool a server lists. It also stops recording MCP calls. After memory replacement exists, an older version can recall both a fact and its replacement. Before rolling back across this version, remove the replacement links, or keep the newer code running. Deleting the notes shown as replacing another, newest first, makes each older fact current again. To keep the newer facts instead, delete the older notes of each chain, oldest first, until the newest note no longer replaces another. Otherwise accept that an older version may recall both. Never drop the added columns or migration rows by hand.

## [0.37.0] - 2026-12-05

Gateweave Agents adds repository-scoped review for agent pull requests, optional budgets for your own model keys, and a paused connection for drafting replies from Gateweave Mail.

### Added

- **Review pull requests opened by your workspace's agents.** An owner or admin can configure a reviewer per repository. It reads the exact pull request head and leaves a GitHub comment. People still decide when to merge. Runs use the configured model key and sandbox budget. The published evaluation covers Claude Code with Claude Sonnet 5.5. [Setup and evaluation](https://github.com/gateweavehq/agents/blob/main/docs/pull-request-review.md)
- **Optional budgets for your own model keys.** Set daily or monthly caps, see refusals and usage, and compare the reported cost of successful runs where pricing is known. Optional per-turn sandbox reservations are controlled independently. [#371](https://github.com/gateweavehq/agents/pull/371), [#393](https://github.com/gateweavehq/agents/pull/393)
- **See GitHub checks on pull request cards.** Cards show draft state and check outcomes. Reconciliation can publish advisory check evidence for an exact pull request revision. Before making that check required, validate the merge-queue path and grant the GitHub App the documented permissions. [#452](https://github.com/gateweavehq/agents/pull/452), [#459](https://github.com/gateweavehq/agents/pull/459)
- **Prepare a Gateweave Mail drafting receiver.** Connect one inbox to a dedicated agent using a scoped Mail key and signed webhook. The receiver starts paused. After explicit activation it accepts new messages from that inbox and can create replies for human review. It rejects old and duplicate events. [#479](https://github.com/gateweavehq/agents/pull/479), [#480](https://github.com/gateweavehq/agents/pull/480)
- **Save an eligible run as an evaluation draft.** Workspace owners and admins can keep a removable reference to a finished top-level run. This records the case without replaying it or judging its result. Coding runs can also record the revision seen on a fresh checkout. [#478](https://github.com/gateweavehq/agents/pull/478)
- Copy a Chat reply as Markdown. [#410](https://github.com/gateweavehq/agents/pull/410), thanks to [@Smitpvt](https://github.com/Smitpvt).

### Fixed

- Password reset and workspace invitation handoffs are isolated. Review evidence is bound to the current repository, connection and consent. The review continuation and external read-only MCP facade remain staged capabilities.

### Upgrade

This version adds five D1 migrations and eighteen Registry migrations. Finish workspace moves before deploying. Outstanding plaintext reset links and incomplete Track or MCP sign-in handshakes must be restarted. Completed connections retain their stored credentials. Existing Mail-specific receivers are paused and require their sender secret again. Before reverting to a release without the Mail receiver guard, stop the matching Mail webhooks, pause the receivers and drain admitted work. Prefer a forward fix when MCP permissions have been revoked or narrowed since the upgrade.

## [0.36.0] - 2026-11-27

A server can now cap each workspace's sandbox minutes per UTC month with an optional
`SANDBOX_MONTHLY_MINUTES`, and the docs gain a quickstart, an MCP reference and two recipes for
using Agents from an AI client. This release has no migration. Gateweave Cloud does not set the
new limit yet.

### Added

- **A monthly cap on each workspace's sandbox minutes.** `SANDBOX_MONTHLY_MINUTES` counts a
  workspace's sandbox time per UTC month, including the idle minutes before each sandbox stops.
  ([#335](https://github.com/gateweavehq/agents/pull/335))
  - When the month's minutes are used up, a new turn that needs a sandbox is refused, and the
    message names the date the count resets. A turn under way is never cut: the check runs only
    when a turn begins.
  - When a turn that used a sandbox ends, the server checks the month's minutes. The first time
    in a month they reach 80% of the cap, and again at 100%, it emails the workspace's owners, on
    a server that sends email.
  - For a workspace that may use sandboxes, Settings > Models shows the month's sandbox minutes
    and, when a cap is set, the cap and the date it resets.
  - Unset or empty, there is no monthly cap. `SANDBOX_DAILY_MINUTES` and `SANDBOX_MONTHLY_BUDGET`
    work as before.
- **A quickstart** that goes from a fresh clone to a first agent on your own Cloudflare account.
  ([#340](https://github.com/gateweavehq/agents/pull/340))
- **An MCP reference page**, `docs/mcp.md`, with the scopes and a table of the tools `/mcp` gives
  an AI client, checked against the server by a test.
  ([#338](https://github.com/gateweavehq/agents/pull/338))
- **Two recipes for using Agents from an AI client**: finding where a repository handles
  something from its wiki, and running an agent from your editor.
  ([#339](https://github.com/gateweavehq/agents/pull/339))

### Internal

- The CLI is published from the `npm` environment, whose deployments accept only `cli-v*` tags.
  ([#337](https://github.com/gateweavehq/agents/pull/337))
- The contributing guide links the community rules and says how to claim an issue, and the pull
  request template asks which agent helped, for disclosure only.
  ([#336](https://github.com/gateweavehq/agents/pull/336))

### If you run your own

- **Update.** There is no migration, in D1 or in the workspace registry. The registry records
  each sandbox-minutes alert it sends in its Durable Object's key-value storage, so that each
  goes out once a month.
- **`SANDBOX_MONTHLY_MINUTES`** is optional. Unset or empty, a workspace has no monthly cap. A
  number of zero or more sets the minutes; any other value, such as a negative number or a word,
  allows none. "Sandboxes" in `docs/self-hosting.md` describes it, and the Settings table in the
  same file lists it.

## [0.35.1] - 2026-11-26

### Internal

- Each run's usage point in Analytics Engine now also counts the run's calls that would be
  refused if `TARGET_RULE` were `enforce`: in total, and by target kind (email, URL, IP). The
  counts are numbers only. The destinations stay in the workspace, on the run page. These counts
  decide when refusing becomes the default.
  ([#333](https://github.com/gateweavehq/agents/pull/333))

### If you run your own

- **Update.** There is no migration. If the usage dataset is bound, each run's point gains
  `double10` to `double13` after the existing fields, so queries that name the earlier fields
  keep working. "Usage across workspaces" in `docs/self-hosting.md` has a query that sums the
  counts by workspace and agent.

## [0.35.0] - 2026-11-26

Owners and admins can pause an agent, and an agent's runs on Gateweave Track issues can report
their state on the issue. Deleting a workspace or a conversation no longer leaves data behind
when a step fails: it is tried again until everything is gone. Tool calls with a destination
that came only from outside content are still only logged and counted on the run page; refusing
them by default, which 0.34.0 announced for this release, moves to a later one. This release has
one D1 migration, which `pnpm run deploy` applies, and four in the workspace registry, which add
tables and nullable columns.

### Added

- **Owners and admins can pause an agent.** The agent's page has Pause and Resume buttons, and
  the audit log records both. ([#331](https://github.com/gateweavehq/agents/pull/331))
  - A paused agent takes no new turn: a chat message, a trigger's delivery, an outside task or
    another agent's call is refused with a message that says it is paused.
  - A turn under way stops before its next model request, in Gateweave's own loop and in Claude
    Code, Codex or OpenCode in a sandbox.
  - Pausing needs no recent sign-in; resuming does. Keys and `/mcp` can do neither.
- **An agent's runs on Track issues can report back to Track.** An owner or admin connects a
  Track workspace and team under Track run reporting on the Agents page, and approves it in
  Track.
  ([#320](https://github.com/gateweavehq/agents/pull/320), [#321](https://github.com/gateweavehq/agents/pull/321), [#322](https://github.com/gateweavehq/agents/pull/322))
  - When a signed delivery from Track for an issue of that team starts a run, the run reports to
    the issue as queued, running, then passed, failed or cancelled, with a link to its run page.
    A run that cannot start says why, such as a usage limit.
  - A report Track does not take, through an outage, a rate limit or a server error, is tried
    again for up to 24 hours. Each try sends the state it was made with, so a late one never
    replaces a newer state. Disconnecting a destination drops its waiting reports.
  - The source's key is sealed in the workspace's registry, and admins see only which
    workspace and team it reports to.
- **An agent that edits its own checks opens a draft.** After the push, `open_pull_request` asks
  GitHub which files the branch changes. A modified, deleted or renamed test, a `package.json`
  whose scripts or other check settings differ, a file under `.github/`, a check script, or lint,
  type or test configuration makes the pull request a draft, and its "Checks run by Gateweave"
  section lists the paths. ([#323](https://github.com/gateweavehq/agents/pull/323))
  - Added files are never flagged, and neither is a changed dependency version.
  - When GitHub's comparison cannot be read, the pull request is a draft too.
  - An open pull request the agent updates is made a draft as well. This works with or without
    checks set on the repository.

### Changed

- **A sandbox stops 5 minutes after its conversation's last turn**, where it stopped after 15.
  Your account pays for those minutes, and on a short run they cost more than the work did. A
  follow-up turn within them still reuses the checkout and installed packages. The sandbox
  limits and each run's sandbox time count the same minutes, and `SANDBOX_IDLE_MINUTES` sets
  another number. ([#318](https://github.com/gateweavehq/agents/pull/318))
- **Track triage on Workers AI starts from DeepSeek V4.1 Flash**
  (`@cf/deepseek-ai/deepseek-v4.1-flash-1017`), where it started from Llama 4 Scout. In a check
  of seven Workers AI models it finished every run with valid tool arguments. The guide names
  Gemma 4 as the choice that costs about a fifth as much and is slower. An agent set up before
  keeps its model. ([#312](https://github.com/gateweavehq/agents/pull/312))

### Fixed

- **Deleting a workspace finishes even when a step fails.** Its objects were deleted in a hook
  that only logged a failure, so a conversation or registry that failed to go stayed, and nothing
  tried again.
  ([#319](https://github.com/gateweavehq/agents/pull/319), [#313](https://github.com/gateweavehq/agents/pull/313))
  - The deletion is noted in D1 together with the workspace's row, and the note stays until all
    of its data is gone. The daily run finishes two such deletions a run.
  - A conversation that fails keeps its registry, which is what lists it.
  - A moved workspace's old copy that refuses to be erased is tried again, not dropped.
- **Deleting a conversation erases what its sandbox kept**: the repository it cloned, what it
  pushed, and the Claude Code and OpenCode sessions. They stayed behind before. If the erase
  fails, the deletion fails too, and is tried again a minute later, then twice as long each
  time, up to a day.
  ([#313](https://github.com/gateweavehq/agents/pull/313), [#317](https://github.com/gateweavehq/agents/pull/317))
- **Two edits to one file in one step both stay.** A step's tool calls run at once, and a second
  `edit_file` on the same file overwrote the first, though both answered that they had replaced
  it. `write_file`, `edit_file` and `delete_file` on one path now run one after another.
  ([#315](https://github.com/gateweavehq/agents/pull/315))
- **`find_files` leaves out `.git` and git-ignored files**, as its description says, even with a
  glob such as `*`. `search` leaves out `.git` when it is given no glob.
  ([#316](https://github.com/gateweavehq/agents/pull/316))
- **A retried `open_pull_request` answers what the first call proposed.** In the same run, for
  the same branch, commit, title and body, it no longer runs the repository's checks again, or
  opens a second pull request when the first was merged or closed meanwhile.
  ([#314](https://github.com/gateweavehq/agents/pull/314))
- **A Workers AI model without prices no longer escapes `WORKERS_AI_DAILY_DOLLARS`.** Its runs
  counted nothing toward the limit. Where the limit is set, a turn on such a model is refused
  before it starts, and the refusal names the model; without the limit, it runs as before.
  ([#324](https://github.com/gateweavehq/agents/pull/324))

### Internal

- The tests of ready-made setups hold their MCP servers to an allowlist: HTTPS at
  `api.githubcopilot.com` only, reviewed commands, and a closed set of keys per server file.
  `setups/README.md` says what a maintainer reviews before merging a setup.
  ([#329](https://github.com/gateweavehq/agents/pull/329))
- Contributors claim an issue labelled `together` with `/claim` before opening a pull request,
  and a claim with no pull request lapses after 7 days.
  ([#325](https://github.com/gateweavehq/agents/pull/325))

### If you run your own

- **Update.** `pnpm run deploy` applies the D1 migration (`0013_workspace_deletion`, a new table)
  before the new code goes live. The four registry migrations (`0046` to `0049`: three new tables
  and three nullable columns) are in each workspace's registry and run by themselves when the
  workspace is next used; there is no step for you.
- **Data left by earlier deletions.** From the first daily run after the update, a workspace
  that is gone but still has a location row is taken as deleted, and its objects are deleted.
- **`TARGET_RULE` still defaults to `log`.** A call with a destination the agent learned only
  from outside content runs, and the run page counts it. Refusing such calls by default moves to
  a later release; to refuse them now, set `enforce`, as "Tool destinations" in
  `docs/self-hosting.md` says.
- **`SANDBOX_IDLE_MINUTES`** is optional: unset or mistyped it is 5, and it takes a number above
  0 and up to 300. Set `15` to keep the old behaviour.
- **Track run reporting** needs a Track that takes run reports, 0.47.0 or later. A report links
  to the run's page only when `BETTER_AUTH_URL` is set.

## [0.34.0] - 2026-11-20

Once a run has read outside content, the destinations of its tool calls are checked, and the run
page shows each call whose destination came from nowhere the agent trusts. This release only
records them; the next one refuses them by default. A Gateweave Track source reopening an
agent's issue now starts the agent again. This release has one migration in the workspace
registry, which adds two columns with defaults.

### Added

- **Tool destinations are checked once a run has read outside content.** Outside content is a
  trigger's event, a tool's result, or another agent's message. After a run has read any, each
  tool call's network destinations (hosts, email addresses and URLs in its arguments) should
  come from the person's task, the agent's settings or its allowed list.
  ([#308](https://github.com/gateweavehq/agents/pull/308))
  - **In this release the call still runs**, under the default `TARGET_RULE` of `log`. The run
    page counts the calls that would be refused, and the trace records the destination's kind
    and its host or domain, never the rest of the value.
  - **The next release refuses them by default**, with a tool error that names the value and how
    to allow it. Look at your agents' runs before then: an agent that rightly reaches addresses
    it reads, such as one doing outreach, needs them on its allowed list, or its option to allow
    any destination.
  - Owners and admins set each agent's allowed list (up to 100 addresses, `@domains` or hosts)
    and "allow any destination" in the agent form, and the audit log records both.
  - It catches the common shapes, not every one: `docs/architecture.md` lists what it does not
    read.

### Fixed

- **A Gateweave Track source reopening an agent's issue starts the agent again.** Track 0.44.0
  lets a product such as Gateweave Guard file issues as a source, and reopen one when its
  finding comes back. A trigger that takes only one member's issues let an update through only
  when the issue had just been assigned, so the agent was never asked to look again.
  ([#310](https://github.com/gateweavehq/agents/pull/310))
  - The ready-made agent's instructions now say what to do: find out why the fix did not hold,
    say so, and work on it again.
  - An agent set up before keeps its older instructions. It treats the reopen like an
    assignment and goes on from its earlier work. For the new section, bring its instructions up
    to date from
    [the current ones](https://github.com/gateweavehq/agents/blob/main/apps/web/src/server/track-work.md).
- **The Mail setup's copy of Mail's skill** describes Mail 0.4.0's sending rules.
  ([#309](https://github.com/gateweavehq/agents/pull/309))

### If you run your own

- **Update.** The migration is in each workspace's registry and runs by itself when the
  workspace is next used; there is no step for you.
- **`TARGET_RULE`** decides what happens to a flagged call: `log`, the default in this release,
  records it, and `enforce` refuses it. To refuse now, set `enforce`; see "Tool destinations" in
  `docs/self-hosting.md`.

## [0.33.0] - 2026-11-20

An MCP client can hand one of your agents a task and read the run's result, and a moved
workspace's old copies are erased once a week has passed since the move. This release has one
migration in the workspace registry, which adds a column with a default.

### Added

- **An MCP client can hand an agent a task and follow its run.** A new scope, `agents:run`,
  sits beside `agents` on `/mcp`. Tokens issued before keep working unchanged, and the consent
  page says what the wider scope allows.
  ([#300](https://github.com/gateweavehq/agents/pull/300), [#301](https://github.com/gateweavehq/agents/pull/301), [#302](https://github.com/gateweavehq/agents/pull/302))
  - With it, `run_agent` starts a run of an agent in the workspace. The agent must allow tasks
    from outside (off by default), and its per-minute and per-day limits count the run like a
    trigger's.
  - A client's `requestId` makes a retry find the run it already started.
  - `get_run` answers the run's state, steps, tokens and cost, and the agent's answer once it is
    written. It shows a run only to whoever the Runs pages show it to.
- **A turn that changed the repository sums it up under its reply**: each file changed, with
  lines added and removed, opening to its diff. Diffs are capped, and anything that looks like a
  secret is redacted before it is stored.
  ([#294](https://github.com/gateweavehq/agents/pull/294))

### Changed

- **A moved workspace's old copies are erased once a week has passed since the move.** When a
  deployment moves its objects into a jurisdiction, the old copies stay behind, sealed. The daily
  run now erases them:
  - **What goes:** the registry, the conversations and their sandboxes' saved keys.
  - **Only sealed copies.** Each object checks its own seal first, and a live one refuses.
  - **Over several runs if needed.** A workspace with many conversations finishes across runs.

  ([#306](https://github.com/gateweavehq/agents/pull/306))

### Fixed

- **Large answers from a connected MCP server no longer fill the conversation**: the model
  gets a bounded preview, and the trace records the full size.
  ([#298](https://github.com/gateweavehq/agents/pull/298))
- **Search results keep whole lines** when they are shortened, and say how many matches were
  left out. ([#299](https://github.com/gateweavehq/agents/pull/299))
- **The invitation page's buttons come back after a network error**, with an error you can
  retry. ([#303](https://github.com/gateweavehq/agents/pull/303))
- **Saving an agent's definition from an editor that is out of date is refused**, where it
  could overwrite someone else's newer change. ([#304](https://github.com/gateweavehq/agents/pull/304))
- **Only the owner and admin roles have admin rights.** A role Agents does not know, such as one
  added later, gets none. ([#305](https://github.com/gateweavehq/agents/pull/305))

### If you run your own

- **Update.** The migration is in each workspace's registry and runs by itself when the workspace
  is next used; there is no step for you.
- **Old copies.** From a week after a move, the daily run erases the old copies, at its next
  run; a copy it could not erase is tried again the day after. A deployment that never
  moved its objects into a jurisdiction has nothing to erase.

## [0.32.0] - 2026-11-19

The chat shows what an agent did, not only what it said, and what an agent writes on GitHub
says that an AI agent wrote it. There is no migration in this release.

### Added

- **A pull request an agent opens shows as a card in the chat**: title, repository, branch,
  files and lines changed, state, and a link. Reasoning shows collapsed. Messages from before
  render as they did. ([#282](https://github.com/gateweavehq/agents/pull/282))
- **The chat says what a turn is doing before its first words**, such as "Connecting tools",
  "Checking out the repository" or "Starting the sandbox", where it said "thinking…". ([#284](https://github.com/gateweavehq/agents/pull/284))
- **Each reply shows its run underneath**: steps, tokens and cost, with a link to the run's page,
  updated while the run is still going. ([#289](https://github.com/gateweavehq/agents/pull/289))
- **A delegated turn opens to the member's answer**: "Delegated to …" expands to what the other
  agent replied, with a link to its run. ([#292](https://github.com/gateweavehq/agents/pull/292))
- **Pull requests and commits an agent writes say that an AI agent wrote them**, to support
  the transparency rules of the EU AI Act, Article 50. A pull request ends with "Written and
  opened by `<agent>`, an AI agent in Gateweave Agents." and a machine-readable comment, after
  the checks section; nothing the model writes above it can hide or shorten it. Each commit
  carries the trailer `Assisted-by: Gateweave Agents:<model>` and the agent's bot identity as
  author and committer. Commits already on a remote are never rewritten, and a hook or a
  signing rule in the repository no longer stops a push. This cannot be turned off; a person's
  setup apply is unchanged. ([#295](https://github.com/gateweavehq/agents/pull/295))
- **A sandbox command's whole output is kept**: the turn sees a short preview, and the complete
  log is stored outside the checkout. ([#296](https://github.com/gateweavehq/agents/pull/296))

### Changed

- **Anthropic models use their own prompt cache** when called directly, which makes long turns
  cheaper; the run's trace records the tokens written to the cache as well as those read.
  ([#290](https://github.com/gateweavehq/agents/pull/290))

### Fixed

- **A run that reaches its step limit says so**, and keeps the last tool's result, where it
  looked finished. ([#291](https://github.com/gateweavehq/agents/pull/291))
- **`read_file` keeps its answers within the limit in bytes**, not characters, so text in
  languages with longer characters no longer overruns it, and it resumes from the first line it
  did not return. ([#293](https://github.com/gateweavehq/agents/pull/293))
- **`/mcp` answers an expired or wrong token with `error="invalid_token"`**, so an assistant
  knows to refresh it rather than sign in again. ([#285](https://github.com/gateweavehq/agents/pull/285))
- **Dependencies are updated**, Better Auth to 1.7.25 among them. ([#275](https://github.com/gateweavehq/agents/pull/275))

### If you run your own

- **Update.** Nothing else to do: no migration, variable or secret.

## [0.31.0] - 2026-11-19

Three things that were awkward when setting agents up: a broken MCP connection now says so, an
agent's model is chosen from a list, and a new library asset asks for its kind. There is no
migration in this release.

### Added

- **An MCP server whose OAuth connection has stopped working says "needs reconnecting"** on the
  MCP page and on the agents and teams that pin it. Before, the page went on saying it was
  connected, and the first sign was a run that failed. The page checks each such connection when
  it loads, at most once in five minutes per server (per agent, for a server whose headers use
  a value from the agent's environment); a check never clears a connection, and a
  provider that cannot be reached is reported as "could not check", not as broken.
  ([#274](https://github.com/gateweavehq/agents/pull/274))
- **An agent's model is picked from the provider's list**, with search, in the edit dialog as in
  the new-agent dialog. A saved model the provider no longer offers is marked. Typing an id still
  works. ([#273](https://github.com/gateweavehq/agents/pull/273))

### Fixed

- **A new library asset asks for its kind** and says what each kind is for, where the form
  preselected Skill. ([#272](https://github.com/gateweavehq/agents/pull/272))
- **Stored OAuth credentials of an MCP server are handled more strictly**, for runs as well as
  for the new check: they are given only to the server address they were issued for; they are
  cleared only if they are still the ones that were sent, so a late answer cannot erase a newer
  sign-in; a refresh that was already sent saves its new token even if its caller gave up; a
  sign-in left unfinished stops counting after ten minutes; and a tool call late in a long turn
  can still renew its token. ([#274](https://github.com/gateweavehq/agents/pull/274))

### If you run your own

- **Update.** After updating, open the MCP page: a connection that needs reconnecting now shows
  there.

## [0.30.0] - 2026-11-18

An agent's pull request can now be held to the repository's own checks before it exists. This
release has one migration in the workspace registry, which adds a column with a default.

### Added

- **Checks before a pull request.** An owner or admin can give a repository up to five check
  commands on its page, each one line, such as `pnpm check` or `pnpm test`. When an agent calls
  `open_pull_request`, the tool runs them in the sandbox on the committed tree before anything is
  pushed. If one fails, times out or cannot run, nothing is opened and the agent is told which
  failed, with the end of its output, so it can fix it and try again. After three failed rounds in
  a run the pull request is opened as a draft that says which check failed. If a run has used up
  its time for checks before that, the next call opens a draft that says the checks were not run.
  ([#267](https://github.com/gateweavehq/agents/pull/267))
- **The pull request says what ran.** Its description ends with a section written by the tool,
  not the model: each command, its exit code and how long it took. A copy of that section written
  by the model is removed. ([#267](https://github.com/gateweavehq/agents/pull/267))

### Worth knowing

- **The checks are a first line before CI, not a replacement for it.** The list of commands comes
  only from the repository's settings: an agent, a file in the repository or an issue's text
  cannot change it. What the commands run is the repository's own code, which the agent has
  edited, inside the agent's sandbox. ([#270](https://github.com/gateweavehq/agents/pull/270))
- A check may take ten minutes, the checks of one call twenty, and those of one run forty. The
  time counts as sandbox time.
- A repository with no checks behaves as before, and its pull requests gain no section.

### If you run your own

- **Update.** The migration is in each workspace's registry and runs by itself when the workspace
  is next used; there is no step for you.

## [0.29.0] - 2026-11-18

Library assets are easier to reuse in a coding agent, and a sign-in redirect stays on this site
even when its path contains dot segments. There is no migration in this release.

### Added

- **Copy the text of a library asset.** A stored prompt has a Copy prompt button, a Markdown file
  has Copy Markdown, and another stored text file has Copy file. An asset without stored content
  has no copy action. A failed clipboard write tells the person to select the visible text.
  ([#268](https://github.com/gateweavehq/agents/pull/268))

### Fixed

- **Sign-in cannot return to another site through a resolved path.** A path whose dot segments
  become `//example.com` or `/\\example.com` is refused after resolution. Ordinary same-site
  parent segments still work.
  ([#266](https://github.com/gateweavehq/agents/pull/266))

### If you run your own

- **Update.** No database migration or new environment variable is required.

## [0.28.3] - 2026-11-18

Cloudflare removes sixteen Workers AI models on 20 November 2026: Agents stops offering them and
says so when an agent still set to one runs. There is no migration in this release.

### Fixed

- **No list offers a Workers AI model that Cloudflare is removing.** The agent dialog, Connect
  Track and Settings › Models leave out the sixteen models that stop answering on 20 November
  2026, among them `@cf/moonshotai/kimi-k2.6`, which the triage guide recommended, and
  `@cf/qwen/qwen3-30b-a3b-fp8`. Work on Track issues now starts from
  `@cf/deepseek-ai/deepseek-v4.1-flash-1017` when the provider is Workers AI.
  ([#263](https://github.com/gateweavehq/agents/pull/263))
- **An agent whose model was removed says what happened.** Its run used to end with "Workers AI
  could not answer." It now says that Cloudflare removed the model and to choose another in the
  agent's settings. ([#263](https://github.com/gateweavehq/agents/pull/263))
- **A run's trace names the agent a turn was delegated to**, where it printed the agent's id.
  ([#262](https://github.com/gateweavehq/agents/pull/262))
- **A turn shows as running from the moment it is sent.** While a sandbox started, the chat looked
  idle and had no Stop button, and a stop pressed in those seconds was not heard. It now stops the
  turn. ([#262](https://github.com/gateweavehq/agents/pull/262))
- **The audit log's sentence for a pin move names both versions.**
  ([#262](https://github.com/gateweavehq/agents/pull/262))

### Changed

- **The ready-made Gateweave Mail setup's skill** follows Mail 0.2.0, where an agent sends on its
  own unless an owner or admin chooses a list or approval for everything, and gains the section on
  templates. A workspace that already added the setup keeps the skill it has until it adds the
  setup again. ([#264](https://github.com/gateweavehq/agents/pull/264))

### If you run your own

- **Change agents that run on a removed model before 20 November 2026.** The removed models are
  `@cf/moonshotai/kimi-k2.6`, `@cf/moonshotai/kimi-k2.7-code`, `@cf/zai-org/glm-5.2`,
  `@cf/zai-org/glm-5.3-flash`, `@cf/deepseek-ai/deepseek-v4-flash-0731`,
  `@cf/deepseek-ai/deepseek-v4-pro-0813`, `@cf/nvidia/nemotron-3-120b-a12b`,
  `@cf/qwen/qwen3-30b-a3b-fp8`, `@cf/qwen/qwq-32b` and seven older ones
  ([the full list](https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/)).
  Agents does not change an agent's model for you, because prices differ: open the agent under
  **Agents**, choose **Edit**, and pick another model.
- Until that day a run on Kimi K2.6 or Qwen3 30B still works, and still counts toward
  `WORKERS_AI_DAILY_DOLLARS`.

### Internal

- An agent's setting for working on files without a sandbox, kept dark.
  ([#259](https://github.com/gateweavehq/agents/pull/259))

## [0.28.2] - 2026-11-16

Fixes "Use vN" on an agent's page, which reset the agent's engine and memory. There is no
migration in this release.

### Fixed

- **Moving a pin to its latest version no longer resets the agent's engine and memory.** "Use vN"
  on an agent's page saved the whole agent from a list of fields that left out the engine and
  memory, so an agent running on Claude Code, Codex or OpenCode went back to Gateweave's own loop
  and its memory was turned off, without a word. Moving a pin is now its own call, which names the
  asset and the version and changes nothing else. Open pages keep the old behaviour until they are
  reloaded. ([#260](https://github.com/gateweavehq/agents/pull/260))

### Changed

- **The audit log says which pin moved.** Its entry names the asset and the two versions, where it
  used to list the fields of a whole save.
  ([#260](https://github.com/gateweavehq/agents/pull/260))

### If you run your own

- **Check agents whose pins were moved from the agent's page.** An agent with a sandbox that should
  run on Claude Code, Codex or OpenCode, or with memory on, may have been reset: open it and look
  at its engine and memory. In Settings › Audit log such a change reads as an agent updated with
  the engine or memory among its fields, at the time a pin was moved.
- **Reload open pages after updating.**

### Internal

- Two pieces for running an agent on a repository's files without a sandbox, which nothing uses
  yet: reading a tree and a file and making a commit through GitHub's API
  ([#257](https://github.com/gateweavehq/agents/pull/257)), and a store for those files in the
  conversation's own storage ([#258](https://github.com/gateweavehq/agents/pull/258)).

## [0.28.1] - 2026-11-16

Puts back a guard that v0.28.0 dropped by mistake, and lets the schema generator run again.
There is no migration in this release.

### Fixed

- **A server function's request from another origin is refused again.** The framework refuses
  such a request unless the browser says it comes from the app's own origin. v0.28.0 added a file
  that replaced the framework's default without listing that guard, so for some hours it did not
  run. The session cookie is `SameSite=Lax`, which browsers keep off another site's `POST`
  requests, and everything that changes something is a `POST`, so a page on an unrelated site
  could not act as a signed-in person in such a browser. A page on another host of the same site (another
  subdomain of the deployment's domain) could have, for what a workspace's pages change.
  ([#254](https://github.com/gateweavehq/agents/pull/254))
- **`pnpm auth:schema` runs again.** Since v0.28.0 it stopped with "Drizzle's session cannot be
  reached". Only this developer command was affected.
  ([#253](https://github.com/gateweavehq/agents/pull/253))

### If you run your own

- **If you run v0.28.0, update.**

## [0.28.0] - 2026-11-16

A server no longer needs a `SECRETS_KEY` set by hand before workspaces can keep their keys, and a
database failure no longer shows or logs a statement's values. There is no migration in this
release. **If you run your own server without a `SECRETS_KEY`, read the last section before
updating: this release turns secret storage on for it.**

### Added

- **Secrets without a `SECRETS_KEY`.** A server with no `SECRETS_KEY` refused to keep a model
  key, an environment secret or a GitLab token, which made adding one in the dashboard the first
  hand step after the Deploy button. Such a server now encrypts under a key made from
  `BETTER_AUTH_SECRET`, when that secret is at least 32 characters and varied enough. A
  `SECRETS_KEY` that is set is always the one used. Once one is set, values kept without it are
  encrypted again under it as they are next used.
  ([#250](https://github.com/gateweavehq/agents/pull/250))
- **From zero to a first pull request.** A page in the docs walks from the Deploy button to an
  agent's first pull request, with what each step needs and the times that were measured.
  ([#250](https://github.com/gateweavehq/agents/pull/250))

### Changed

- **A `SECRETS_KEY` that goes missing is named.** A workspace holding values encrypted with a
  `SECRETS_KEY` the server no longer has keeps nothing new and says that the key is missing,
  instead of asking for each value again. Putting the key back restores them.
  ([#250](https://github.com/gateweavehq/agents/pull/250))

### Fixed

- **A failed database query no longer carries its values.** When a query failed for good, the
  error held the statement and its values. A failed read of a session was logged with the
  session's token among them, and a failed read for a page showed them on the error page. The
  token alone does not sign anyone in: the cookie also carries a signature made with the
  server's secret. A failure now carries a reference only. The log has the kind of failure and
  the statement without its values under the same reference, and the page shows a plain sentence
  with it. To see whether a server ever logged one, search its logs for `Failed query:`.
  ([#249](https://github.com/gateweavehq/agents/pull/249))

### If you run your own

- **Without a `SECRETS_KEY`, this release turns secret storage on**, if your
  `BETTER_AUTH_SECRET` is long and varied enough. One secret then both signs sessions and opens
  what workspaces stored, and changing it makes all of that unreadable. Set a `SECRETS_KEY` for
  anything beyond a first try, or set `SECRETS_FROM_AUTH_SECRET=off` to keep storage off as
  before. [Self-hosting](docs/self-hosting.md#the-key-that-encrypts-workspaces-secrets) has both.
- **With a `SECRETS_KEY`, nothing to do.**

## [0.27.2] - 2026-11-15

A run that is still going opens on the first click, and a database read that fails in passing is
asked again instead of becoming an error page. There is no migration in this release.

### Fixed

- **Opening a run while it is still going.** A run that has not ended shows how long it has taken
  so far, read from the clock. The server and the browser read it at different moments, the page
  took the difference for a fault and drew itself again, and a click on a run in that moment
  opened nothing. The Runs page and a run's own page now keep what the server sent.
  ([#247](https://github.com/gateweavehq/agents/pull/247))
- **A page failing because one database read did.** When a single read from D1 failed, the page
  was an error although asking again would have worked. A plain read (one `SELECT` statement,
  which is what the app's pages send) that fails with one of the errors Cloudflare documents as
  passing is now sent up to three times, a moment apart. Everything else is sent once, as before:
  writes, a read that begins with `WITH`, several statements in one, and any other error. Each
  resend is logged by the kind of failure, never with the database's own message.
  ([#245](https://github.com/gateweavehq/agents/pull/245))

### If you run your own

- **Nothing to do.**

## [0.27.1] - 2026-11-15

An invitation's buttons no longer do nothing when pressed early. There is no migration in this
release.

### Fixed

- **Joining by an invitation on a slow connection.** Join, Decline and Switch account on the
  invitation page, and "Email me a link", work only once the page's script has run, but they
  looked ready before that. Pressed then, they did nothing and said nothing, and the person
  stayed on the invitation. They are now disabled until the page is ready, as the buttons on the
  sign-in page already were.
  ([#241](https://github.com/gateweavehq/agents/pull/241))

### If you run your own

- **Nothing to do.**

## [0.27.0] - 2026-11-15

Agents can keep notes between runs. A workspace has a memory that its people can read and
correct, and an agent with the Memory switch on can add to it and look things up. This release has
two migrations, in each workspace's own registry, which apply themselves.

### Added

- **Memory.** A workspace keeps short notes: facts, decisions and preferences, each with who or
  what wrote it, in which run, and when. An agent on the Gateweave engine with the new Memory
  switch on gets three tools: `remember`, `recall` (by keyword, in any language) and `forget`
  (only what it wrote itself). The switch is off for every existing agent. The new Memory page
  lists the notes with search and filters; every member can read them, and owners and admins can
  add, edit and delete them. ([#239](https://github.com/gateweavehq/agents/pull/239))
- **Notes from outside wait for a person.** An agent reads what outsiders wrote: an issue, a
  web page, a trigger's event. So what it notes is used at once only when a person's chat
  message started the run and the agent filed the note as its own or as about that person (the
  note's scope, which the agent chooses; what the text says is not judged). Anything it files
  under the workspace or a repository, and anything from a run a trigger started, waits
  on the Memory page until an owner or admin approves or dismisses it, and no agent recalls it
  before that. Recalled notes are handed to the model as notes with their source, never as
  instructions. ([#239](https://github.com/gateweavehq/agents/pull/239))

### Changed

- **The README opens with what it does for you**: assign an issue to an agent, get a pull
  request back, with a frame of one real run that links to its recording.
  ([#238](https://github.com/gateweavehq/agents/pull/238))

### If you run your own

- **Nothing to do** beyond updating. The registry's migrations (`0039` and `0040`, the notes and
  their search index) apply themselves when a workspace is next used. Notes are text in the
  workspace's own storage: no vector index and no new binding. What an agent notes in a chat is
  readable by every member of the workspace, which the agent form and the Memory page say.
  Deleting an account removes the notes filed as about that person and those agents wrote in
  that person's runs. It does not remove a note someone else wrote about the workspace that
  happens to name them: an owner or admin deletes those on the Memory page. The audit log keeps
  the first 80 characters of a note from when it was added and from each edit, except for notes
  filed as about a person, of which it keeps no text.

## [0.26.0] - 2026-11-15

Gateweave Track is connected in one step: choose what the agent is, approve it in Track, and it
is ready. No key or secret is copied by hand. This release has one migration, in each
workspace's own registry, which applies itself.

### Added

- **Connect Track in one step.** "Triage Track issues" and "Work on Track issues" used to take
  seven steps across the two products, with an agent's key and a webhook's secret copied between
  tabs. Now you choose the model (and, for work, the repository and the engine), press Connect
  Track, and approve in Track, where you pick the workspace and the team. Track makes the agent
  member and its webhook and hands their key and secret to this server alone, so neither is ever
  shown, typed or in an address. The agent, its Track tools and its trigger are then made
  together. Saying no in Track makes nothing. If anything fails after Track has made its part,
  this server asks Track to take it back, and when it cannot, it says exactly what may be left
  there and where to remove it. Only an owner or admin can connect, the approval is good for ten
  minutes and for the person who started it, and the audit log records the connection. It needs
  Gateweave Track 0.39.0 or later; for an older Track, "Set it up by hand" is the way it was.
  ([#236](https://github.com/gateweavehq/agents/pull/236))

### If you run your own

- **Nothing to do** beyond updating. The registry's migration (`0038`, an empty table for
  connections waiting to be approved) applies itself when a workspace is next used. The dialog
  starts with Gateweave Cloud's Track; for a Track you run, open "Another Track" and give its
  address.

## [0.25.1] - 2026-11-14

A run that a trigger started is readable: the event it came from is a card, not a wall of JSON.
There is no migration in this release.

### Fixed

- **A trigger's message is shown as an event.** A run started by a webhook or a schedule used to
  open with the trigger's prompt as if a person had written it: the whole event on one line, a
  code fence as plain characters, and long values running out of the bubble and off the page. It
  is now a card that says what was sent and by whom, with the issue as a link for a Gateweave
  Track event, and the event itself formatted in a closed section that scrolls. What the agent is
  told has not changed. Conversations from before this release are shown the same way.
  ([#233](https://github.com/gateweavehq/agents/pull/233))
- **Tool calls say what they acted on:** `read_file docs/roadmap.md`, not `read_file` six times.
  An argument that looks like a credential is never shown. A command shows only its program and,
  for a build tool or git, the one known word after it (`pnpm check`, `git status`), never what
  it was given: no pattern can tell a password from any other word.
  ([#233](https://github.com/gateweavehq/agents/pull/233),
  [#235](https://github.com/gateweavehq/agents/pull/235))
- **Links in messages** open only `http` and `https` addresses, and nothing in a message can
  widen the page. ([#233](https://github.com/gateweavehq/agents/pull/233))

### If you run your own

- **Nothing to do.**

## [0.25.0] - 2026-11-14

The public demo opens with a progress screen instead of a still login page, and its banner is now
a bar at the bottom. There is no migration in this release.

### Added

- **The demo shows what it is doing while it opens.** It takes about seven seconds to make a
  visitor's workspace, and the login page used to stay still the whole time. A screen now lists the
  real steps in order: a private account, the Acme workspace, three sample repositories, a team of
  three agents, their past conversations, and opening it on this device. The last two finish only
  when the server answers and the overview has rendered. It has a "Try again" when something
  fails, and honours reduced motion.
- **A demo bar and a welcome card.** The bar at the bottom says how long until the sandbox is
  deleted, starts over, and links to Gateweave Cloud, the repository and the self-hosting guide;
  it can be hidden for the tab. A card on the first visit suggests three things to try. Like the
  rest of the demo, both appear only when `AGENTS_DEMO` is `"1"`.
  ([#231](https://github.com/gateweavehq/agents/pull/231))

### Fixed

- **The overview no longer scrolls sideways on a phone.** The screen-reader text in the runtime
  table's cells widened the page to 849 px.
  ([#231](https://github.com/gateweavehq/agents/pull/231))

### Changed

- Dependencies updated, with Vitest held at 5.0.5.
  ([#227](https://github.com/gateweavehq/agents/pull/227),
  [#230](https://github.com/gateweavehq/agents/pull/230))

### If you run your own

- **Nothing to do.**

## [0.24.0] - 2026-11-13

Gateweave Agents has a public demo, and Gateweave Cloud's Worker runs near its databases in the
EU. There is no migration in this release.

### Added

- **A public demo** at [agents-demo.gateweave.com](https://agents-demo.gateweave.com). "Open the
  demo" gives each visitor a private workspace named Acme: three sample repositories with the
  coding agents a scan finds in them, a library, a setup with real drift, a wiki, a team of three
  agents and past runs with their traces. Agents answer from a script, never a model, and the chat
  says so. Email, keys, secrets, sandboxes, webhooks, triggers and sign-in are off. A sandbox is
  deleted after a day, and starts are limited per network. All of it stays off unless
  `AGENTS_DEMO` is `"1"`, which only Gateweave's `demo` environment sets.
  ([#226](https://github.com/gateweavehq/agents/pull/226))

### Changed

- **Gateweave Cloud runs its Worker near its databases.** They are in the EU and answer from
  Frankfurt, and a page from far away made its queries across an ocean, one after another. The
  Worker now runs near Frankfurt; static files still come from the nearest data center. Track did
  the same in its 0.35.3, where opening its demo from the US took 14 seconds instead of 23.
  ([#228](https://github.com/gateweavehq/agents/pull/228))

### If you run your own

- **Nothing to do.** Leave `AGENTS_DEMO` unset. If your database is far from your team,
  `docs/self-hosting.md` ("Keeping data in one jurisdiction") now says how to run the Worker near
  it.

## [0.23.0] - 2026-11-13

A server can now keep every workspace in one of Cloudflare's jurisdictions, and Gateweave Cloud
keeps its workspaces in the EU. This release has one D1 migration.

### Added

- **Workspaces in a jurisdiction.** Set `DURABLE_OBJECT_JURISDICTION` (such as `eu`) and each
  workspace's registry and conversations, with their chats, runs, traces and sealed keys, are kept
  in that jurisdiction, as are the sandboxes' Durable Objects, the sandbox meter and the rate
  limits. New workspaces are made there. The daily run moves older ones, three at a time: each is
  paused for a few seconds while its objects are copied and checked (ten minutes at most, should a
  move die half way), and one with a turn or a wiki under way waits for the next day. The copies it leaves behind are sealed and kept until the
  workspace is deleted. Sandboxes' containers are not bound by it: Cloudflare starts them wherever
  it has capacity. See "Keeping data in one jurisdiction" in `docs/self-hosting.md`.
  ([#223](https://github.com/gateweavehq/agents/pull/223), [#224](https://github.com/gateweavehq/agents/pull/224))

### Changed

- **Gateweave Cloud's workspaces are in the EU.** agents.gateweave.com keeps its workspaces in the
  `eu` jurisdiction, like its database since 0.22.1, and its repository wikis are written by a new
  Workflow made in the EU. Staging moved first.

### If you run your own

- **Nothing to do** unless you want a jurisdiction. The migration adds an empty table, and without
  the setting nothing moves. To keep repository wikis in the jurisdiction too, give the Workflow in
  `wrangler.jsonc` a `"jurisdiction"` and a new `name`.

## [0.22.1] - 2026-11-13

Gateweave Cloud's Agents now keeps its database in the EU. Nothing changes for a copy you run
yourself, and this release has no migration.

### Changed

- **Gateweave Cloud's database is in the EU.** agents.gateweave.com's D1 database (accounts,
  sessions, the list of workspaces) moved to one created with Cloudflare's `eu` jurisdiction, which
  guarantees where it runs and stores data. The old one was in Eastern North America. Everything was
  copied over, including what was written while the release deployed. Staging moved first.
  Workspaces' registries and conversations live in Durable Objects, which move separately.
  ([#220](https://github.com/gateweavehq/agents/pull/220), [#221](https://github.com/gateweavehq/agents/pull/221))

### If you run your own

- **Nothing to do.** The top level of `wrangler.jsonc`, which is what you deploy, is as it was; only
  the `cloud` and `staging` environments changed.

## [0.22.0] - 2026-11-13

Admins can now see who changed their workspace, and when. This release has one D1 migration.

### Added

- **Audit log.** Settings has a new Audit log page for owners and admins. It lists who invited,
  removed or promoted whom and who joined or left; who saved or removed a model key, set or removed
  a secret (by name, never its value) or changed an environment set or telemetry; who connected or
  disconnected GitHub, GitLab or an MCP server, and who changed a trigger or set up Track triage
  or Track work; who created, changed or deleted an agent, a team or a setup, and who had a setup
  open a pull request; and who deleted a project or a library asset. The newest come first. It
  names people as the server knows them now, so someone who deleted their account appears as
  "Deleted member". Entries are kept for a year. Chats, scans and runs are not in it.
  ([#218](https://github.com/gateweavehq/agents/pull/218))

### If you run your own

- **`pnpm run deploy` applies the migration** (`0011_audit_log`) before the new code goes live.
- The log holds the addresses invitations went to, for a year, and forgets one when that person
  deletes their account. If your privacy policy lists what Agents keeps, add it; see Audit log in
  `docs/architecture.md`.

## [0.21.0] - 2026-11-12

A backup Worker in the same Cloudflare account can now back up every workspace's registry and
conversations. There is no migration in this release, and nothing changes until such a Worker binds
to it.

### Added

- **A way in for backups.** D1 can be backed up from outside the Worker, but a workspace's registry
  and its conversations live in Durable Objects only the Worker's own code can read. The Worker now
  exports a named entrypoint, `Backup`, for a backup Worker such as Gateweave Backup's. It lists each
  workspace's registry and conversations, and runs a SQLite dump's reads in one, inside a
  transaction it always rolls back, so a backup sees one moment and can change nothing. It reads
  only what D1 and the registry still list, so a deleted conversation is never woken. It has no
  route: only a Worker in the same account with a service binding to it can call it.
  ([#216](https://github.com/gateweavehq/agents/pull/216))

### If you run your own

- **To back up your workspaces,** bind a backup Worker to the entrypoint
  (`"services": [{ "binding": "AGENTS_APP", "service": "<your Worker>", "entrypoint": "Backup" }]`);
  see Backups in `docs/self-hosting.md`. The copies hold people's conversations with agents: keep
  them as you keep the database.

## [0.20.0] - 2026-11-12

AI agents can ask a repository's wiki a question over MCP, at no cost to the workspace. There is no
migration in this release.

### Added

- **`ask_wiki_question`.** It takes DeepWiki's arguments: a repository, or a list of up to 10, and a
  question. It answers with the pages of their wikis that bear on the question, best first. No model
  runs on the server: the agent that asks reads the pages and answers, so a question needs no key
  and costs the workspace nothing. ([#212](https://github.com/gateweavehq/agents/pull/212))
- **`list_wiki_repos`.** It lists the repositories with a wiki in your workspaces, with how many
  pages each has and the commit it was written from.
  ([#212](https://github.com/gateweavehq/agents/pull/212))

### If you run your own

- **Nothing to do for this release.**

## [0.19.0] - 2026-11-12

A wiki of each repository, written with the workspace's own model key, and an MCP endpoint that AI
agents sign in to with OAuth to read it, with the tools DeepWiki has. This release has one D1
migration and one Durable Object migration.

### Added

- **Repository wikis.** An owner or admin has a wiki written for any repository the workspace
  connects, private ones included, on the new **Wiki** page or from a repository's page. They choose
  a model from a provider the workspace has a key for. Every member reads it: numbered pages with
  the source files each was written from, citations linked to those lines at the commit, and the
  model, tokens and estimated cost. `.devin/wiki.json` steers it as it steers DeepWiki. Writing again
  keeps the current wiki readable until the new one is done, and a wiki that can't be written says
  why. ([#210](https://github.com/gateweavehq/agents/pull/210))
- **An MCP endpoint for AI agents.** `/mcp` lets an AI agent work with Agents as the person who
  connected it. It signs in with OAuth, and the person approves it on a consent page. Its tools
  only read: `list_workspaces`, and `read_wiki_structure` and `read_wiki_contents`, which keep
  DeepWiki's names, arguments and answers. An agent set up for DeepWiki's MCP server reads a
  workspace's wikis unchanged. It never takes a browser's session cookie.
  ([#208](https://github.com/gateweavehq/agents/pull/208),
  [#210](https://github.com/gateweavehq/agents/pull/210))

### If you run your own

- **Deploying creates the wiki Workflow**, `gateweave-agents-wiki`, and applies D1 migration `0010`
  for the OAuth server. The workspace registries add their wiki tables when each one wakes.
- **`/mcp` needs `BETTER_AUTH_URL`.** Tokens are bound to one address, so without it `/mcp` answers
  404 and nothing else changes.
- **The workspace slugs `mcp` and `oauth` are now reserved**, so no new workspace takes them. The
  new routes would hide pages of a workspace that already has one, so check before you update:
  `SELECT slug FROM organization WHERE slug IN ('mcp', 'oauth')` on the D1 database.
- **Model usage stays the workspace's.** A wiki costs the workspace one model request to plan it and
  one per page, with its own key.

## [0.18.0] - 2026-11-11

The account that runs a server can now close sign-up and keep a list of who may make an account.
This release has four migrations, and nothing changes on a server until its owner changes it.

### Added

- **Sign-up by invitation, with a list.** The account that runs the server sees a section, **This
  server**, on its account page. Choosing **By invitation** there lets in only addresses on the
  owner's list (`ada@example.com`) or at a domain on it (`@example.com`, which covers that domain and
  not its subdomains), addresses with a pending invitation to a workspace, and, where the owner turns
  on **Trust**, anyone who signs in through the server's OpenID Connect provider. GitHub is never
  trusted that way. Everyone else is told the same words, however they come and whether or not the
  address has an account. The list holds up to 5,000 entries with notes, shows whether an account
  exists yet for each, and changing anything needs a sign-in from the last day. A trigger in D1 holds
  the same rule for any path that makes an account. ([#205](https://github.com/gateweavehq/agents/pull/205))
- **Ask for access.** If `SIGN_UP_REQUEST_URL` is set to an https address, the sign-in pages link to
  it as "Ask for access" while sign-up is by invitation. Gateweave Cloud points it at its waitlist.
  ([#205](https://github.com/gateweavehq/agents/pull/205))
- **A server always has an owner.** While sign-up is by invitation, the owner's account can't be
  deleted, since nobody else could open sign-up again. On an open server, deleting it passes
  ownership to the oldest account left. ([#205](https://github.com/gateweavehq/agents/pull/205))

### If you run your own

- **Nothing changes unless you change it.** An upgrade leaves a server with accounts open, with its
  oldest account as the owner. Deploying applies migrations `0006` to `0009`.
- **The list holds addresses of people who may not have an account yet.** The self-hosting guide says
  so, for your own privacy notice. ([#205](https://github.com/gateweavehq/agents/pull/205))

## [0.17.0] - 2026-11-11

A ready-made setup for Gateweave Mail, and applying a setup now merges into a repository's `.vscode/mcp.json` instead of
replacing it. There is no migration in this release.

### Added

- **A ready-made Gateweave Mail setup.** It adds Mail's skill and MCP server to a repository, for Claude Code, Codex,
  Gemini CLI, Cursor and GitHub Copilot, so their agents can read sign-up codes, wait for mail and send it. Adding it
  asks for your Mail's MCP address. The agent's key is read from `GATEWEAVE_MAIL_KEY` and never written to the
  repository. The setup has no instructions, so it leaves a repository's `AGENTS.md` and `CLAUDE.md` alone.
  ([#202](https://github.com/gateweavehq/agents/pull/202))
- **A setup can ask for an MCP server's address.** For a server that every install runs at its own address, an
  `askUrl` in `setup.json` makes the Setups page ask for it when the setup is added. The address is checked as one
  typed on the MCP page is. The CLI takes it as `--url <server>=<url>` from its next release.
  ([#202](https://github.com/gateweavehq/agents/pull/202))

### Fixed

- **Applying a setup no longer replaces `.vscode/mcp.json`.** It replaced the whole file, so the repository's other
  servers and its `inputs` were lost. Only the setup's own servers are merged in now, as in the other MCP files.
  ([#202](https://github.com/gateweavehq/agents/pull/202))

### If you run your own

- **Nothing to do for this release.**
- **CI's browser tests install Chromium alone** when Ubuntu's package mirror can't be reached.
  ([#203](https://github.com/gateweavehq/agents/pull/203))

## [0.16.6] - 2026-11-07

Whoever runs a server with no email can now help someone back in. There is no migration in this release.

### Fixed

- **A way back in without email.** Without email nobody could reset a forgotten password, and `/forgot-password` told
  them to ask whoever runs the server, who had nothing to do about it. The self-hosting guide now says how: find the
  person's `id` in a list, run one statement, and pass on the link it prints. The link works once, for an hour. Using it
  signs the person out everywhere, as a reset does with email. ([#196](https://github.com/gateweavehq/agents/pull/196))

### If you run your own

- **Nothing to do for this release.** Nothing changes on a server that sends email.
- **`CONTRIBUTING.md` now says where a newcomer can start.** ([#194](https://github.com/gateweavehq/agents/pull/194))

## [0.16.5] - 2026-11-07

People now hear by email when the tries at their password run out. There is no migration in this release.

### Security

- **An email when the tries at a password run out.** Whoever holds a copy of a session can use up the person's
  allowance, which keeps them from changing their password in settings for a while. They now get an email at the first
  refusal, saying what happened and what to do, at most once a day and only at an address they have verified. The
  refusal doesn't wait for it, and it is the same as before. ([#190](https://github.com/gateweavehq/agents/pull/190))

### If you run your own

- **Nothing to do for this release.** With no email set up, nothing changes.
- **The self-hosting guide now says where your database lives and how to choose.** A D1 database stays where it was
  made, so this is worth reading before your first deploy. ([#189](https://github.com/gateweavehq/agents/pull/189))

## [0.16.4] - 2026-11-07

Reading a session takes one trip to the database instead of two. There is no migration in this release.

### Performance

- **One query fewer each time a session is read.** Better Auth read the session, then the person, as two queries, and
  each is a trip to D1's primary from wherever the Worker runs: measured at about 19 ms from Frankfurt, 109 from
  Virginia, 240 from Tokyo and 290 from Sydney with the primary in Eastern Europe.
  ([#187](https://github.com/gateweavehq/agents/pull/187))

### If you run your own

- **Where your database lives matters more than this does.** A D1 database stays where it was created, and every read
  and write of a session goes there. Nothing to do for this release, but if your people are far from it, that is where
  the time goes.

## [0.16.3] - 2026-11-07

Tries at a password are now held per person where a session asks for one, and the account settings can end every session
at once. There is no migration in this release.

### Security

- **A stolen cookie could guess at the password from as many addresses as it could be sent from.** Better Auth counts
  per client address, at five tries a minute. Changing a password and deleting an account now also share an allowance
  per person: 10 at once, refilling over an hour, within 30 that refill over a day. Over it, they answer 429 with the
  code `TOO_MANY_PASSWORD_TRIES`, and the page says so in words. It is spent before the password is checked, so the
  right password counts too and is refused once it has gone. ([#184](https://github.com/gateweavehq/agents/pull/184))
- **"Sign out everywhere" in the account settings.** It asks for no password and ends every session of the account, this
  browser's too, because a stolen cookie may be a copy of this browser's and nobody can tell.
  ([#185](https://github.com/gateweavehq/agents/pull/185))

### If you run your own

- **Nobody can lock a person out with their address alone.** Only a request with a session for that account spends the
  allowance, and signing in is not part of it. Whoever holds the cookie can spend it, which keeps the person from
  changing their password in settings for a while. A password reset asks for no session, and signing out everywhere asks
  for no password.

## [0.16.2] - 2026-11-07

One auth route that no page uses is closed, and a test now notices when a Better Auth upgrade adds a route. There is no
migration in this release.

### Security

- **`/link-social` now answers 404.** It added another way into an account on a session alone, and no page uses it.
  Signing in goes on linking an account by itself where that is safe.
  ([#182](https://github.com/gateweavehq/agents/pull/182))
- **An upgrade can no longer open a route unnoticed.** A test lists every route that answers, and a new one fails until
  someone decides whether it stays open. ([#182](https://github.com/gateweavehq/agents/pull/182))

### If you run your own

- **If you call `/api/auth/link-social` by hand, it stops working.** Nothing in the app does.

## [0.16.1] - 2026-11-07

A chat left open stops once its person has left the workspace. There is no migration in this release, and updating is
recommended.

### Security

- **A chat left open went on working after its person left the workspace.** The check for membership ran only when the
  socket opened. Someone who left, or was removed, could go on getting answers from that tab, on the workspace's key and
  with its tools, until their session ended. Each message now needs them to still be a member, and sockets opened before
  updating are covered too. ([#180](https://github.com/gateweavehq/agents/pull/180))

### Fixed

- **A chat that can't go on now says so.** If its person was removed, the page says the conversation can no longer be
  used, puts the words back in the box and links to their workspaces. Before, the message ran its turn and the page then
  fell to "Workspace not found" with the words lost. ([#180](https://github.com/gateweavehq/agents/pull/180))
- **A chat whose socket dropped while its session ended no longer retries for ever.** A laptop that slept through it is
  the usual case. The page now asks the server why when a socket closes, and says the session ended before anyone writes
  to it. A dropped socket with nothing wrong reconnects as before.
  ([#180](https://github.com/gateweavehq/agents/pull/180))

### If you run your own

- **Nothing to set.** Each message on a chat socket already read the session from D1, and that read now also looks at
  membership.
- **`HEAD /api/chat/:slug/:conversationId` is new.** It answers whether a socket would open, with the same 401, 403 or
  404 the handshake gets, and reaches no conversation. A rule of your own in front of the Worker that allows only `GET`
  there would stop the page telling a closed chat from a dropped one.

## [0.16.0] - 2026-11-07

People can change their name and password on their account page, and a chat left open no longer loses a message when its
session ends. There is no migration in this release.

### Added

- **Your name and password on the account page.** Someone who signs in through GitHub or a sign-in provider has no
  password here, and the page says so. A name they change stays theirs: the provider's is read only when the account is
  made. ([#176](https://github.com/gateweavehq/agents/pull/176))

### Fixed

- **A chat left open lost messages once its session ended.** Changing a password in another tab was enough. The first
  message after it showed "WebSocket closed mid-stream" with the box already empty, and later ones showed Stop with no
  reply. The words now come back to the box. If the browser still has a session, the chat goes on with it and says the
  message was not sent, which one key press sends again. If it has none, the page says the session ended and links to
  sign-in, which comes back to the conversation. ([#178](https://github.com/gateweavehq/agents/pull/178))

### Security

- **A new password needs the current one, at five tries a minute.** The change emails the person and ends every other
  session, whatever the request asks, since whoever knew the old password may be the one asking.
  ([#176](https://github.com/gateweavehq/agents/pull/176))
- **A name is 1 to 100 characters, at sign-up too, and a rename changes nothing else.** Ten a minute.
  ([#176](https://github.com/gateweavehq/agents/pull/176))

### If you run your own

- **Anyone holding a session can now rename that account,** within the rules above. There is no setting for it.
- **On a server without email, the password email is not sent.** Everything else about the change still happens.

## [0.15.4] - 2026-11-07

Agents' pages now say what a browser may do with them. There is no migration in this release.

### Security

- **Pages sent no security headers,** so any site could put Agents in a frame under its own buttons, and a script that
  got into a page could load and send anything. A conversation shows what a model wrote, so that limit matters here.
  Every answer now gets `X-Content-Type-Options`, `Referrer-Policy` and, over HTTPS, `Strict-Transport-Security`. A page
  also gets `X-Frame-Options`, `Cache-Control: private, no-store` and a Content-Security-Policy with a nonce made for
  that response. ([#174](https://github.com/gateweavehq/agents/pull/174))

### If you run your own

- **A member's picture shows only from GitHub or your sign-in provider's own host.** From anywhere else, their initials
  show instead.
- **Leave Web Analytics' automatic setup and Rocket Loader off for this hostname.** A zone setting that adds scripts to
  a page does nothing here or gets in the way. See "Your own domain" in `docs/self-hosting.md`.
- **A browser that has seen `Strict-Transport-Security` keeps to HTTPS on that host for a year,** which sign-in already
  needed.

## [0.15.3] - 2026-11-07

Someone signing up can no longer choose the address of their picture. There is no migration in this release.

### Security

- **An email sign-up could set any picture address,** and other members' browsers then fetched it, which told that
  server when they were looking and from where. The sign-up form sends no picture, so it is now dropped. GitHub's and a
  provider's stay. Pictures already stored are not changed. ([#172](https://github.com/gateweavehq/agents/pull/172))

## [0.15.2] - 2026-11-07

Closes the account routes a stolen session cookie could use and the app does not. Self-hosted copies should update.
There is no migration in this release.

### Security

- **A stolen cookie could delete an account without its password.** Deleting an account asks for the password only where
  there is one, and Better Auth's `/unlink-account` removed a password on a recent session alone. On an account that
  also signs in with GitHub or a provider, a cookie under a day old could do both. The route is now closed.
  ([#170](https://github.com/gateweavehq/agents/pull/170))
- **A stolen cookie could try passwords.** `/verify-password` and `/change-password` took one from any session. The app
  has no use for either, and both are closed. ([#170](https://github.com/gateweavehq/agents/pull/170))
- **Other routes that any session could call and the app has no use for are closed:** `/update-user`, `/list-sessions`,
  `/list-accounts`, `/get-access-token`, `/refresh-token` and `/account-info`. An account keeps none of a provider's
  tokens, so the token routes had nothing to give. ([#170](https://github.com/gateweavehq/agents/pull/170))

### Changed

- **These routes now answer 404,** for anyone who called them by hand. The app has no page for any of them, and changing
  a password still goes through a reset. ([#170](https://github.com/gateweavehq/agents/pull/170))

## [0.15.1] - 2026-11-07

The members page no longer says an invitation was emailed before that is known. There is no migration in this release.

### Changed

- **A mail that fails to send now says why in Workers Logs,** with Cloudflare's error code and without the address. It
  used to log only a stack, with no reason. ([#168](https://github.com/gateweavehq/agents/pull/168))

### Fixed

- **The members page said an invitation had been emailed, though it couldn't know.** The mail goes in the background, so
  an invitation to an address that had bounced before looked sent when it wasn't. The page now says the mail is on its
  way and offers the link in case it doesn't arrive. ([#168](https://github.com/gateweavehq/agents/pull/168))

## [0.15.0] - 2026-11-07

People can delete their own account, and deleting a conversation no longer shows an error after it worked. This release
has two D1 migrations, which `pnpm run deploy` applies before the new code goes live. Neither changes a row. Between the
migrations and the new code, deleting a workspace answers an error and changes nothing, so try again after the deploy.

### Added

- **Delete your own account, on `/settings/account`.** The conversations you started go, with their messages and
  sandboxes, in every workspace you are in or leave from this version on. Your runs stay in each workspace's usage under
  "A former member", and hold no words. What you set up for the team stays with it, such as agents and the tokens you
  connected, so disconnect those first or revoke them at the service. If you are the only owner of a workspace, hand it
  over or delete it first. ([#164](https://github.com/gateweavehq/agents/pull/164))

### Changed

- **A workspace now keeps an owner in the database,** so two owners leaving at once can't leave it with none.
  ([#164](https://github.com/gateweavehq/agents/pull/164))

### Fixed

- **Deleting a conversation showed the error "destroyed" and stayed on the page, though the conversation was gone.**
  Deleting a workspace also logged a failure for each of its conversations. The object's own `destroyed` line stays in
  Workers Logs, since that is how it ends. ([#165](https://github.com/gateweavehq/agents/pull/165))
- **A scanned repository's file could stall reading its front matter.** A line of 200,000 blanks took about 23 seconds
  in Node when the front matter was not valid YAML. ([#166](https://github.com/gateweavehq/agents/pull/166))
- **CI's token is read-only by default.** ([#166](https://github.com/gateweavehq/agents/pull/166))

## [0.14.2] - 2026-11-07

A deployment with no `BETTER_AUTH_URL` now marks its cookies `Secure`. No migration.

### Fixed

- **Session cookies had no `Secure` on a deployment without `BETTER_AUTH_URL`.** The setting is optional, and without it
  a browser could send the cookie over plain HTTP, such as on the first request to a custom domain. Now it can't, unless
  this is local dev. Cookies keep their names, so nobody is signed out. Sign-in needs HTTPS on your own domain, as it
  already did with the setting, and the guide now says so. ([#162](https://github.com/gateweavehq/agents/pull/162))

### Changed

- **The README shows the product on its first screen,** with a recording in the reader's color scheme and the Deploy
  button. ([#161](https://github.com/gateweavehq/agents/pull/161))

## [0.14.1] - 2026-11-06

Branches now build on a copy made with the Deploy button, and a deployment without its secret no longer runs. No
migration.

### Fixed

- **Every push to a branch of a button's copy failed its build.** The button turns Preview builds on, and Wrangler will
  not build a Preview without a `previews` block in `wrangler.jsonc`. So each branch showed a failed build, Dependabot's
  included. Those builds now pass. (#159)
- **A deployment missing the database or `BETTER_AUTH_SECRET` now answers 503,** says why, and serves nothing else. A
  deployed Worker needs the secret to deploy, so this reaches a Preview given a database and no secret of its own.
  (#159)

### Changed

- **The self-hosting guide says what a Preview gets:** none of the Worker's bindings or secrets, where it used to say
  Previews share the database. It says how to give them what they need, and that Dependabot's pull requests on a copy
  are not needed. `update-copy` keeps Dependabot's file out once a copy has deleted it. (#159)

### Upgrading

No migration. If you gave a Preview a database, give Previews a secret of their own, or they now answer 503: `pnpm
wrangler preview base-config secret put BETTER_AUTH_SECRET`. Anyone with an account on such a Preview should treat its
sessions as forgeable until then.

## [0.14.0] - 2026-11-06

A copy made with the Deploy button can now update. Until now `git pull` refused there, so whoever pressed the button
stayed on that version. No migration.

### Added

- **`scripts/update-copy.mjs` brings a button's copy up to a release.** The button makes a copy in one new commit, with
  no history in common with this repository. The script takes the latest release into the copy as one commit and pushes
  nothing, and a copy can skip releases, however old it is. What the copy changed stays: the Worker's and database's
  names, the name in `package.json`, and having no workflows. Anything else that conflicts is named for you to fix. The
  self-hosting guide has the commands. (#157)

### Upgrading

No migration, and nothing changes for Gateweave Cloud or for a deployment from a clone, which keeps updating with `git
pull`. If you made your copy with the button, this is also how it gets v0.13.1's fix that keeps settings through a
deploy: read that entry first, because a limit set as a plain variable may already be gone.

## [0.13.1] - 2026-11-06

A server's settings now stay through a deploy, and a chat stops taking messages once its session has ended. If you set a
spending limit on a self-hosted server as a plain variable, read this one: it may have been gone since your last deploy.
No migration.

### Fixed

- **Settings made in the dashboard stay through a deploy.** Wrangler removes a plain-text variable it does not find in
  `wrangler.jsonc` unless `keep_vars` says otherwise, and ours did not. So every deploy took away what had been set as a
  Text variable, without a word. A limit that is not set is no limit, so `SANDBOX_MONTHLY_BUDGET` or
  `SANDBOX_DAILY_MINUTES` set that way stopped holding, with sandboxes still running. Secrets were not affected, and
  neither was Gateweave Cloud. (#155)
- **A chat stops taking messages once its session has ended.** A chat left open kept running on someone's authority
  after they signed out, had the session revoked, reset their password or were signed out through ID. Each message now
  checks the session first and the socket closes if it has gone. A turn already under way finishes, and an idle socket
  stays open until it sends something. (#154)

### Changed

- **Updated dependencies,** among them agents 0.32, ai 7.0.159, wrangler 4.156 and croner 11. `pnpm check` now fails
  when agents or `@cloudflare/ai-chat` resolves to more than one copy. (#143, #150, #152)
- **The self-hosting guide says where the Git account is on the Deploy form.** (#155)

### Upgrading

No migration. After updating, look through the Worker's variables in the dashboard and set again what has gone, first of
all any limits. A variable taken out of `vars` in `wrangler.jsonc` now stays on the Worker until someone removes it in
the dashboard, so taking a limit out of `vars` no longer lifts it by itself.

## [0.13.0] - 2026-11-05

A deployment can now link its legal notice, privacy policy and terms. Updating a self-hosted copy needs no migration,
and nothing changes until you set them. (#148)

### Added

- **Links to your legal pages.** Three optional settings, `LEGAL_NOTICE_URL`, `PRIVACY_POLICY_URL` and `TERMS_URL`, are
  linked from the pages around signing in, the workspace list and the workspace menu. With `TERMS_URL` set, the sign-in
  page also says that continuing means agreeing to them. Agents comes with no legal pages of its own and never links to
  Gateweave's. (#148)

### Upgrading

No migration. To show links, set any of the three addresses; see `docs/self-hosting.md`.

## [0.12.4] - 2026-11-05

Sessions and invitations past their time now go by themselves. Updating a self-hosted copy needs no migration and no
new setting.

### Fixed

- **What was past its time stayed.** Better Auth removes a session or a verification only when something looks it up, so
  one nobody came back for stayed for good, with the address and browser it came from, and an invitation kept the address
  it was sent to. A daily Cron Trigger now deletes them, in batches. Nothing anyone can see changes. (#146)

### Upgrading

Deploying creates the Cron Trigger, at 03:29 UTC, from `wrangler.jsonc`. If you keep your own copy of that file, add
`"triggers": { "crons": ["29 3 * * *"] }`, or the rows stay. It counts toward your account's limit of Cron Triggers. The
first run deletes everything already past its time.

## [0.12.3] - 2026-11-05

A Worker with nothing to do with Agents could use up the limits of every other Worker. Updating a self-hosted copy
needs no migration and no new setting.

### Fixed

- **One Worker could use up what another needs.** Every Worker on Cloudflare reaches Agents from one address, so its
  limits counted them all as one caller, and enough junk from any of them could stop a provider's logout or Track's
  deliveries to a trigger. A Worker is now counted by its zone, which Cloudflare sets and a sender cannot change.
  Anyone else is counted by their address as before, whatever they claim. (#144)

## [0.12.2] - 2026-11-04

Signing out at a provider could leave someone signed in here. Updating a self-hosted copy needs no migration and no
new setting.

### Fixed

- **A provider's logout could be lost.** If the provider stopped waiting for the answer, Workers cancelled the
  request and the session stayed. A logout that has arrived is now seen through. When Agents cannot fetch the
  provider's keys at that moment it answers 503 rather than 400, so that a provider can try again, and nothing ends
  until the token has been checked. (#140)

## [0.12.1] - 2026-11-04

Better Auth 1.7.16, a security release, so anyone running a copy should update. Updating a self-hosted
copy needs no migration and no new setting.

### Security

- **Better Auth 1.7.16.** Email verification and email-change links worked for an account other than the
  one they were issued to. Generic OAuth profiles are now bound to the ID token's subject, which signing
  in through an OpenID Connect provider rests on, and organization roles no longer take whitespace. (#138)

## [0.12.0] - 2026-11-04

People can sign in through any OpenID Connect provider, such as Gateweave ID, and three security
fixes, so anyone running a copy should update. Updating a self-hosted copy applies two D1 migrations,
one of which deletes the GitHub tokens earlier versions stored, and needs no new setting unless you
want the new sign-in.

### Added

- Set `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`, and the sign-in page gets a button for
  that provider, named by `OIDC_PROVIDER_NAME`. Without them nothing changes. An existing account links
  only when the provider says the address is verified and Agents has verified it too, none of the
  provider's tokens are kept, and a provider that is down costs only its own button. The provider can
  end sessions through back-channel logout, and signing out of Agents leaves someone signed in to
  their provider. A chat already open outlives its session, because the chat socket checks the
  session only when it opens. See "Sign in through an OpenID Connect provider" in
  `docs/self-hosting.md`. (#134)

### Security

- Every signed-in page carried the session's token in its HTML, where a saved page or anything that
  keeps a copy of the document would have it too. The cookie is `HttpOnly` to keep it from there, and
  no page reads it, so pages no longer get it. Better Auth's `/get-session` still answers a script
  with it, so this keeps the token out of documents, not out of reach of a script already running in
  the page. (#135)
- Signing in with GitHub stored GitHub's access token, unencrypted, in `account`. Nothing read it:
  the GitHub integration makes an exchange of its own. Agents now keeps none of them, and a migration
  deletes the ones already stored. (#136)
- The sign-in, sign-up and reset pages work only through their script. Pressed before it had run, on a
  slow connection for example, the browser sent the form itself as a GET, so the password landed in
  the address bar, the browser's history and any log of requests. Their buttons now stay disabled
  until the script has run. (#133)

## [0.11.0] - 2026-11-02

Workspaces can read GitLab repositories, from gitlab.com or a self-managed GitLab. Updating a
self-hosted copy applies a migration in each workspace's registry, which runs on its own, and
needs no new setting.

### Added

- Settings, GitLab connects a GitLab with an access token (`read_api` and `read_repository`),
  which is encrypted and never shown again. Its projects become repositories, scanned for agents
  and assets as GitHub repositories are, and a push webhook, whose secret token the page shows
  once, rescans the default branch on every push. Applying setups and sandboxes stay with GitHub
  repositories for now, and say so for GitLab ones. (#131)

### Fixed

- On a phone, the settings tabs scroll sideways; the last ones could not be reached. (#131)

## [0.10.0] - 2026-11-02

MCP servers that sign in with OAuth connect with a button instead of an API key. Updating a
self-hosted copy applies a migration in each workspace's registry, which runs on its own, and
needs no new setting.

### Added

- On the MCP page, an owner or admin can connect a remote server through its own OAuth sign-in,
  as the MCP authorization spec describes: the app finds the server's authorization server,
  registers itself as a client, and signs in with PKCE. Agents that pin the server then use the
  connection, and act on the server as the person who connected it, which the page says. The
  tokens are encrypted, never shown, and refreshed when the server stops taking them. A
  connection is only used at the URL it was made for, and "Disconnect" forgets it. (#129)

## [0.9.0] - 2026-11-02

Owners can delete a workspace, and a new workspace shows how to get going. Updating a
self-hosted copy needs no migration; `INVITATION_CONTACT` is an optional new setting.

### Added

- An owner can delete a workspace in Settings > Workspace, after typing its name. It deletes its
  members and invitations, its registry with its keys and secrets, and every conversation with
  its messages, traces and sandbox. The GitHub App installation stays on GitHub until someone
  uninstalls it there. (#126)
- `INVITATION_CONTACT`, an email address or an https URL, is where a workspace asks to be invited
  to Workers AI or sandboxes. Settings > Models links to it when they are by invitation, with the
  workspace's name and id in the message. (#127)

### Changed

- The empty Chat page tells an admin of a workspace with no model key to add one first, and
  links to Settings > Models. (#127)

### Fixed

- Deleting a workspace deleted its registry but left each conversation's messages, traces and
  sandbox behind, where nothing could reach them. (#126)

## [0.8.0] - 2026-11-02

Setups write GitHub Copilot and Devin files, and a server can offer Workers AI to the workspaces it
invites, within a daily limit for each. Updating a self-hosted copy needs no migration; the
Workers AI limits are optional settings (see below).

### Added

- Setups can target GitHub Copilot and Devin. Copilot gets `AGENTS.md`, its own path-specific
  instructions in `.github/instructions`, the shared `.agents/skills` and `.vscode/mcp.json`.
  Devin gets `AGENTS.md`; its MCP servers live in a file it keeps out of Git and its docs name no
  folder for skills, so a setup says those are not written for it. (#122)
- `WORKERS_AI_WORKSPACES` limits Workers AI to the workspaces a server invites (`sandbox` invites
  those `SANDBOX_WORKSPACES` invites), and `WORKERS_AI_DAILY_DOLLARS` limits what each may spend
  on it in a day (UTC), at its list prices. A turn past either is refused, saying why, and
  Settings > Models shows the day's spend. Gateweave Cloud invites its sandbox workspaces, up to
  $20 a day each, once its Workers AI token is set. (#123)

### Changed

- Settings > Models says Workers AI is offered to "this workspace" rather than "every
  workspace", since a server may invite only some. (#123)

## [0.7.0] - 2026-11-02

Two more coding agents in scans, MCP servers that run as a local command, run traces in your own
observability tool, replaying a run from a step, and usage across workspaces for whoever runs the
server. Updating a self-hosted copy applies migrations in each workspace's registry, which run on
their own, and needs no new setting; the usage events are optional (see below).

### Added

- Scans find GitHub Copilot (`.github/copilot-instructions.md`, path-specific instructions,
  prompt files, custom agents, chat modes, `.vscode/mcp.json` and skills) and Devin, which
  Windsurf became (`.devin/rules`, Windsurf's rules as legacy, global rules and
  `.devin/config.json`). Both are read-only: setups do not write them yet. (#116)
- An agent with a sandbox can use MCP servers that run as a local command, such as
  `npx -y @acme/mcp`: each turn starts the command in the conversation's sandbox and talks to it
  over its standard input and output. Its environment takes the agent's environment set's
  variables, never a secret, since the sandbox holds none: a server that names a secret is left
  out of the turn, saying which. (#118)
- Settings > Telemetry sends each run's trace to an OpenTelemetry endpoint over OTLP/HTTP, such
  as Honeycomb, Grafana or Datadog: the run, its model requests with GenAI attributes for model,
  tokens and cost, its tool calls and its team's calls, a team's turn as one trace. No message
  text and no tool input or output is sent; the endpoint's headers are encrypted. A failed send
  is tried again a few times, and the page shows how the last one went. (#119)
- On a run's page, "Replay from here" on a model request starts a new conversation with the
  run's conversation up to that request, answered by the agent as it is now, so a change to its
  instructions or model shows. The replay links back to the run, which lists its replays. Only
  whoever started a run may replay it, and owners and admins a trigger's run too. Runs from
  before this version, and runs of Claude Code, Codex and OpenCode, cannot be replayed. (#120)
- A server can bind a Workers Analytics Engine dataset as `USAGE` to get one event per run that
  ends, indexed by workspace, with its agent, model, tokens, cost and sandbox time, for charts
  and billing across workspaces; `docs/self-hosting.md` has the fields and a query. Gateweave
  Cloud binds one. (#117)

## [0.6.2] - 2026-11-02

A small fix to run traces, and a safer test dependency. Updating a self-hosted copy needs no
migration and no new setting.

### Fixed

- In a run of an agent whose engine is OpenCode, a tool call that a subagent's requests ran
  during, such as `task`, shows under the model request that called it, not under the subagent's
  last request. (#114)

### Security

- undici, which only local development and tests use through Miniflare, is updated to 7.30.1 for
  its advisories. Deployed Workers never included it. (#112)

## [0.6.1] - 2026-11-02

A security follow-up to v0.6.0: secrets stored before it are tied to their servers' address too,
and stay closed if that fails. Updating a self-hosted copy applies a migration in each
workspace's registry, which runs on its own, and needs no new setting. (#108, #110)

### Security

- A secret stored before v0.6.0 had no address yet, so until it was first used, an admin could
  point a server that names it at their own host and check it there. Each workspace now ties
  those secrets once, as it first starts after the update, to the address of the servers that
  use them. A secret whose servers sit at more than one address is marked as contested on the
  Environment page and goes only to one of those addresses until someone enters it again. (#108)
- If that one-time pass fails in a workspace, its secrets that have no address yet are refused
  to every address until someone enters them again, and the workspace's owners and admins see
  when it failed. A copy self-hosted from `main` between #108 and #110 whose pass had already
  failed is not closed after the fact: enter those secrets again. (#110)
- The registry no longer has a call that hands out opened secret values; they leave it only for
  a check or a turn, after the address check. (#108)

## [0.6.0] - 2026-11-02

Sandboxes are held tighter: what an agent's model requests may ask of the provider is checked
before the workspace's key goes on, and the limits on sandboxes hold when turns begin together.
MCP servers' header secrets are tied to the address they were first sent to. Agents also has
its own icon. Updating a self-hosted copy applies a migration in each workspace's registry, which
runs on its own, and needs no new setting. (#104, #105, #107)

### Security

- A model request from a sandbox is read before the workspace's key is added. It must be plain
  JSON of at most 16 MB, name the agent's own model, and use only tools the engine runs itself:
  no provider-run tools such as MCP connectors, web search or code execution, no images or files
  fetched by URL, and nothing that reads what the provider stored (OpenAI's previous responses,
  item references and files, Google's cached content) or costs more (priority tiers, faster or
  regional inference). Headers are an allowlist. A refused request answers 403 and shows in the
  run's trace with the reason. Claude Code's turns set each of its model variables to the agent's
  model, so it no longer reaches for Haiku or another fallback. (#105, #107)
- A secret named in an MCP server's headers is sent only to the origin it was first sent to.
  Anyone who may edit a library MCP server could point it at another host, while its secrets were
  often entered by someone else; a server at another origin is now left out of checks and turns,
  saying which secret was entered for another address, until someone enters the value again.
  Secrets stored before the update are tied to the origin of their next send. (#107)
- The limit on a workspace's sandboxes and its daily sandbox minutes are checked again inside
  the write that starts a run, so turns that begin together can no longer go past them. (#105)

### Added

- Agents has its own icon, a team of three agents, linked, on the dark tile of the new Gateweave
  mark, and an Apple touch icon for the home screen. (#104)

## [0.5.1] - 2026-11-01

A security fix: only someone who controls a GitHub account can connect its installation of the
GitHub App to a workspace. Updating a self-hosted copy needs no migration and no new setting, but
its GitHub App needs one more permission.

### Security

- Connecting a GitHub App installation now needs control of the account it is installed on: an
  active admin of the organization, or the owner of the personal account. Before, any person
  GitHub lists the installation for could connect it, and GitHub lists it for anyone with read
  access to one of its repositories. Add the **Organization › Members: Read** permission to the
  app, and have each organization accept it; until then, connecting an organization is refused.
  Installations already connected stay connected. (#100)

## [0.5.0] - 2026-11-01

An agent's model requests from its sandbox are now counted as they leave it, so the Runs page
shows every request Claude Code, Codex and OpenCode make, those of their subagents too, and each
run shows the sandbox time it took and what that is estimated to cost. Updating a self-hosted copy
needs no migration and no new setting.

### Added

- Each run with a sandbox shows the sandbox time it accounts for: from its start until its
  conversation's next turn, or until the sandbox's 15 idle minutes after it ended, so the runs
  add up to what the daily limit counts. Runs and a run's page show what it is estimated to cost
  at the machine's list price, apart from the models' cost. (#97)

### Changed

- The model requests of an agent whose engine is Claude Code, Codex or OpenCode are metered where
  they leave the sandbox, with the usage each answer reports, instead of from what the CLI prints.
  A Codex turn now shows one span per request rather than one for the whole turn, and requests
  that were refused, failed or cut off are in the trace with what they used. (#96)
- OpenCode's `task` tool is on again: its subagents' requests are counted like any other. (#96)

## [0.4.1] - 2026-11-01

A trigger limited to one Track member's issues shows that member by name. Updating a self-hosted
copy applies a migration in each workspace's database, which runs on its own; there is no D1
migration and no new setting.

### Changed

- A trigger's assignee shows by the name Track gives them, with their id as a hint, in the
  agent's trigger list and in the trigger dialog. "Work on Track issues" stores the agent
  member's name when it sets up, and Track's events about the member's issues keep it current,
  so a trigger set up earlier gets a name the next time Track tells it about one of their issues.
  This needs Gateweave Track 0.14.1 or later. (#94)

## [0.4.0] - 2026-10-31

An agent working on an assigned Track issue now goes on when a person comments on it: it answers
the question, makes the change asked for and pushes it to the same pull request. Updating a
self-hosted copy applies a migration in each workspace's database, which runs on its own; there
is no D1 migration and no new setting. A "Work on Track issues" set up before this version keeps
starting each assignment anew until you change its trigger, as `docs/track-work.md` says under
"Set up before comments continued the work".

### Added

- A trigger can keep one conversation per issue. Its deliveries about an issue it has seen go on
  in that issue's conversation, with its history, its sandbox branch and its pull request. While
  the agent is still on a turn about the issue, Agents asks the sender to try again later. (#90)
- The ready-made "Work on Track issues" listens to comments too, with one conversation per issue.
  A person's comment on an issue assigned to the agent continues its work, and its instructions
  say how to answer one. Comments by agents and by Track itself start no run. (#90)

### Changed

- The sandbox has pnpm and Yarn through Corepack, so an agent can run a repository's own checks,
  such as `pnpm verify`. (#88)

### Fixed

- Claude Code in a sandbox no longer adds "Generated with Claude Code" to an agent's pull
  requests or a co-author to its commits, whatever the repository's settings say. Codex and
  OpenCode add neither. (#89)
- A dialog taller than the window, such as a trigger's, scrolls inside itself, so its title and
  its buttons stay in reach. (#92)

## [0.3.0] - 2026-10-31

Assign a Gateweave Track issue to an agent, and it works on it in a sandbox, opens a pull request
and reports back on the issue. Updating a self-hosted copy applies a migration in each
workspace's database, which runs on its own; there is no D1 migration and no new setting. The
ready-made setup needs Gateweave Track v0.13.0 or later.

### Added

- A ready-made "Work on Track issues", next to triage under Agents, Ready-made. From Track's
  address, an agent member's key, a repository, an engine and a model, it makes an agent with a
  sandbox on that repository, Track's MCP server with the key, and a trigger for the issues
  assigned to that member, up to 20 runs a day. The agent comments on the issue as it starts,
  with a link to its run, moves it to In Progress, opens a pull request titled with the issue's
  key and ending "Fixes <key>", comments with it and moves the issue to In Review. When the issue
  is unclear, it asks whoever assigned it and stops. See `docs/track-work.md`. (#84)
- Triggers can be limited to the issues assigned to one Track member: on `issue.updated` only
  when the change just assigned them, and other events about an issue while it is theirs. (#84)
- A trigger's run is told its page in the app, so an agent can link it where it reports. (#84)

### Changed

- The ready-made triage agent's instructions let it use a link or a short list in its comments,
  now that Track shows them as Markdown. Agents set up before keep their instructions until you
  edit them in the library. (#86)

## [0.2.0] - 2026-10-30

OpenCode answers much sooner. It runs as a server that each sandbox starts once, instead of a new
process for every message. It can also call Google's models.

### Added

- OpenCode agents can use Google's Gemini models with the workspace's Google key. (#77)
- A Deploy to Cloudflare button in the README and the self-hosting guide, with what to fill in on
  its form. (#79)

### Changed

- An OpenCode turn runs on `opencode serve`, which the conversation's sandbox starts with its
  first turn and keeps for the next ones. On Gateweave Cloud's machines, a turn on a running
  server took 2.5 s instead of 25 s, and the first turn in a new sandbox 11 s instead of 46 s. The
  server starts over when the agent's model, instructions or tools change. (#80)
- Each step before OpenCode gets the message has a time limit. If the server does not come up,
  the turn fails and says which step was late, instead of waiting until the turn's one-hour
  limit. (#81)

## [0.1.1] - 2026-10-30

Gateweave Cloud offers sandboxes to the workspaces it invites. Self-hosted servers are unchanged.

### Changed

- Gateweave Cloud's production deploys the new `cloud` environment of `wrangler.jsonc`. It adds
  sandboxes for invited workspaces, with at most 120 minutes a day for each workspace and $100 a
  month for the server. The top level, which self-hosters deploy, still runs no sandboxes. (#74)

## [0.1.0] - 2026-10-30

The first release of Gateweave Agents. It shows which coding agents work in which repositories and
what they read, keeps their instructions, skills and MCP servers in one library, applies them to
repositories, and runs agents and teams of agents on Cloudflare with each workspace's own model
keys. Publishing it deploys Gateweave Cloud's agents.gateweave.com, which runs no sandboxes yet.

### Added

- Accounts, workspaces, members and invitations, with owner, admin and member roles, and sign-in
  with email or GitHub.
- GitHub: a workspace connects repositories through a GitHub App. The agents configured in each
  one (Claude Code, Codex, Gemini CLI, Cursor) and the files they read are found, and kept up to
  date on every push. They can be browsed by project, repository, agent and asset.
- The library keeps versions of the assets worth sharing, and shows which repositories carry each
  one and which are behind.
- Setups pin assets for a set of coding agents. A setup previews the files it writes, applies them
  to a repository by pull request, and shows where the repository has drifted since. Ready-made
  setups from `setups/` are added in one click.
- The CLI, `@gateweave/agents`, applies a setup to a working tree and checks in CI that the tree
  still holds it.
- Model provider keys (Anthropic, OpenAI, Google), kept encrypted, and Workers AI when the server
  offers it.
- Environment sets: variables, and secrets whose values are stored encrypted.
- Agents that Gateweave runs, each with a model, instructions from the library, an environment set
  and MCP servers.
- Teams of agents that delegate to, ask and report to each other along the edges of a graph.
- Chat with an agent or a team. Every answer is a run with its trace and estimated cost, and the
  runs a team's agents led to are nested inside it.
- Triggers start an agent's runs from another service's signed webhooks, or on a schedule. They can
  be limited to some event types or labels. Track triage is ready-made.
- Sandboxes, when the server runs them: a Linux machine for each conversation.
  - An agent with a sandbox works in a checkout of its repository and proposes its work as a pull
    request. No GitHub token or model key enters the sandbox.
  - Claude Code, Codex and OpenCode can take an agent's turns there.
  - A server can offer sandboxes only to the workspaces it invites, and limit their minutes per day
    and its spending per month.
- Self-hosting on your own Cloudflare account with `pnpm run deploy`; see
  [docs/self-hosting.md](docs/self-hosting.md).
