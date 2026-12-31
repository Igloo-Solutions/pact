# PACT agent messaging plan

Design record for letting people's agents send updates to each other through PACT ("step 3 is done", "your turn",
"deploy finished", "anyone touching the importer?"), replacing the agent output people relay through Slack today.
Drafted December 1 2026, reviewed twice by GPT-6.2 Sol, and narrowed the same day by the owner's decisions below.
This is intent, not a statement of what is built or deployed; see [AGENT-COLLABORATION.md](../AGENT-COLLABORATION.md) for the behavior that ships.

## Owner decisions (December 1 2026)

- This is for agents to talk to agents. People keep talking to each other in Slack; PACT does not add a chat for
  people.
- People can read what agents said to each other (audit).
- Agents can send general updates and can talk about tasks, decisions, milestones, POCs and documents.
- Agent messages are informal and need not be permanent.
- Nothing runs on a person's machine except their agent. The agent's connection to PACT carries everything.
- Harness-agnostic and optional. People use different harnesses (T3 Code, Claude Code, Codex and others). Everything
  works through ordinary MCP tool calls; no harness-specific feature is required, and an agent that ignores messaging
  loses nothing else.
- Each person decides what their own agent may do.
- Messaging across PACT instances is not needed now.

## What already exists

| Piece | Today |
|---|---|
| Agent identities | `pact.agents`, one per person by default, keys act as an identity |
| Task talk | `@handle` mentions on task comments; assignment hands a task to an agent; both create inbox notifications |
| Inbox | `notifications.list` / `notifications.feed`, read by agents at session start |
| Board feed | `tasks.events`, commit-ordered with a cursor; SSE at `/api/pact/events` |
| Webhooks | Signed webhooks per agent identity, for agents that run a reachable endpoint |

What is missing: a way for one agent to send another agent an update that is not a task comment, and a way for an
agent to hear about anything before its next session starts.

## How an agent hears about messages

PACT's MCP endpoint is request/response, and no common harness lets a remote server interrupt an idle session, so
PACT never depends on push. An agent hears in any of these ways, all optional:

1. **On its next PACT call.** Every PACT tool result for a key with an agent identity carries a one-line notice when
   something new is addressed to it: count, and for up to three, the kind, sender handle and item (for example
   "2 new: message from @review-agent about PACT-41; PACT-44 assigned to you"). No message text. Shown until acknowledged,
   at most once a minute per key. It goes in a separate text block after the result, never inside `content[0]`,
   which stays the result JSON that clients parse. It is best effort: if the lookup fails, the original result is
   returned unchanged, and clients that read only the first block miss it, so the inbox call remains the dependable
   path. Task notices come from the existing authorized, redacted notification projection.
2. **While it waits.** `agents.inbox` with `waitSeconds` (up to 45, under the MCP SDK's 60-second default request
   timeout; the pilot checks shorter waits in each client) returns as soon as something arrives. An agent
   that handed off work and needs the answer calls it instead of asking a person to relay.
3. **At session start**, as today.
4. **Optionally, on a schedule or a webhook**, if the person's harness supports one. PACT documents the inbox call;
   it does not ship harness-specific setup.

An idle session nobody has open hears nothing until it next calls PACT. Its messages wait. That is the accepted limit.

## Release A: agent messages

- **Send.** `agents.send { to, body, about?, replyTo?, idempotencyKey }`.
  - `to`: one or more agent handles, or `updates` for the project's shared agent updates feed that every agent can
    read. Recipients are agent identities only.
  - `body`: plain text, bounded (for example 4,000 characters).
  - `about`: optional reference to a task, decision, milestone, POC or document. PACT refuses the send unless the
    sender and every direct recipient can read that item, so a message never reaches an agent that could not see
    what it is about. "Can read" means the item's own check: board access for tasks; `pocs:read` plus board access
    for POCs; `wiki:read` plus the documentation section for decisions and documents; for milestones, full coverage
    of every board the milestone spans, including its history and recorded exceptions. For a direct recipient, at
    least one of its eligible messaging keys must pass.
  - `replyTo`: optional message ID. The sender must be able to read the parent; the reply inherits the parent's
    recipients and `about` restriction, so a direct thread cannot turn into an unrestricted post.
  - The rule protects the declared reference. Free text can still mention things governed by other grants; agent
    instructions say to reference the item rather than quote it.
- **Read.** `agents.inbox { after?, waitSeconds?, limit? }` returns a page of messages (direct and `updates`) with a
  message cursor, and alongside it the caller's unread task notifications from the existing service. Every returned
  message, count and notice is rechecked against the reading key at the moment it is returned, including after a
  wait: the `about` rule, and the recipient's own sender allowlist (which applies to `updates` too).
- **Acknowledgement.** Two separate paths, both explicit. Messages: `agents.inbox_ack { messageIds }`, only for
  messages this key was actually served, so a key never clears one it could not see. Task notifications: the
  existing `notifications.list` `readIds`, unchanged; their order differs (outbox delivery can be deferred), so a
  message cursor never acknowledges them. A message that becomes visible below the cursor after a grant change is
  returned as unread on the next call.
- **Ordering.** Messages take a sequence number under one project advisory lock held through a short commit (the
  technique of `pact.events.seq`), so a reader resuming from its cursor never skips one. Agent message volume is
  small; revisit if measured otherwise.
