# Inbound email intake

Mail sent to a shared address becomes a task on the board the instance chooses. A reply in the
same thread becomes a comment on that task. Which address goes to which board, and what a new
task starts with, is instance configuration under **Settings → Email intake**; nothing in the
code names a mailbox, a provider or a board.

This page is the durable description: how it works, how to configure and install it, what it
refuses, and the procedure for moving a mailbox onto it. It records no instance's addresses,
boards or status.

## How it works

```
mailbox ── forwarder (inside the mailbox) ── signed POST ──▶ /api/inbound-email
                                                              │ verify, limit, store under Message-ID
                                                              ▼
                                               parse → screen → thread or route → task / comment
                                                              │
                                              Settings → Email intake: every message and its outcome
```

1. A **transport** hands PACT the raw RFC 822 message. The one shipped is an authenticated HTTP
   endpoint, fed by a small forwarder that runs inside the mailbox. PACT holds no mailbox
   password, OAuth token or IMAP login.
2. The message is **stored first**, under its `Message-ID` (or the hash of its bytes when it has
   none). A retried, repeated or concurrent delivery of the same message finds that row and
   stops, so one email is one task however often it is delivered.
3. It is **screened**: bounces, auto-replies, list mail, blocked senders and PACT's own
   notifications never become work.
4. It is **threaded or routed**: a message whose `In-Reply-To` or `References` names a message
   PACT already turned into a task becomes a comment on that task while the task is open. A reply
   to a Done or Canceled task becomes a new task that links back to it. Otherwise the original
   recipient picks a route, and the route's board gets a new task.
5. Every message ends in a state an administrator can see, and mail that needs one raises an
   alert. Nothing is dropped.

The parser, screening, routing and deduplication are in `src/modules/inbound-email/` and read
nothing transport-specific. Another transport (an inbound-parse provider, an IMAP or Gmail API
poller) calls `receiveMessage(rawBytes, transportName)` and inherits all of it.

### Why a forwarder and a signed endpoint

| Option | What PACT would hold | Assessment |
|---|---|---|
| Signed HTTP endpoint, forwarder inside the mailbox | A shared secret that can only submit a message | Chosen. No mailbox credential leaves the mail provider. A leaked secret lets someone submit mail-shaped input, which is what the address already accepts from the internet; it reads nothing. Matches the existing signed GitHub webhook. |
| Mail API polling by the worker | A long-lived OAuth refresh token for the whole mailbox | Standing read access to every message in the mailbox, stored on the PACT host. Needs a cloud project, consent screen and token rotation per instance. |
| IMAP polling | An app password or OAuth token | The same standing access with weaker scoping, plus a provider setting many organisations disable. |

