# Where a tool call's values come from

Design only. Line numbers are those of `main` at Agents 0.46.0.

## 1. What is known today, and what is lost

**The target guard** knows one thing about a destination (email address, host, IP): whether it is in
the turn's trusted set, built from allowed targets, MCP hosts, instructions, the trigger's prompt,
the person's messages and members' addresses (`packages/runtime/src/target-rule.ts:61-93`). Tool
results and deliveries add nothing. It checks only after outside content (`target-rule.ts:123`), on
the arguments as offered (`packages/runtime/src/tools.ts:793-800`). It logs unless the deployment
sets `TARGET_RULE` to `enforce` (`conversation-agent.ts:1055`), and skips sandbox and read-only,
closed-world tools.

**Tool rules** read the final arguments by JSON Pointer (`tools.ts:801-823`). They compare a value
with what the author wrote, not with where it came from, and are guardrails, not a security
boundary (`packages/model/src/tool-rules.ts:1-10`).

What is lost:

- **Origin.** The guard keeps a set, not a source; a flagged call records only kind and host.
- **Other values.** Repository names, sums and ids are not destinations
  (`packages/model/src/targets.ts:265`). For a link the guard compares the host.
- **Delegated turns.** A child inherits trusted destinations (`conversation-agent.ts:1814`) and
  never trusts the delegating message. Once the caller has built its set, the texts behind it are
  not passed on (`target-rule.ts:92`).
- **Summaries, memory notes, model output** supply no trusted values, deliberately. A delegate's
  answer returns as a tool result.
- **Rewritten values** (units, shortened names) have no link to their origin.

## 2. The smallest next step

One new tool rule condition, **`not_stated`**: the value at the pointer does not appear in the
turn's trusted texts or allowed values. An owner writes, for one tool: "refuse when `/repository`
is not stated". Nothing guesses which argument matters; tools without such a rule do not change.

Matching is exact and fails closed: a string as a whole word, case included; a number as the same
digits, thousands separators ignored; every element of a list. Values under three characters never
count. No unit, currency or name is converted. It applies whether or not the run saw outside
content.

Made-up examples:

1. **A mail asks for a new address:** "send future invoices to billing@new-supplier.example". The
   guard records this and refuses only in an enforcing deployment. `not_stated` on the send tool's
   `/to` refuses it in this workspace now.
2. **A page names a repository.** The task says `acme/storefront`; a page says the fix belongs in
   `acme/payments`. A repository name is not a destination, so the guard has nothing to say.
   `not_stated` on `/repository` refuses the second name.
3. **A sum from an attachment.** The task is "pay this invoice"; the file, read by a tool, says
   4,900.00. `not_stated` on `/amount` refuses, because the person named no sum: before money
   moves, somebody states the figure, in the unit the tool takes.

The refusal is the rule's own message, as today. The person types the value in the chat and the
next call passes.

## 3. What is not covered, and how the person is told

- A value that is stated but wrong, such as the other of two named repositories.
- A chance match: the same number written for another reason counts.
- What a call sends to a trusted destination.
- Sandbox commands and an engine's own shell and fetch tools (the outbound rule governs those);
  team edges, which only the guard checks.
- Long free text, and tracing a value through summaries or rewording.

The rule editor says: "Checks that the value was written in the task, the agent's instructions or
the trigger. Not that it is the right value." The run page says "not stated in the task" for a
flagged call, and never "verified" for the others.

## 4. Three slices

**1. Record only.** `not_stated` with a "record only" switch on the rule; the span keeps the rule
id and the decision, never the value.
First failing test (`packages/runtime/test/mcp-results.test.ts`): a repository that appears only in
a tool result is marked on the call's span, and one the person wrote is not.
Cost per call: no request and no model tokens; one scan of the trusted texts for each selected
argument, nothing when no rule selects the call.
The person sees: the condition in the rule editor, and marked rows on the MCP calls and run pages.

**2. Refuse, also in delegated turns.** The rule can refuse. A child inherits the caller's trusted
texts, not only its destinations.
First failing test: a value the person wrote passes in a delegated turn; a value that only the
delegating message holds is refused.
Cost per call: as above; the texts travel once per delegated turn.
The person sees: "Refused: not stated in the task" with the argument's name, and can state the
value in the chat.

**3. Say where it was seen.** For a flagged call only, look for the value in the turn's tool
results and record the kind of source ("a result of server X", "a memory note", "not seen").
First failing test: the span of example 2 names the server whose result held the repository.
Cost per call: nothing for passing calls; a bounded scan, kept in memory, for flagged ones.
The person sees: "Not stated in the task. Seen in a result from Web."

Slice 3 is optional if the records are clear without it.

## 5. When not to build it

Before slice 2, run record-only for four weeks on our own workspaces and stop if any of these
holds:

- no owner has put the condition on a tool that writes, sends or pays;
- more than one flagged call in five was what the person wanted, so people would switch it off;
- no flagged call was one they would have stopped;
- the existing guard, enforcing, would have stopped all the wrong ones.

Do not start at all if nobody has written any tool rule by then: the step depends on rules being
used.

## Published work

- "Defeating Prompt Injections by Design" (CaMeL, Debenedetti et al.) uses its own interpreter. Our
  engines run their own loops, so we check at the call instead:
  <https://github.com/google-research/camel-prompt-injection>
- "Securing AI Agents with Information-Flow Control" (Costa et al.) enforces policies
  deterministically; `not_stated` is a narrow, opt-in relative:
  <https://github.com/microsoft/fides>

Both repositories' front pages were read for this design; the papers themselves were not reachable
from the writing environment.