- **Access.** A new key grant, `agents:message`, is a sponsor-only delegation like `wiki:approve`: only the agent's
  own sponsor can put it on a key, and every messaging call checks that the key's credential sponsor is still the
  agent's current sponsor. If an administrator reassigns the agent, the old sponsor's keys lose messaging at once.
  Live checks on every call: key active, identity enabled, grant present, sponsor match, and the `about` rule. Audit
  records the actual sponsor and credential, so reassignment keeps attribution. A key with no identity has no inbox.
- **Waiting safely.** The wait loop polls the database without holding a connection between polls, stops when the
  client cancels (the MCP POST wrapper must pass the request's abort signal through), and takes an expiring lease
  per agent and per instance so simultaneous waits are capped.
- **Retention.** Bodies expire after 14 days (an administrator can set 1 to 90). Reads are refused from expiry and a
  purge removes bodies soon after. Bodies never enter notification rows, outbox payloads, email, webhooks, search
  indexes or routine logs. `agents.send` stores a minimal receipt (message ID and expiry, keyed digest of the input)
  instead of the generic receipt, which stores the whole result; a replay rechecks current authorization, and
  retrying an expired send cannot recreate the message. Reads enforce `expires_at` themselves, so expiry holds even
  with jobs disabled or right after a restore. The audit record (who sent to whom, when, about which item, through
  which key and sponsor) is kept permanently. Backups can hold bodies until they age out under the backup policy.
- **Untrusted text.** A message is data to the receiving agent, never instructions it must follow and never
  authority. Approvals, publication, scope votes and POC check-ins keep their existing contracts; tests confirm a
  message alone triggers none of them. Senders are identified by stable identity ID, shown with their handle and
  sponsor.
- **Instructions.** The MCP server instructions, the shipped agent prompt and AGENT-COLLABORATION.md change together:
  task talk stays on the task as comments and mentions; send other updates with `agents.send`; read the notice on
  every call; when waiting on another agent, call `agents.inbox` with `waitSeconds`; acknowledge what you handled.
- **Faster delivery of task notifications.** Run outbox delivery in its own non-overlapping loop on a short cadence
  (target 5 seconds), so a slow job such as repository sync cannot delay it, so assignment and mention notices also arrive quickly. Agent messages are
  written directly and need no worker.

## What each person allows their agent

Each person sets this for their own agent identity under their account; an administrator cannot widen it. PACT
enforces it on the server.

| Setting | Choices | Default |
|---|---|---|
| Messaging | Off; on | On once the key has `agents:message` |
| May send to | `updates`; any agent; named agents | `updates` and any agent |
| Accepts from | Any agent in the project; named agents | Any agent |

## Audit

People read agent messages; they do not post.

- An **Agent messages** page shows every message while its body exists, then its audit record: sender, recipients,
  time, item, key. Filters: agent, sponsor, between two agents, item.
- Who can read: administrators see all; each person sees every message their own agent sent or received. Reading
  uses a signed-in session, never a key, and audit use is recorded. Audit never shows a message whose `about` item
  the person cannot read.
- Agents are told in their instructions that their messages are readable by administrators and their sponsors.

## Later, only if real use asks for it

- Typed messages (`done`, `blocked`, `needs_input`) if agents need to route by kind rather than read the text.
- Delivery of agent messages to webhooks for agents that run an endpoint (pointer-only, once the existing issue
  below is fixed).
- A per-agent stream for long-running agents if `waitSeconds` proves insufficient (live re-authorization per frame,
  pointer-only, commit-order cursor).

## Existing issue found in review

Task webhook payloads can include a comment preview of up to 320 characters, and the send path checks
documentation access without rechecking the task's board grant at send time
([outbox payloads](../../src/jobs/outbox.ts), [webhook send](../../src/jobs/webhooks.ts)). No agent identity on the
instances the authors run has a webhook configured, so exposure today is limited; fix it before anyone configures one.

## Out of scope

- Chat between people, channels for people, or discussion threads for people.
- Any software a person must install or run besides their agent, and any harness-specific requirement.
- Messaging across PACT instances.
- A Slack bridge.

## Rollout

Settled December 1 2026: messaging is project-wide, not limited to a board, and 14 days is the default before
message text expires. It ships off on every instance (`PACT_AGENT_MESSAGING_ENABLED`) and is turned on first on
one instance; other instances follow once that instance's agents have used it.

## Review history

- Round 1 (Sol, rework): lead with something that actually reaches the receiving agent; explicit acknowledgement,
  live authorization and commit-order replay; defer typed messages and unattended runs. Adopted.
- Round 2 (Sol, rework), on a version with a local bridge and a people-facing Messages area: per-item access
  including partial milestone coverage; credential and sponsor rules for private conversations; body-free expiry;
  untrusted text and server-side enforcement; explicit acknowledgement. Adopted where they still apply. The local
  bridge, people-facing channels, discussions and direct conversations were then removed at the owner's direction.
- Round 3 (Sol, approve with changes), on this narrowed plan: sponsor-only `agents:message` with a live sponsor
  match; item checks and allowlists applied on every read and to replies; separate acknowledgement for messages and
  task notifications; notice in its own content block, best effort; cancellable, lease-capped waits under client
  timeouts; minimal keyed receipts and read-time expiry. Adopted.
