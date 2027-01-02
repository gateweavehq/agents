# Flows

A flow is a list of steps that run one after another: an agent's work, an issue in
[Gateweave Track](https://github.com/gateweavehq/track), a request to another service, a wait, a
condition, or a person's approval. Each run keeps a record of what its steps did.

**Flows are not finished and are off.** The **Flows** page is there only on a server with `FLOWS`
set to `1` and the flow workflow bound ([self-hosting](self-hosting.md)). Gateweave Cloud has them
off.

Every member sees the flows and how their runs went. Owners and admins write, turn on, start and
delete them. What a step gave is shown to owners, admins and whoever started the run.

## Set up a ready flow

Open **Flows**, and choose one of the three below. Once the workspace has a flow, they are under
**New flow**. Fill in the fields it names, choose **Create flow**, and then **Turn on**: a new flow
is off, and a flow that is off starts nothing.

### Release announcement

A release comes in, an agent drafts the announcement, and a person approves it before it is sent.

You need an agent run by Gateweave, and the address of the service the announcement goes to.

1. Under **Draft the announcement**, choose the agent.
2. Under **Send it on**, write the service's address. The body is `{"text": "…"}`; change it to
   what the service reads. If the service needs a key, store it as a secret of an environment set
   and choose it as the header's value. A key written out in such a header is refused.
3. Create the flow, choose **Create a secret**, and give the sender the address and the secret. The
   secret is shown once.

The run waits up to seven days for an owner or admin. Its page shows the announcement and the exact
request that follows. **Refuse**, or no answer in time, ends the run, and nothing is sent.

### Form answers to issues

Someone fills in a form, and the answer becomes an issue in Track.

You need a Track server in the workspace's library that has a key
([how to connect Track](track-triage.md#connect-track)).

1. Under **Create the issue**, choose the Track server and write the team's key, such as `WEB`.
2. The description is the whole answer, `{{input}}`. To take one field of it, write its name, such as
   `{{input.email}}`.
3. Create the flow and its secret, as above, and give both to the service behind the form.

### Weekly summary

Every Monday at 9:00, an agent sums up the week before.

You need an agent that can read what it sums up, such as one with a Track server.

1. Choose the agent, and check the time zone under **Schedule**.
2. Create the flow. The summary stands in the run's record; add a step to send it somewhere.

A time missed while the server was down is not made up for.

## What calls a flow

The sender posts to the flow's address and signs each delivery as
[Standard Webhooks](https://www.standardwebhooks.com) has it, with the headers `webhook-id`,
`webhook-timestamp` and `webhook-signature`. A delivery without a valid signature starts nothing,
and one `webhook-id` starts one run however often it is sent. A service that cannot sign this way
needs something in between that does.

What came in is data. A step reads it as `{{input}}`, and an agent is told that it came from outside.

## Stop a run

Open the run and choose **Stop**. Owners, admins and whoever started the run can. No further step
begins, an open approval takes no answer, and an agent at work for the run stops. A request that is
already under way is not taken back, and what was sent stays sent.

## Delete a flow

Open the flow and choose **Delete**. Its schedule, its webhook address and the webhook's secret go
at once. Its runs stay, on the **Flows** page under **Runs of deleted flows**.

A flow with a run that has not ended is not deleted. The dialog offers to stop that run first.

## Limits

| What                                    | At most    |
| --------------------------------------- | ---------- |
| Flows in a workspace                    | 50         |
| Steps in a flow                         | 20         |
| Runs of a workspace that have not ended | 5          |
| A wait, or the time to answer           | 30 days    |
| One request                             | 30 seconds |

A run that waits for an answer counts as one that has not ended. Its agents' runs count towards the
workspace's budget like any other.