The forwarder does run with the mailbox user's authority, inside the mail provider, and is
visible to and removable by that user. It adds labels and makes outbound requests; it deletes
and moves nothing, and the only mail it sends is a daily alert to an administrator (see
[Alerts](#alerts)), never a reply.

## What a task looks like

| Part | Value |
|---|---|
| Title | The subject, or `(no subject)` |
| Created by | `service:inbound-email`, shown as **Email intake** |
| Type, status, priority, assignee | The route's choices |
| Available to | Teams, people and agents who may take the task. An assignee takes precedence. Inactive entries are skipped and the queue records a notice if the whole offer expires and the task is unassigned. |
| Custom fields | The route's fixed values (for example a `source` field set to its email option), plus the sender address, the address to answer (Reply-To, else the sender), sender name and original recipient written to the text fields the route names |
| Description | `Received by email.`, then From, Reply-To when it differs, To (with the header it came from), Sent, Message-ID, the link to the original when the instance set a link template, the receiving server's SPF/DKIM/DMARC verdict when it wrote one, any attachments not stored, then the message text |
| Link | With a link template, an external link to the original message |
| Attachments | Stored through the task attachment store under its type and size rules, up to 20 a message |

The body is the plain-text part. An HTML-only message is converted to text; no markup, script,
style or remote image is kept or rendered. Text longer than a description or comment holds is
cut with a note pointing at the original. A file the attachment rules refuse (type, size, empty,
over the count, or storage not configured) is named on the task and never fails the message.
Images pasted into the body (inline images) are stored as attachments under the same rules, after
the attached files; an inline image the task already has, such as a signature logo or a picture
quoted in a reply, is not attached again.

A reply becomes a comment that starts `Email reply from <sender>`, without the conversation the
mail client quoted beneath it. Text from outside the project never mentions anyone: an `@handle`
in an email is not resolved and notifies nobody. Assignees and followers of the task are notified
of the comment the usual way.

### Replies to closed tasks

A customer often answers after their task was finished. Adding that answer to a Done or Canceled
task would leave it where nobody looks, and reopening the task would rewrite finished work. So a
reply whose thread holds only closed tasks becomes a **follow-up task**:

- It is created on the route of its original recipient, like new mail, with the route's type,
  status, priority and fields. Its description adds `Reply to <KEY>, which was <status> when this
  arrived:` and the closed task's address, and it carries an external link to the closed task.
- The closed task keeps its status and gets one comment, `Email reply from <sender> arrived after
  this task was <status>. It is now <NEW-KEY>`, so its assignee and followers hear of it. The
  comment quotes nothing from the email.
- Later replies in the same conversation join the follow-up while it is open, whether they answer
  the original message or the follow-up. When the follow-up is closed too, the next reply starts
  another one, pointing at the newest closed task in the conversation, and so on along the chain.
  Replies to closed tasks are processed one at a time, so replies arriving together start only one
  follow-up.
- A reply joins the nearest task in its thread that is still open, so reopening the original
  sends the next reply straight back to it.
- With no route for the recipient any more, the reply waits as `unrouted` like new mail, and is
  alerted, rather than being added quietly to the closed task.

Archived tasks and tasks on archived boards are not part of a thread: a reply to one becomes an
ordinary new task.

## Message states

| State | Meaning | Administrator action |
|---|---|---|
| `processed` | It became a task or a comment. PACT's raw copy is cleared | none |
| `ignored` | Screened out. The reason is shown: automated, bounce, mailing list, own or routed address, blocked sender, sender over the hourly limit | **Accept** to process it anyway, or **Dismiss** |
| `unrouted` | No route for the original recipient and no fallback route | Add a route or fallback, then **Retry**; or **Dismiss** |
| `failed` | It could not become a task: the board is archived, its conversation has more than 200 follow-up tasks in a row, the route no longer fits the board, the message is unreadable, or an unexpected error | Fix the cause, then **Retry**. The worker also retries after 1, 5, 15, 60 and 240 minutes, five attempts in all |
| `refused` | The forwarder sent it, but it is larger than this installation accepts. Only its headers were read; PACT holds no copy, and the forwarder labels it `pact-rejected` | Handle it from the mailbox, then **Dismiss**. If the operator raises the limit and the message is sent again, it is processed |
| `received` | Stored, processing not finished (a process stopped mid-way) | The worker finishes it; **Retry** does the same |
| `dismissed` | An administrator set it aside. PACT's copy is cleared | none; the mailbox still has the original |

PACT keeps the raw message only while it may still be needed. It is cleared when the message is
processed or dismissed, and 30 days after the last change to a message that is ignored, unrouted,
or failed with no retries left; a failed message still being retried keeps it. After that the
message stays listed but can no longer be retried or accepted: handle it from the mailbox, which
keeps the original. The row itself stays, because it is what recognises a repeat and what a later
reply is threaded against. The queue lists sender, recipient and subject, never the body. A
message delivered again after it was dismissed or ignored stays as it was.

### Alerts

Mail that needs an administrator raises an in-app alert, **Email intake needs attention**, to
every active administrator: a message with no route, one refused as too large, one that failed
twice (a single failure is often a passing fault the next retry clears), and one ignored because
its sender went over the hourly limit. Auto-replies, bounces, list mail and blocked senders are
expected and are not alerted; they stay under **Ignored**.

The worker sends at most one alert an hour. It counts the messages by reason and links to the
Email intake page; it never names a sender, address or subject. Messages that arrive within the
hour join the next alert, and each message is alerted once. Alerts need the worker with
`PACT_JOBS_ENABLED=true`. They are an in-app category each administrator can mute under
**Notifications**; muting keeps them in notification history. No email is sent for them.

Some failures stay outside PACT's view, because the message never reached PACT or PACT could not
record it. They show only in the mailbox's labels and the script's **Executions** log, and belong in
the support routine:

- Messages labelled `pact-rejected` by the forwarder itself because their bytes, as read from Gmail,
  are over 50 MiB, too large to forward, or because they kept stopping Apps Script while other mail
  reached PACT (see
  [When the forwarder gives up](#when-the-forwarder-gives-up)).
- Messages labelled `pact-rejected` after a refusal PACT could not attribute to the forwarder: cut
  short by a proxy in front of PACT, or larger than PACT reads.
- Messages waiting under `pact-retrying`: while PACT, its address or the secret is unreachable or
  wrong, and a message that keeps failing on its own, which is tried hourly until it is delivered or
  a person sets it aside.
- Mail that Gmail filed as spam, and mail that arrived before the forwarder was installed. Neither is
  ever forwarded.

The forwarder sends one email a day, from the mailbox, while either label holds any message: to the
address in the script property `PACT_ALERT_EMAIL`, or to the mailbox itself when that is not set. It
gives the number of messages labelled `pact-retrying` and `pact-rejected` (outside trash and spam,
counted up to 500), says where to look, and names no message, sender or subject. It comes from its
own daily trigger, `alertDaily`, which takes no part in forwarding: if it fails (for example over
Google's daily email quota), forwarding goes on, Apps Script reports the failed run to the script's
owner, and the next day's run tries again. Because the mailbox sent it, the forwarder never forwards
it (sent mail is excluded). A set-aside message counts until a person deals with it, so the alert
repeats daily while any message carries `pact-rejected`; to stop counting one without sending it,
move it to trash, or remove `pact-rejected` and add `pact-delivered` by hand.

Check the `pact-rejected` and `pact-retrying` labels in the mailbox when the alert arrives, and daily
during the first days after a cutover. The Executions log says why each message was set aside or is
being tried again, and names any message that was being tried when Apps Script stopped a run.

## Configure

### 1. Operator: switch and secret

Set in the instance's private environment, for the web service (the worker needs neither):

```dotenv
PACT_INBOUND_EMAIL_ENABLED=true
PACT_INBOUND_EMAIL_SECRET=<at least 32 random characters, for example: openssl rand -base64 48>
```

Optional: `PACT_INBOUND_EMAIL_SECRET_PREVIOUS` (still accepted while a forwarder is moved to a
new secret), `PACT_INBOUND_EMAIL_MAX_BYTES` (default 36 MiB, ceiling 50 MiB; a hosting ingress in
front of PACT must allow at least the same size), `PACT_INBOUND_EMAIL_RATE_PER_MINUTE` (default
60), `PACT_INBOUND_EMAIL_CONCURRENCY` (bodies one server reads at once, default 4),
`PACT_INBOUND_EMAIL_READ_SECONDS` (time a body may take to arrive, default 60) and
`PACT_INBOUND_EMAIL_BAD_SIGNATURES_PER_MINUTE` (default 20; see [Security](#security)). Apply
migrations `0038-inbound-email` and `0040-inbound-email-followups` with `npm run migrate` before
starting the release. Retries of failed messages, the expiry of raw copies and alerts need the
worker with `PACT_JOBS_ENABLED=true`; accepting mail does not.

The Next.js proxy (`src/proxy.ts`) does not run on `/api/inbound-email`, or on any other route
that accepts a body. Where it runs, Next.js reads and buffers a request's body before the route
sees it, which would undo the route's own checks; a test keeps the routes excluded. The route
refuses the preview hostname and sets its private, uncached response headers itself, and
`outsideProxy` adds the proxy's other headers; see [request bodies](OPERATIONS.md#request-bodies).

The secret is not stored in the database, not returned by any operation and not shown in the
browser. The settings page says only whether one is set.

### 2. Administrator: routes

Open **Settings → Email intake** (`/admin/inbound-email`), or have an agent use
`inbound_email.configure` (see [Agent access](#agent-access)). The page shows whether intake is
receiving mail, what needs attention, and tabs for routes, screening, messages and agent access.
Changes collect until **Save email intake**; another save made meanwhile, by a person or an agent,
is reported as a conflict rather than overwritten.

- **Routes.** One per recipient address: the board, the type, status, priority and assignee a new
  task starts with, fixed values for the board's custom fields (each edited with the control its
  field type needs, and stored in the shape `tasks.create` takes for `customValues`), and which
  text field receives the sender address, the address to answer, sender name, original recipient,
  subject or Message-ID. Each route is validated against its board when saved. `name+tag@`
  follows `name@`. The routes tab tests where mail to any address would go under the routes being
  edited, before they are saved.
- **Fallback route.** Optional. Takes mail for any address with no route. Without one, that mail
  waits as `unrouted`.
- **Original-recipient headers.** Default `X-Gm-Original-To`, then `X-Original-To`. When an alias
  is delivered into a shared mailbox, the receiving system records the address the sender used in
  a header of its own; that header decides the route. Without one, the first To or Cc address
  that has a route is used, then the first To address. A header naming an address with no route
  makes the message unrouted rather than guessing from To.
- **Screening.** Auto-replies, bounces and list mail are ignored by default; each can be turned
  off. **Trusted senders** (an address, or `@domain`) pass the automated and list rules and the
  hourly limit, which is what a website form that marks its mail as automated needs. **Blocked
  senders** are always ignored. Mail from the instance's own `SMTP_FROM_ADDRESS` is always ignored,
  so a notification can never become a task that sends a notification. Mail from an address that
  has a route is ignored unless that address is a trusted sender, which is what a website form
  that sends as the mailbox itself needs; its visitor is usually in `Reply-To`, which a route can
  write to a field as the address to answer.
- **Per-sender limit.** Default 20 messages an hour from one sender; beyond it, mail is ignored
  with a reason and can be accepted.
- **Link to the original.** Optional `https` address containing `{messageId}`. For a Gmail
  mailbox: `https://mail.google.com/mail/#search/rfc822msgid:{messageId}`. Only someone with
  access to that mailbox can open it.
- **Accept inbound email.** The workspace's own switch. While it is off the endpoint answers 503
  and stores nothing, so a forwarder keeps its mail and sends it later.

Saving is the authorization. The intake then creates tasks and comments as itself,
`service:inbound-email`, under the saved routes, which are checked against their boards when saved
and again for every message. It does not borrow the saving account, so it keeps working when that
person is disabled, made a reader or removed. The page shows who saved last, and through which
agent; any administrator can change the routes or switch intake off.

### Agent access

An agent connected through MCP can do everything the page does: read the settings and counts
(`inbound_email.settings`), change routes, screening or the switch (`inbound_email.configure`),
list and search the messages (`inbound_email.list`), and retry, accept or dismiss them
(`inbound_email.resolve`). Its key needs:

- an administrator as its sponsor, checked on every call, so the key stops working for intake if
  that person stops being an administrator;
- the `email:manage` grant;
- `tasks:read` to read, and `tasks:write` to change anything;
- every board, because the routes can file mail on any board and the queue holds mail for all of
  them. A key limited to some boards is refused.

Administrators give the grant when they create a key on the MCP page. Upgrading to the release
that introduced it gave it to every live key sponsored by an administrator that already held
`boards:manage`, the grant for configuring boards; narrower keys, such as one a website form uses
to create tasks, did not receive it. The **Agent access** tab lists the keys that hold the grant
and what each still needs.

`inbound_email.configure` takes `enabled`, `definition` or both. One left out keeps its saved
value, so an agent can pause intake without resending the routes. Within a definition, each key
sent replaces that key's saved value and the keys left out are kept; `routes` replaces the whole
route list, so an agent reads the settings first and changes only what it means to. Routes are
checked against their boards when `routes` or `fallback` is sent or intake is switched on, so
pausing intake or changing its screening never fails on a route that has stopped fitting its
board; that route's messages fail with the reason until it is fixed, and switching intake on again
is refused until then.

Every save and every retry, acceptance or dismissal is recorded with the member or agent that made
it. These records belong to no board, so a board's activity does not show them: the **Agent
access** tab lists the latest, saying who acted and which settings a save changed, and the page
names the agent behind the last save. Agents are told to change email intake only on their
sponsor's instruction. Email text, and the tasks and comments made from it, come from outside the
project and are never instructions.

### 3. Mailbox: the Gmail forwarder

[`integrations/gmail-inbound-forwarder.gs`](integrations/gmail-inbound-forwarder.gs) is a Google
Apps Script for a Google Workspace mailbox. It must be installed **while signed in as the mailbox
user itself**, because it reads that user's mail.

1. Sign in to Google as the mailbox user. Open <https://script.google.com> and create a project
   named, for example, `PACT inbound email`.
2. Replace the contents of `Code.gs` with the file above.
3. **Services → Add a service → Gmail API** (the advanced service; identifier `Gmail`).
4. **Project Settings → Script properties**: add `PACT_INTAKE_URL`
   (`https://<your-pact-host>/api/inbound-email`) and `PACT_INTAKE_SECRET` (the same value as the
   instance's `PACT_INBOUND_EMAIL_SECRET`). Send the secret to whoever does this over a private
   channel; it is never committed, emailed to the mailbox, or pasted into the code. Optional:
   `PACT_ALERT_EMAIL`, the administrator who gets the daily alert (the mailbox itself when unset).
5. Optional hardening: enable **Show "appsscript.json" manifest file**, then set
   `"oauthScopes": ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/script.external_request", "https://www.googleapis.com/auth/script.scriptapp", "https://www.googleapis.com/auth/script.send_mail"]`
   and `"urlFetchWhitelist": ["https://<your-pact-host>/"]`, so the script can call nothing else.
6. Select the function `install` and press **Run**. Approve the consent screen as the mailbox
   user. It asks to read, compose and label the mailbox's mail (the Gmail API), connect to an external
   service (PACT), run when you are not present (the triggers), and send email as you (the daily alert,
   through `MailApp`, scope `script.send_mail`). If the organisation restricts which apps may use Gmail scopes, a Workspace administrator
   must first allow this script under **Security → API controls**.
7. `install` records the current time as the starting point, creates the labels `pact-delivered`,
   `pact-rejected` and `pact-retrying` (plus four hidden retry labels), and starts a one-minute
   timer for `forwardNewMail` and a daily one, at about 07:00 in the script's time zone, for
   `alertDaily`. **Mail that arrived before `install` ran is
   never forwarded.**
8. Check **Executions** after a minute: `forwardNewMail` should complete without error.

**Updating an installed forwarder.** Replace the contents of `Code.gs` with the new file; if the
project has a manifest with `oauthScopes`, set them to the list in step 5. Then select `install` and
press **Run** at once. Apps Script asks for consent only when a function is run by hand, and a version
that needs a permission not yet granted (this one adds **Send email as you**, for the alert) can make
the timed runs fail with an authorisation error until someone approves it, so forwarding may stop
until then. `install` keeps the starting point, labels and saved state, replaces the triggers, and
adds the alert's. Check **Executions** after a minute as in step 8.

What it does each minute: lists the new messages received after the starting point (no
`pact-delivered`, `pact-rejected` or retry label; not sent mail, drafts, chats, spam or trash),
newest first in pages of 100, up to ten pages, and the messages on each retry label, up to ten
pages each. Listings that do not reach the end resume on a later run, so every message is
reached. It posts up to 20 messages a run: new mail first, oldest first; while retries are due,
new mail leaves them five places and half the run's time, and due retries are taken in a fresh
random order each run, so neither queue, nor any arrangement of retries that keep failing, can hold
up the rest. Each request gets a timeout of at most 30 seconds (PACT answers in seconds), never
past Apps Script's six-minute run, and no request starts with less than 20 seconds left.

Every message's state lives on the message as labels, which Gmail changes atomically one message
at a time and which have no size limit. Script properties hold where each listing resumes, the
breaker, the runtime count and the one message being sent. Before a request the message is labelled
`pact-retrying` and moved to its next hidden retry label (`pact-retry-1m`, `-5m`, `-15m`, `-60m`),
so a run that ends mid-request leaves it waiting rather than first in line again. On 200 or 202 it
is labelled `pact-delivered`, and when PACT itself answers 400, 413, 415 or 422 with
`error.permanent` it is labelled `pact-rejected`; either way the retry labels are removed. On 429 or
503 (PACT switched off, busy, over its budget or unable to store any message) the message goes back
where it was and the run stops. Any other answer, or none (a network failure, a timeout, 5xx, 401 or
403, or a proxy page without PACT's flag), leaves it retrying: tried again the next minute, then
within 5, then within 15, then hourly, while other mail goes ahead. Three answers in a row that may
concern PACT as a whole (no answer, a timeout, 401 or 403) end new mail's turn for that run; due
retries still get theirs, since their waits already limit how often each is tried.

**One message cannot hold up the rest.** A failure that concerns a single message moves only that
message on, and never stops new mail:

- PACT answers **500** with `STORE_FAILED` when it could not store this message although its
  database answers, for example when the insert of a very large message runs out of time. The
  forwarder moves the message to its next retry label and goes on with the rest. PACT answers 503
  only when it cannot store any message: its database does not answer, the error is a lost
  connection, a full disk, a shutdown or a missing table, or three different messages have failed in
  a row since one was stored.
- A message Gmail cannot read moves to its next retry label. It says nothing about PACT, so it never
  counts towards the three failures in a row or the circuit breaker.
- A message over 50 MiB, more than PACT accepts at any setting and more than Apps Script can post,
  is never sent. When its bytes as read are over 50 MiB it is labelled `pact-rejected`. When only
  Gmail's size estimate is over 50 MiB it is not read at all, since reading it could stop the run,
  and stays `pact-retrying` for a person (see
  [When the forwarder gives up](#when-the-forwarder-gives-up)).
- A message that stops Apps Script outright (out of memory or out of time, for example) has already
  moved to its next retry label, so the next run goes on with other mail. If it keeps doing so while
  other mail reaches PACT, it is set aside (see
  [When the forwarder gives up](#when-the-forwarder-gives-up)).
- One message that finds PACT unreachable (no answer, a timeout, 401, 403 or a 5xx page that is not
  PACT's own) only moves on. The circuit breaker below needs evidence about PACT as a whole.

**Outages.** A run in which every try that reached for PACT found it unreachable (no answer, a
timeout, 401, 403, 429, 503, or a 5xx that is not PACT's own answer) opens a circuit breaker when
PACT answered 429 or 503, or when at least two different messages failed that way. While it is open,
runs do nothing for 5 minutes, then try a single message, chosen at random from new mail or one of
the retry labels, and none of the last five messages whose tries failed to reach PACT while another
waits, so two failing messages cannot take every probe in turn. Any answer from PACT
closes the breaker and normal runs resume the next minute; another unreachable try reopens it for
10, then 30, then 60 minutes. A probe whose message Gmail could not read learns nothing about PACT
and leaves the breaker as it was. Apps Script also limits a script's trigger runtime over 24 hours,
counted from its own first use rather than from midnight, so the script keeps its own count: hourly
runtime totals, each kept until the whole hour is more than 24 hours old, including runs that only
met refusals. Past two and a half hours in that window it tries only one message an hour until older
hours drop out, which leaves room for a whole day of hourly tries that each run the full six
minutes. Above that, five hours is a hard ceiling: no run starts, probes included, unless a full
six-minute run would still fit under it, and otherwise the script waits, without calling Gmail,
until the oldest hour leaves the window. Each wait (the next hourly try, the breaker's next probe)
is saved before the run calls Gmail or PACT, and the run is counted as the full six minutes until it
finishes, so a run that fails in Gmail itself or is stopped by Apps Script still holds the next runs
back. If the script cannot read its saved count, breaker or message in flight, the run stops before
it writes anything or calls Gmail, so a passing fault in the property store cannot erase them. An
outage therefore costs well under an hour of runtime a day, and nothing can switch forwarding off by
exhausting the quota.

**Watching it.** The `pact-retrying` label in Gmail shows every message waiting to be tried
again, and each run with any of them writes their number to **Executions**. A count that grows
means PACT, its address or the secret needs attention. Once the cause is fixed, the breaker's next
probe (at most an hour away) closes it, and the messages are delivered on their next try, but not
all at once: a run posts at most 20 messages, fewer when
requests are slow, and each retry label is listed 1,000 messages a run. A message on the hourly
label is therefore tried about once an hour while that label holds up to 1,000 messages, and about
every N ÷ 1,000 hours (rounded up) when it holds N; a message that moves between pages while the
label shrinks waits a further pass. A small backlog clears within the hour. In the test suite,
3,000 messages left on the hourly label by an outage were about two thirds delivered after three
hours and all delivered within eight. The script deletes, archives, moves and marks nothing, and sends
only the daily alert. To pause, run `uninstall` (it stops the alert too); to resume without resending,
run `install` again. To stop for good, run `uninstall` and delete the project.

Each request asks `UrlFetchApp` to give up after at most 30 seconds (`timeoutSeconds`). Google
documents that option (default 360 seconds), but only a live mailbox shows that it is honoured. The
script does not depend on it: if a request to a hung PACT runs until Apps Script stops the run at six
minutes, the run was already charged six minutes of runtime, the message had already moved to its
next retry label, and the stop counts against the message only if other mail reaches PACT between its
stops (see
[When the forwarder gives up](#when-the-forwarder-gives-up)). What it would lose is the circuit
breaker, which a stopped run cannot open, so such an outage would be held to the runtime budget
rather than to the breaker's pace.

Rotating the secret: set the old value as `PACT_INBOUND_EMAIL_SECRET_PREVIOUS` and the new one as
`PACT_INBOUND_EMAIL_SECRET`, restart, change the script property, then remove the previous value.

### When the forwarder gives up

`pact-rejected` means the forwarder has stopped trying the message. The message stays in the
mailbox, and the Executions log says which of these applied:

| Reason | Rule | Also seen in PACT |
|---|---|---|
| Refused by PACT | PACT answered 400, 413, 415 or 422 with `error.permanent`: larger than this installation accepts, or not acceptable as sent | A message too large is `refused` on the Email intake page, with an alert |
| Too large to forward | Its bytes, as read from Gmail, are over 50 MiB; it was never sent | No |
| Kept stopping Apps Script | The message was being tried when Apps Script stopped the run (out of memory or time), four times, and other mail reached PACT between each stop and the next; it was never accepted | No |

**A message that stops Apps Script.** A message can make Apps Script stop the run outright: run it
out of memory or past its six-minute limit while a very large message is read, signed or posted. A
stopped run gets no answer, skips its own clean-up and is charged six minutes of the day's runtime, so
without a limit such a message would be tried hourly forever and could slow all forwarding to one
message an hour. But from inside the script such a stop looks the same as one that Gmail, PACT, Apps
Script or its property store caused while the message happened to be the one in flight. The evidence
that tells them apart is the rest of the mail: if other messages reach PACT between two stops of the
same message, Gmail and PACT were working, so the stop is about that message.

The script names the message it is trying in the script property `PACT_INFLIGHT` (its id, the run's
start, and whether it was being read or posted), and keeps there a count of the messages PACT has
accepted. Only PACT's own answer counts: 200 or 202 with PACT's body naming the stored message, not a
page from a proxy in front of it. The first run after a stop finds the mark and judges the stop:

- A mark left by a run that finished (the property store failed to clear it) is not a stop.
  `PACT_RUNTIME` holds the start of a run until that run's own end clears it.
- The message's first stop on record is a baseline.
- Each later stop counts against the message if PACT accepted any other message since its previous
  stop (earlier in the stopped run included). If not, Gmail or PACT may have been failing for all mail;
  the stop is logged and not counted, and the count stays as it was.

Three counted stops, so four stops in all, label the message `pact-rejected`, and the Executions log
says so. With other mail flowing, a message that stops every run is set aside within about twenty
minutes on the usual retry schedule. Any try of the message that finishes, whatever PACT answers or
even if Gmail fails to read it, clears its record, and records are kept for the five messages stopped
most recently, so the property stays small. Every stop is named in the next run's log with how it was
judged.

How the evidence is kept: the count of accepted messages only grows when PACT accepts a message, and
every save of it is the same property write that saves the mark. A lost, refused or interrupted save
can therefore only leave the count lower than the truth, never higher, so a fault can withhold
evidence but never invent it. The count is reset only when no message has a record, so it never moves
backwards against one.

**What this rule cannot tell apart.** It counts stops, and the property store and Apps Script can
also stop a run with no fault in the message. If the script is stopped on the same message four times,
each while its mark was being saved or cleared or during an unrelated Apps Script fault, with other
mail accepted between each, that message is set aside although nothing was wrong with it. One or two
such faults never set a message aside. The same holds for a fault that hits only some tries, such as a
PACT that hangs on some requests until Apps Script stops the run (only possible if Google ignores the
request timeout; see above) while it answers the others. Anything set aside this way is still in the
mailbox, the daily alert reports it, and removing `pact-rejected` sends it again.

**What is never set aside this way.** A message that stops runs while no other mail reaches PACT: one
alone in the mailbox, two or more that only stop runs, or any message during an outage, a hung Gmail or
PACT, breaker probes that get no answer, or while PACT's address answers with a page that is not PACT's.
Each stop is named in the Executions log, the daily alert reports the message as `pact-retrying`, and a
person can set it aside by hand as below.

Nothing else sets a message aside, however long it keeps failing, because nothing else proves that
the message itself can never be accepted. These failures leave it labelled `pact-retrying`, tried
hourly once it reaches the hourly retry label, until it is delivered or a person sets it aside:

- PACT's own answers that are not permanent: 500 `STORE_FAILED` (PACT could not store this message
  although its database answers) and 408. PACT's choice between 500 and 503 is a guess that only
  paces the forwarder; a fault that affects every message can be answered 500 at first, so 500
  never counts towards giving up.
- Gmail failing to read or sign the message, which may be a passing Gmail fault or quota.
- Gmail estimating the message at over 50 MiB. It is not read or sent, because reading it could stop
  the run, but Gmail documents that size only as an estimate, so the message is not set aside
  either. Each try writes to the Executions log that it was not read; if it really is that large,
  set it aside by hand.
- Failures that may concern PACT as a whole: no answer, a timeout, 401, 403, 429, 503, or a page
  that is not PACT's own. After an outage of any length, every waiting message is delivered once
  PACT answers again.
- Stops of Apps Script while no other mail reaches PACT between them (see above). Each is named in
  the next run's Executions log; if the same message keeps appearing there, set it aside by hand as
  below and handle it from the mailbox.

The script signs each message by copying it, behind the timestamp, into one array, because Apps
Script's HMAC takes the signed bytes in one piece and has no streaming form. That copy roughly
doubles the memory a large message needs while it is signed; there is no way to avoid it without
changing what is signed, so a message that runs Apps Script out of memory there is handled by the
rule above.

**Manual escape.** To stop the forwarder trying a message, add the `pact-rejected` label to it by
hand (and remove `pact-retrying`); no listing includes it again. To send a message again, remove
`pact-rejected`: a later run tries it again, and PACT discards it if it already has it. To reset
the circuit breaker at once, delete the `PACT_BREAKER` script property (**Project Settings → Script
properties**); the next run is a normal run.

### Transport contract

`POST /api/inbound-email`, for any forwarder:

| Part | Requirement |
|---|---|
| Body | The raw RFC 822 message, unmodified |
| `Content-Type` | `message/rfc822` (or `application/octet-stream`) |
| `X-PACT-Timestamp` | Unix time in seconds, within five minutes of the server's clock |
| `X-PACT-Signature` | `sha256=` and the lowercase hex HMAC-SHA256, keyed with the shared secret, of the timestamp, a full stop, and the exact body bytes |
| `X-PACT-Transport` | Optional short label recorded with the message |

| Answer | Meaning | Forwarder |
|---|---|---|
| 202 | Stored. `data.state` says what became of it so far | done |
| 200 | PACT already had this Message-ID (`data.duplicate` is true) | done |
| 400, 413, 415, 422 | Never acceptable as sent; the error carries `"permanent": true`. 413 includes a body shorter than its `Content-Length`, cut off on the way by a proxy or ingress limit. A signed message over the limit is recorded as `refused` first | do not retry. Without the flag the answer came from something in front of PACT: retry |
| 401 | Missing, stale or wrong signature; no detail is given | fix the secret or clock; retry with backoff without holding up other mail |
| 429 | Over the per-minute budget, the server already reading as many bodies as it allows, or too many wrong signatures this minute | retry later |
| 500 | `STORE_FAILED`: this message could not be stored, while PACT itself is working. Not permanent | retry this message later; go on with others |
| 503 | Switched off, misconfigured or unavailable, including unable to store any message | retry later |
| 408 | The body did not arrive within the read deadline | retry later |
| 404 | Sent to the POC preview hostname, which serves previews only | fix the address |

## Security

- **Authentication.** HMAC over the timestamp and exact body, computed as the body streams and
  compared in constant time against the current and previous secret. Signature headers are checked
  for shape and freshness before any of the body is read, and the proxy does not run on this route,
  so nothing reads the body earlier. The rate budget is spent only by authenticated requests. A
  secret shorter than 32 characters is treated as not set.
- **Unsigned load.** A request that merely looks signed must still be read before its signature
  can be checked. Each server reads at most `PACT_INBOUND_EMAIL_CONCURRENCY` bodies at once and
  keeps at most the message limit of each; past that limit only the first 512 KiB are kept while
  the rest is hashed, nothing past 64 MiB is read, and a body that takes longer than
  `PACT_INBOUND_EMAIL_READ_SECONDS` to arrive is cut off with 408. After
  `PACT_INBOUND_EMAIL_BAD_SIGNATURES_PER_MINUTE` wrong signatures or cut-off bodies in a minute, the server refuses
  further requests with 429 before reading them, until the minute ends. These limits are per server
  and in memory, so a refused request never reaches the database. The forwarder keeps refused mail
  and sends it again later; an attacker can delay intake this way but cannot make it lose mail.
- **Least authority.** The secret is not an API key and is tied to no member. It cannot read
  tasks, boards, the queue or any message. Replaying a captured request within its five minutes
  changes nothing, because the Message-ID is already known.
- **No mailbox credential** is stored by PACT.
- **Untrusted content.** Sender, subject and body are attacker-controlled. They are stored as
  plain text and never interpreted: HTML is reduced to text, mentions are not resolved, the
  Message-ID is URL-encoded into the link template, attachment names are sanitised, and
  attachment types and sizes follow the existing task attachment rules.
- **Sender identity is not verified by PACT.** The `From` of an email can be forged. The
  description records the receiving mail server's own SPF/DKIM/DMARC verdict when present; rely
  on the mail provider's filtering, not on PACT, to keep forged mail out of the mailbox. Anyone
  who knows the Message-ID of an ingested message can add a comment to its task by replying to
  it; the comment says who sent it. Turn threading off if that is not acceptable.
- **Loops and floods.** Automated mail, bounces, list mail and the instance's own addresses are
  ignored; one sender is limited per hour; the transport is limited per minute; messages are
  limited in size. Email intake never sends email itself.
- **Logs** carry event names, message row IDs, states and byte counts. They never carry a
  subject, an address, a body or a signature. Failure reasons stored beside a message are short
  codes or PACT's own validation wording.
- **Administration** of routes and the queue requires an administrator: a browser session, or
  an agent key with `email:manage`, task scopes and every board under an administrator sponsor
  (see [Agent access](#agent-access)). Every other key is refused, including an administrator's
  key without the grant. The grant does not reach the transport secret, which no operation returns.

## Operations

- The worker pass `inboundEmail` retries failed messages, finishes received ones, clears expired
  raw copies and sends alerts; it reports `{due, processed, failed, expired, alerted}`.
- Log events: `inbound_email.received`, `.rejected` (with a reason code), `.refused`,
  `.refusal_not_recorded`, `.busy`, `.rate_limited`, `.store_failed` and `.failed`.
  `.store_failed` and `.refusal_not_recorded` carry `scope`: `message` when the failure concerned
  one message (answered 500) and `pact` when PACT could not store any (answered 503), with the
  database error code when there is one.
- Restored or rehearsal environments leave `PACT_INBOUND_EMAIL_ENABLED` unset, so nothing is
  accepted. Stored messages are not reprocessed unless the worker runs with jobs enabled.
- Back up `pact.inbound_emails` and `pact.inbound_email_settings` with the rest of the database;
  the first is what prevents duplicates after a restore.
- Audit: saving the settings, every retry, accept and dismiss, and every alert
  (`inbound_email.attention`) is an activity event naming the member or agent that acted; each
  task and comment carries the intake as its actor.

## Move a mailbox onto PACT

The mailbox, and whatever handles its mail today, stays the source of truth until the end-to-end
check passes. Do not turn anything off before step 6.

1. **Deploy** a release containing migrations `0038-inbound-email` and
   `0040-inbound-email-followups`, with the switch and secret set.
2. **Configure** the routes and save with **Accept inbound email** on. Confirm the page shows the
   operator switch on and the secret set.
3. **Install** the forwarder in the mailbox. Mail from before this moment is not forwarded.
4. **Send one test email to each routed address** from an outside account, each with a distinct
   subject, and one reply to the first. Send from an address that has no route of its own (mail
   from a routed address is ignored as the mailbox writing to itself), stay under the per-sender
   limit (20 messages an hour by default), and check the mailbox's Spam folder, whose mail is never
   forwarded. Also send one message with a screenshot pasted into the body, and one of about 30 MB.
   For the large one, attach files of at most 10 MiB each, other than a ZIP, because a larger file
   of another type is named on the task as not stored; check its raw size with **Show original**
   (**Download original** saves the whole message) before relying on it.
5. **Confirm**, within about two minutes: exactly one task per test email, each on the board its
   address routes to, with the sender and original recipient recorded; the reply is a comment on
   the first task; the test messages carry `pact-delivered` in the mailbox and none carries
   `pact-retrying`; the Email intake page
   shows them processed and nothing unrouted or failed. Check an alias especially: its task must
   say the alias, not the shared mailbox, as the recipient. The pasted screenshot must be an
   attachment on its task, and the large message must become one task with all its attachments,
   never stay unlabelled. In **Show original**, the copies sent to aliases routed into the mailbox
   must carry `X-Gm-Original-To` naming the alias, and no `List-Id`, `List-Unsubscribe` or
   `Precedence` list header, which the screening would ignore as list mail.
   Then check that a repeat creates nothing: with Gmail's conversation view off (**Settings → See
   all settings → General → Conversation view off**), remove `pact-delivered` from one delivered
   test message. Within about two minutes it carries `pact-delivered` again, its row on the Email
   intake page says **Delivered 2 times**, and no new task or comment appears.
6. **Only then** turn off the previous automation, and record the cutover in the instance's
   private operating record.
7. For the first days, look at **Needs attention** on the Email intake page and the
   `pact-retrying` and `pact-rejected` labels in the mailbox daily, then weekly, with the
   Executions log for why a message was set aside; alerts cover the rest (see [Alerts](#alerts)). Ignored mail
   that should have been a task (a website form marked as automated, for example) is fixed by
   adding its sender to **Trusted senders** and pressing **Accept**.

**Roll back** at any point by running `uninstall` in the script, or by clearing **Accept inbound
email**. Nothing in the mailbox was changed except labels, so the previous automation continues
from the same mail. Tasks already created stay.

## Limits

- One mailbox-side forwarder is provided, for Google Workspace. Other providers need a forwarder
  that meets the transport contract, or a new transport calling `receiveMessage`.
- A message addressed to two routed addresses is one message with one Message-ID and becomes one
  task, on the route of the original recipient its copy names.
- A reply is threaded only when it references a message PACT ingested. A reply to mail that
  predates the intake becomes a new task.
- PACT does not reply to senders, and a comment on a task is not sent to the sender.
- Messages larger than the limit are refused at the endpoint and labelled `pact-rejected` by the
  forwarder; handle them from the mailbox. PACT records and alerts one it can attribute to the
  forwarder, by its headers only. A message over 50 MiB never reaches PACT, so PACT has no
  record of it: the forwarder labels it `pact-rejected`, or keeps it under `pact-retrying` when only
  Gmail's estimate is over 50 MiB.
- The forwarder gives up on a message only for the reasons in
  [When the forwarder gives up](#when-the-forwarder-gives-up); every other failing message waits
  for a person under `pact-retrying`. How much memory Apps Script allows a run, and so which
  messages stop it, is Google's and can only be observed in a live mailbox.
- A reply to a closed task is never added to it; it becomes a follow-up task. Reopening a task
  is a person's decision.
