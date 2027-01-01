# Operating PACT

POC files live outside PostgreSQL. Configure [private R2 storage](R2-STORAGE.md) before hosted POC use and follow the [checkout/check-in workflow](POC-WORKFLOW.md). A database-only backup is insufficient once POC versions exist.

## Configuration and local setup

Use the commands in [README](../README.md). Each deployment needs its own PostgreSQL database, `PACT_SESSION_SECRET`, `API_KEY_PEPPER` and `WIKI_PUBLIC_ORIGIN`. Set the origin to the exact HTTPS origin in hosted environments. Keep secrets in the hosting secret store. `PACT_SESSION_SECRET` signs browser sessions, task cursors and POC preview links; an instance configured before the Payload removal may keep the same value under `PAYLOAD_SECRET` (and its origin under `PAYLOAD_PUBLIC_SERVER_URL`), and both names are read. Changing the session secret signs everyone out and invalidates outstanding cursors and preview links; a changed pepper invalidates API-key verification. The [cutover runbook](PAYLOAD-CUTOVER.md) covers moving an existing instance.

Browser sign-ins last 30 days from login or successful renewal. The workspace renews
the existing HTTP-only session cookie on opening a visible page and, at most once per
hour per mounted workspace, on keyboard/pointer activity or returning to the tab.
No unattended timer keeps a background tab signed in. Returning within the 30-day
window renews access; after that, sign in again. Existing unexpired two-hour cookies
receive the longer lifetime on their next renewal. Expired cookies require a new login.
The browser renewal endpoint verifies the session cookie against the stored session row, then updates
only that row. It checks the origin and rejects disabled accounts
and revoked or expired sessions. It stores no token in browser local storage. Sign-out revokes the
server session and clears the cookie; workspace refresh and sign-out are serialized
within a tab, and across tabs in browsers supporting Web Locks. Deployment preserves
sessions when the database and signing secret are retained. API key expiry and the
one-hour POC preview lifetime are separate and unchanged. Renewal stops 90 days after sign-in,
so everyone signs in again at least that often, including people whose session was renewed by an earlier release.

A new password ends the member's other sessions and cancels a recovery link that is still waiting; a new
email cancels the link too. Members enter their current password to change either one on their own
account. New passwords need at least 12 characters, and existing shorter ones keep working until changed.

Bootstrap the first admin with `npm run create:admin` and one-time `SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD`. Remove those variables afterward. Create members, set roles and section scopes, lift a sign-in pause and issue recovery links on `/admin/members`. Password recovery by email uses `/admin/forgot` and the SMTP settings below; without email, an administrator issues a one-hour recovery link from the members page and passes it on privately. Reader accounts cannot edit tasks or elevate themselves. API keys need an active sponsor, explicit scopes, section grants and board IDs; issue short expirations and revoke unused keys. People have instance-wide board access; per-board human membership is outside v1.

Set site branding in Site Settings and board timezone/schema in Settings. Store no customer identity in source code. Email requires `SMTP_URL`, `SMTP_FROM_ADDRESS`, optional `SMTP_FROM_NAME` and a switch: `PACT_EMAIL_ENABLED=true` turns on email alone, and `PACT_EXTERNAL_EFFECTS_ENABLED=true` still turns it on with every other outbound effect. Any SMTP provider works; for Resend, use a send-only key scoped to the sending domain in `smtps://resend:<key>@smtp.resend.com:465`, one key per instance so each can be revoked alone. With email disabled, the recovery page tells everyone to ask an administrator and no reset link is logged, and notifications stay in the app. Verify actual mailbox delivery before inviting users. Never set either switch on a restored or test copy.

### Repeated wrong passwords

PACT does not lock accounts. After five wrong passwords, sign-in pauses for up to ten minutes for
whoever entered them. A browser that has signed in to the account with its current password is counted on
its own, so its owner still gets in while strangers are held back, even at the same network address. A browser
that is already signed in is recognized from its next renewal. All other callers together get 20 tries per account in ten
minutes. An email without an account gets the same limits and answers. **Allow sign-in now** on the
members page, or a finished password recovery, clears the counts for one account. Recovery email is
limited to three an hour for each mailbox.

If no administrator can sign in, someone with server access runs `npm run recovery:link -- person@example.com`.
It lifts the pause and prints a one-hour recovery link for that member. Administrators cannot issue a link for
themselves on the members page, because changing your own password takes the current one.

Set `PACT_CLIENT_ADDRESS_HEADER` to the name of the header in which your ingress puts the caller's
address, so that strangers are counted per address and one address cannot try many accounts. Railway sets
`X-Real-IP`. Use only a header that the ingress always replaces and that holds one address: a header a caller can
set lets them choose what they are counted as. Behind a second proxy or CDN, name the header that carries
the original caller, or leave the variable unset. Without it, all callers without a known browser share one count per account,
and nothing slows one caller down across many accounts. An address is held back after 50 wrong passwords in ten
minutes; browsers its accounts already know are not.
Two password checks run at a time and up to 40 wait, known browsers first, so a flood of sign-ins gets
"Sign-in is busy" and does not slow the rest of the workspace. Limit request rates at the ingress to keep a flood out altogether.
`pact.attempts` holds the counts under keyed hashes, with no email or network address, and finished counts are deleted.

### Inbound email

Email intake turns mail handed over by a mailbox-side forwarder into tasks. It is off unless the
web service has `PACT_INBOUND_EMAIL_ENABLED=true` and a `PACT_INBOUND_EMAIL_SECRET` of at least 32
random characters, and an administrator has saved a route with **Accept inbound email** on under
`/admin/inbound-email`. PACT holds no mailbox credential; the secret can only submit a message.
Optional `PACT_INBOUND_EMAIL_SECRET_PREVIOUS`, `PACT_INBOUND_EMAIL_MAX_BYTES`,
`PACT_INBOUND_EMAIL_RATE_PER_MINUTE`, `PACT_INBOUND_EMAIL_CONCURRENCY`, `PACT_INBOUND_EMAIL_READ_SECONDS` and
`PACT_INBOUND_EMAIL_BAD_SIGNATURES_PER_MINUTE` are described in the [inbound email guide](INBOUND-EMAIL.md),
with the forwarder's install steps, the message states, alerts and the procedure for moving a mailbox.
Apply migrations `0038-inbound-email` and `0040-inbound-email-followups` before starting the release.
Legacy migration `20261030_email_grant` and platform migration `0041-email-grant` add the
`email:manage` grant and give it to live administrator-sponsored keys that already hold
`boards:manage`; `npm run migrate` applies them in that order.
The worker's `inboundEmail` pass retries failed messages, clears expired raw copies and alerts
administrators when `PACT_JOBS_ENABLED=true`. The proxy does not run on `/api/inbound-email` (see
[Request bodies](#request-bodies)); keep a hosting ingress limit at or above the message limit. Leave the switch unset in restored and
rehearsal environments. Logs name events, row IDs, states and sizes, never addresses, subjects or
bodies: `inbound_email.received`, `inbound_email.rejected`, `inbound_email.refused`,
`inbound_email.refusal_not_recorded`, `inbound_email.busy`, `inbound_email.rate_limited`,
`inbound_email.store_failed` and `inbound_email.failed`.

## Deployment and releases

`main` is the observed PACT integration target. Use scoped topic branches and reviewed PRs. No `development` or release environment is assumed. Tag a reviewed commit for a release and deploy that immutable revision to an isolated test instance first. GitHub workflow configuration is provided; branch rules and CodeRabbit must be independently verified before claiming enforcement.

The Docker image installs the lockfile, builds Next with Webpack and runs as the non-root `node` user. Files are copied with `--chown` and the build runs as that user, so there is no recursive ownership pass over `node_modules`; that pass previously added a duplicate layer and about four minutes to every build, export and push. On Railway each service keeps its own deploy settings; the repository carries no Railway config file, because one codebase serves several projects and Railway retired config-as-code files. Set them on every instance:

| Service | Start command | Pre-deploy | Health check | Restart | Other |
|---|---|---|---|---|---|
| `pact` (web) | `npm start` | `npm run migrate` | `/health`, 100 s | on failure, 3 retries | |
| `worker` | `npm run worker` | none | none | always | `PACT_WORKER_INTERVAL_SECONDS=30`, `PACT_JOBS_ENABLED=true` |
| GitHub sync | `npm run sync:github` | none | none | never | cron `0 6 * * *` |

Every service sets `RAILWAY_DOCKERFILE_PATH=Dockerfile` so it builds the same image, and the worker and sync services reference the web service's variables (`${{pact.DATABASE_URL}}` and so on) rather than copying secrets. The health endpoint contains no project data. It reports process availability, not database readiness; run `npm run verify:platform` and authenticated smoke tests as separate release checks.

`npm run migrate` applies the ordered legacy schema migrations (`src/modules/migrations/legacy`, recorded in `public.payload_migrations` under their original names) and then the checksummed platform migrations. `npm run migrate:status` reports both. Never point local development at a hosted customer database. Do not edit an applied migration; introduce a new ordered migration, review compatibility with the previous app version, and test it against an isolated restored copy. A repeated initial migration is tested; a future-version upgrade still needs its own rehearsal.

Run `npm run worker` on a controlled scheduler (for example once per minute) with the same database and secrets. It performs one bounded pass and exits. Alternatively run it as its own always-on service with `PACT_WORKER_INTERVAL_SECONDS=30`: it then runs a pass every 30 seconds, logs each pass as one JSON line, keeps going after a failed pass and finishes the current pass on SIGTERM. Without a worker nobody is notified: events wait in `pact.outbox`. In always-on mode the worker delivers notifications on its own loop every `PACT_OUTBOX_INTERVAL_SECONDS` (default 5) instead of in the main pass, so a slow pass does not hold up assignments and mentions. After a minute of empty checks the wait doubles on each empty pass up to `PACT_OUTBOX_IDLE_SECONDS` (default 15, maximum 60). The first assignment or mention after inactivity can therefore wait that long for pickup. Finding work or hitting an error restores the fast interval immediately. Agent messages are off unless `PACT_AGENT_MESSAGING_ENABLED=true` is set on the `pact` service; `PACT_AGENT_MESSAGE_RETENTION_DAYS` (1-90, default 14) sets how long message text is kept, and housekeeping clears expired text on each pass. Reads refuse expired messages even when jobs are off, so a restored copy never shows text past its expiry. Multiple workers use transactional locks and deduplication. Enable `PACT_JOBS_ENABLED=true` only after schedule and notification validation. Enable external effects separately after integration checks. Monitor failed schedules, pending deliveries, pending task actions and operation error codes; do not log source bodies or credentials. Each actor may make 300 requests a minute; `PACT_RATE_LIMIT_PER_MINUTE` raises that where one identity legitimately drives a whole workload, such as a test instance running an automated suite. A tripped limit returns `RATE_LIMITED`.

The outbox pass fans task events out to assignees, subscribers and mentioned members or agents, and queues `pact.webhook_deliveries` for agent identities with a webhook. The webhook pass posts signed deliveries only when both jobs and external effects are enabled, retries with exponential backoff up to six attempts, and marks exhausted rows failed. Monitor `pact.webhook_deliveries` with state `failed` and `last_error`. Agent inboxes and the board feed work without the worker for reads; notifications appear after the next outbox pass.

Each outbox entry is delivered in its own savepoint, so one that fails does not undo or hold up the rest of its pass. A failed entry stays `pending` with `attempts` and `last_error` set and waits before its next try (30 seconds, doubling, at most an hour). After eight failed attempts it is marked `failed` and is no longer tried. `npm run verify:runtime` exits nonzero while any entry is `failed`, or `pending` more than 15 minutes past its time, which usually means no worker is running. Inspect them with `SELECT id,payload,attempts,last_error FROM pact.outbox WHERE state='failed'`. After fixing the cause, requeue one with `UPDATE pact.outbox SET state='pending',attempts=0,available_at=now() WHERE id=...`; delivery writes are deduplicated per event, so a retry does not notify anyone twice.

An entry whose own row cannot be updated (for example a trigger or constraint rejecting it) is set aside in `pact.outbox_deferred` instead, so the entries behind it keep moving. After eight such tries its `until` is `infinity`: it stays `pending` in `pact.outbox` but is never selected, and `npm run verify:runtime` reports it as `set_aside_outbox`. Find them with `SELECT o.id,o.payload,d.attempts,d.reason FROM pact.outbox o JOIN pact.outbox_deferred d ON d.id=o.id WHERE d.until='infinity'`. After fixing the cause, release one with `DELETE FROM pact.outbox_deferred WHERE id=...`.

Migration 0043 rewrites tasks the earlier decision forms left in ordinary task text: those found through their create
events, and any whose current title and description together are still what a form writes. It records each one in
`pact.legacy_decision_titles` and the upgrade time in `pact.decision_form_upgrade`, and writes a `tasks.update` history
event by `service:upgrade` for each task it changes (no notification). After it, every reader sees a task's text as
stored. History written before the upgrade (events, notices, queued webhooks) is shown to readers without documentation
access in the generic wording. A title and description saved together in an old form's shape (its title, its generated text and a link or
proposal ID naming the decision) are stored in the generic wording; other text is stored as written.

A host that keeps the previous release serving while migrations run (Railway does) can let an old process create one
more such task after the scan, so once the new release serves, run `npm run rewrite:decision-forms` on each instance.
It repeats the step, changes nothing already rewritten, keeps the first upgrade time, and retries if it deadlocks with
a live write.

Webhooks carry decision and document details only to an agent that can read documents when the delivery is written and again when it is sent: an enabled agent with a live key holding `wiki:read` and the documentation section, whose sponsor is enabled and still has both. Otherwise task events are sent without decision details, and `record.published` and `decision.applied` are skipped.

Before processing the outbox, each enabled worker pass checks a bounded set of recorded dependency blocks for missed releases. Completion follows the prerequisite's dependent links; a task returns to its board's ready status only after every task and decision blocker clears. The worker also recognizes retained settled links and recorded link removal in the current blocked episode. A manual block without dependency evidence stays blocked. Concurrent passes lock boards and task rows to emit one versioned release event and notification per transition. Keep the worker and web application on the same revision.

The outbox pass also queues `pact.email_deliveries` for people whose email settings (`/account/email`, stored in `pact.email_preferences`) want that kind of notification, only while email is enabled. Only the daily summary starts on. People can enable offer emails and other categories separately. The email pass sends them through SMTP, reads each person's settings again before sending, skips a notification already read in the app or older than 24 hours, retries a refused send with exponential backoff up to five attempts and marks exhausted rows failed. Monitor `pact.email_deliveries` with state `failed` and `last_error`. Agents are never emailed. Migration 0028 marked every event still queued at that point `skipped`, so notifications started fresh rather than delivering a backlog.

The daily summary is generated on the first worker pass at or after 8 AM in each
board's configured timezone. A later pass catches up for that local date; it does
not send missed days. Concurrent passes create at most one summary per recipient,
board and local date. The summary includes assigned, unarchived tasks that are
neither done nor canceled and have a due date or `reviewOn` date of today or
earlier. In review status alone does not qualify. With no eligible dated tasks,
no summary is generated, even when email is enabled. Delivery still follows each
person's email choices and the worker's email-delivery pass.

## Runtime limits and monitoring

The web bell and inbox use the existing notification worker. Apply migrations
0033 and 0034 before deploying the application and deploy its worker from the same
revision so new entries have the correct category and versioned releases can be
recorded. The migrations preserve IDs, read state and email choices. The browser refreshes while visible every 20 seconds; it does
not process pending outbox events. Verify assignment, mention, decision and summary
delivery through the [notification acceptance procedure](NOTIFICATIONS.md#installation-and-acceptance).
Personal in-app settings live in `pact.in_app_preferences` and do not disable
notification storage or change email preferences. Retain these tables and all
notification history in backups and isolated restore rehearsals.

The authenticated web application observes its release definition in
`pact.releases`; the worker announces its matching version in bounded batches.
Retain those immutable definitions and observation timestamps with notification
history. A changelog read does not activate a release. Verify rollout and rollback
through the [release and changelog standard](RELEASE-POLICY.md).

Apply platform migrations 0016 and 0017 before the runtime-controls release. They add
expiring stream leases and an index for ephemeral rate-counter cleanup. Existing
application versions can run against these additive tables/indexes. Roll back the
application without dropping them.

`/health` remains process liveness. `/ready` opens a separately bounded database
connection and returns only `ready` or a generic 503 `unavailable`. Its connect and
query deadlines are one second each. Use it for readiness alerts; do not turn a
database outage into a process restart loop. Each concurrent readiness probe can
use one additional connection, so keep probe concurrency small.

Application PostgreSQL defaults are ten connections, a two-second connection wait,
15-second statement timeout, five-second lock timeout and 30-second idle transaction
timeout. There is one application pool. Configure
`PACT_DB_POOL_MAX`, `PACT_DB_CONNECT_TIMEOUT_MS`,
`PACT_DB_STATEMENT_TIMEOUT_MS` and `PACT_DB_LOCK_TIMEOUT_MS` only after accounting for
every replica, worker, migration and monitor connection. Long migrations/imports may
need an explicit statement deadline up to 600000 ms in their isolated process.
Keep reserve capacity for recovery and administration.

`npm run migrate` uses a separate child-process budget: 15 seconds to connect,
120 seconds per statement and 30 seconds for locks. Override these with
`PACT_MIGRATION_CONNECT_TIMEOUT_MS`, `PACT_MIGRATION_STATEMENT_TIMEOUT_MS` and
`PACT_MIGRATION_LOCK_TIMEOUT_MS`, within the same pool bounds. These settings do
not change request-serving deadlines. The platform stage runs only after the legacy
stage succeeds; failed migrations exit nonzero and are not blindly retried.
Use this combined command for deployment migrations. `migrate:legacy` and
`migrate:platform` run alone retain the ordinary database settings.

Live feeds admit three streams per actor and 100 per instance by default, enforced
through PostgreSQL across replicas. `PACT_STREAM_ACTOR_LIMIT` and
`PACT_STREAM_INSTANCE_LIMIT` override those bounds. Leases expire after 90 seconds;
active consumers renew them. Cancellation releases admission, slow consumers close,
queued output is bounded, and browser sessions are rechecked while streaming.
EventSource resumes automatically after transient failure or the ten-minute lifetime.
Authentication failures stop live mode. An oversized event asks the UI to refresh.
Each subscriber retains its own authorization checks; no shared private feed cache
is introduced. Measure idle-stream query volume before raising these limits.

Preview assets have a separate per-actor budget of 1200 requests/minute, configured
with `PACT_PREVIEW_RATE_LIMIT_PER_MINUTE`. Interactive requests retain their own
300/minute default. Both limits remain enforced; opening a gallery no longer consumes
the budget for edits.

Housekeeping runs independently of enabled digest/integration jobs, both in the
worker and at most once per five minutes per serving process during rate limiting.
It deletes at most 1000 old counters per pass, expired stream leases, and up to 5000
rows per pass of MCP request telemetry (`public.mcp_usage_events`) older than 90 days.
Immutable history, versions and files are excluded. PostgreSQL reuses the freed space
but does not return it to the disk until an operator runs `VACUUM FULL` on that table,
which blocks agent requests while it runs.

Schedule `npm run verify:runtime` as an operator monitor. It emits only queue counts
and current-process pool statistics, and exits nonzero for failed, expired or overdue
webhook deliveries or an unavailable database. Alert on those failures and on
`operation.failed`, `operation.slow`, `database.idle_connection_failed` and
`housekeeping.failed` logs. Unexpected operation logs include the response correlation
ID; raw exceptions, request bodies, SQL and credentials are excluded. Readiness and
local smoke tests do not establish hosted alert delivery or production capacity.

## Backup, restore and rollback

Back up both `public` and `pact` schemas, sequences and migration metadata. They jointly hold users, keys, legacy content, artifacts, approvals, tasks and receipts. Store encrypted backups outside the repository under an agreed retention policy. Use a consistent PostgreSQL dump or provider snapshot. Never dump a customer database into Git.

Restore to a new isolated database, disable jobs and outbound effects, and configure a separate origin. Inventory every table and compare row counts and hashes while the source is quiescent. Verify artifact links, IDs, versions, approvals, permissions and authenticated browser/MCP flows. The supplied `npm run rehearse:restore` is deliberately restricted to the local synthetic Docker container; it does not implement a production backup schedule or RPO.

Before release, record the previous image/commit, database snapshot and exact rollback procedure. For additive changes, prefer rolling back the app if schema compatibility has been proven. Otherwise restore into a new database and switch the isolated test instance first. Never automatically run destructive down migrations against a customer database. Measure restore time and agree the allowable downtime with the operator.

## Optional knowledge and task migration

Skip this section for a clean installation. For an existing project, the source systems remain authoritative until an explicitly authorized cutover. Follow their access rules, use a project-scoped connection and verify the selected source board before accessing it. Store real endpoints, board IDs and connection details in private instance configuration.

1. Inventory live wiki tables, source text, revisions, slugs, relations, HTML artifacts, users and publications. Preserve origin and hashes. Classify legacy publications explicitly without fabricated approval receipts.
2. Inventory source tracker items/subitems, column definitions, people, status labels, dates, updates/history and external links. Decide which retained archive supplies history that cannot be represented as task fields.
3. Export into controlled storage outside Git. In Settings, supply the items CSV, the optional updates CSV, verified source board ID, mappings and durable archive URL. Dry run returns row rejections, unsupported columns, unmapped people and update counts. It makes no writes.
4. Review every rejection and unsupported column. The importer maps title, status, owners, due date, priority, an info link, created date and parent IDs. Several owners become the first mapped assignee plus followers, recorded in a comment. Updates become comments whose text names the original author, time and post; attachments stay in the archive. It does not transform arbitrary custom columns. Extend reviewed mappings or preserve an accepted archive before cutover.
5. Apply only the reviewed hash against the unchanged board schema. Repeated legacy item IDs and update post IDs are skipped; existing imported items and comments are not overwritten, so a later export can add new updates. Reconcile source/import counts, links and dates independently. Migration 0005 adds the comment legacy key used for this.
6. Operators without a browser session on the instance host can run the same operation with `npx tsx scripts/import-monday.ts <plan.json>` (dry run) and `--apply <hash>`; the plan names the acting administrator, board, archive URL, CSV paths and mappings, and stays outside the repository.
7. Rehearse the final freeze/delta, rollback and ownership transfer. The importer is not an automatic delta synchronizer. Do not switch task ownership or retire the source tracker until the operator accepts the reconciled result.

## Second deployment

`npm run verify:reuse` creates an empty local database, applies the same migrations twice and asserts no seeded users/tasks. Hosted reuse additionally requires a separate project, database, secrets, branding and integration mapping, followed by an actual next-release upgrade. Use an empty database and independent storage for the second deployment; copying another instance does not prove clean reuse.

## Proxy headers and outbound destinations

`PACT_TRUST_PROXY_HEADERS` defaults to false. PACT uses the actual Host header for
preview isolation. Enable forwarding only when ingress replaces inbound
X-Forwarded-Host with one validated host and prevents direct access that bypasses
that ingress. Comma-separated forwarded host chains are rejected. Test both
application and preview hostnames after upgrading; a client-supplied forwarded
host must not make application-origin content lose its preview sandbox.

Application pages send a framing/base/object CSP, SAMEORIGIN framing, restrictive
camera/microphone/geolocation permissions and strict-origin-when-cross-origin
referrers. HTTPS-configured instances also send a one-year HSTS policy without
subdomain inheritance. Pages also carry a script policy: only scripts marked with
that response's one-time nonce run, plus the scripts they load, so inline handlers,
`javascript:` links and injected script tags do nothing, and forms post only to the
application itself. The policy depends on each page being rendered for its request,
so do not serve application pages from a shared cache, and do not let an ingress or
analytics tool insert its own script tags. Styles, images and connections are not
restricted by it. Artifact and preview routes retain their own stricter
sandbox/network policies.
Check actual ingress responses, TLS and cookie flags on the selected hosted
instance. Local HTTP checks cannot establish those deployed settings.

### Request bodies

For a non-GET, non-HEAD request that the Next.js proxy (`src/proxy.ts`) runs on, Next.js copies
the body as it arrives, holding up to `proxyClientMaxBodySize` in memory, and does not route the
request on until the whole upload has arrived. Every route that accepts a body is therefore left out
of the proxy matcher and wrapped in `outsideProxy` (`src/lib/route-policy.ts`), which applies the
same preview-host refusal and response headers. A route whose credential travels in a header or session
cookie checks it before reading the body. Sign-in and other public account requests, and the GitHub
webhook, whose signature covers the body, cannot; email intake checks its switch and signature
headers first. Every one except email intake refuses a declared length over its limit unread and
stops reading at it. Email intake reads a signed message past its acceptance limit, up to a
separate refusal-read limit, to record an attributable refusal:

| Route | Limit |
| --- | --- |
| `/mcp`, `/api/pact`, `/api/admin` | 1,100,000 bytes |
| `/api/users/*`, `/api/v1/api-keys`, `/api/v1/api-keys/{id}` | 64 KiB |
| `/api/github` | 1,000,000 bytes, read before its signature can be checked |
| `/api/inbound-email` | see the [inbound email guide](INBOUND-EMAIL.md) |
| `/api/pocs/{id}/checkin` | 25 MiB ZIP |
| `/api/tasks/{boardId}/{taskId}/attachments` | 50 MiB ZIP, 10 MiB other files |

`experimental.proxyClientMaxBodySize` (`next.config.mjs`) caps what the proxy can buffer for a
stray body sent to a page or a read-only route at 64 KiB; Next.js truncates anything beyond it.
`src/proxy.test.ts` fails when a route file with a POST, PUT, PATCH or DELETE handler is matched by
the proxy or has a handler outside `outsideProxy`. Keep a hosting ingress body limit at or above
the largest route limit that instance uses.

Webhooks default to public HTTPS destinations. Optional comma-separated
`PACT_WEBHOOK_ALLOWED_ORIGINS` restricts them to exact origins, including scheme
and port, with no trailing slash. `PACT_WEBHOOK_PRIVATE_ORIGINS` deliberately
approves private/loopback destinations for those exact origins; if both settings
are present an origin must satisfy both. Plain HTTP is allowed only for explicitly
approved loopback origins. Existing private webhooks need this configuration
before the worker upgrade. Credentials in URLs and URL fragments are refused.

Each delivery resolves and validates addresses at connection time, pins one
validated result to its socket and rejects mixed public/private DNS answers unless
private routing was approved. Metadata/link-local, multicast, documentation and
reserved ranges stay blocked. Redirects are not followed, response bodies are
discarded and the delivery deadline covers connection and response headers.
Failures store a generic reason rather than endpoint URLs, query tokens or remote
messages. Keep an infrastructure egress policy as an additional boundary and
verify an authorized receiver in the actual deployment before enabling effects.

## Board guides

Platform migration `0042-board-guide` adds `guide` and `guide_updated_at` to `pact.boards`. It is
additive; the previous application ignores both columns. `npm run migrate` applies it before the new code
serves. A guide is project content: back it up and restore it with the database, and keep instance facts
such as people and handles in the guide, never in platform code.

## Board presentation

Task detail responses include the latest 50 comments and activity entries by
default. `historyLimit` accepts 1 through 100. Follow `commentsNextCursor` and
`activityNextCursor` with `tasks.history`, specifying `boardId`, `taskId`, `kind`
as `comments` or `activity`, and `cursor`. Each page is chronological; prepend
older pages. Cursors are signed and bound to the caller, task and history kind.
Every page rechecks access. Clients that previously assumed `tasks.get` returned
complete histories must follow these cursors. Apply migration 0018 before serving
the new code to add task/timestamp/id indexes; it is additive.

Interactive exports default to 2,000 tasks and 20 MiB of serialized data. Set
`PACT_EXPORT_TASK_LIMIT` up to 10,000 and `PACT_EXPORT_BYTES_LIMIT` up to 128 MiB
only within the instance's memory budget. Oversized requests fail with instructions
to narrow filters or use `tasks.list` and `tasks.history` pagination. JSON history
size admission and reads share a database snapshot. The overall export remains
live across task pages; freeze writes for migration reconciliation.

Platform migration 0006 relabels the default priority `normal` from "Normal" to "Medium" on every board that still carries the original label; the option id, tasks and filters are unchanged. Status and priority cells are colored from `src/lib/board-colors.ts`, with default status ids and priority ids mapped to fixed tones and other options to a stable palette. The migration is additive and safe to apply before deploying.

## Member profiles

Legacy migration `20260916_user_profile` adds `users.display_name` and `users.avatar`. Members edit both from the account menu in the header; the browser downsizes the chosen image to a small square JPEG stored as a data URL of at most 40,000 characters, so no object storage is involved. Names and pictures appear on tasks, comments and activity with the email on hover. Administrators can also set them on `/admin/members`. The migration is additive.

## Decision keys and task links

Platform migration 0015 adds `pact.proposals.decision_number` and `decision_key` (`DECI-n`, numbered in
creation order) and the `pact.task_decisions` table, then turns every existing `externalLinks` entry with
`externalId: "change:<proposal id>"` into a link row. It is additive and safe to re-run: the identity
conversion is guarded, and the backfill ignores links it has already made. Nothing is removed — the
`change:` entries stay in each task's data and the application keeps writing them alongside the rows, so
the previous application still reads its links after the migration.

Run it before the new code serves. On Railway the web service's pre-deploy command, `npm run migrate`,
runs ahead of the release, and the board reads `decision_key` and `pact.task_decisions`. On an instance
deployed another way, run `npm run migrate` first. Back up and restore link rows with the database; both
foreign keys cascade, so a restore that drops a task or a decision drops its links with it.

## Agent collaboration upgrade

Run `npm run migrate` before deploying the September 16 application. It applies legacy migration `20260916_agent_identity` (`api_keys.agent_id`, `users.handle`) and platform migration 0004 (`pact.agents`, `pact.events.seq`, `pact.comments.mentions`, `pact.webhook_deliveries`). Both are additive; the previous application keeps working against the migrated schema. Existing events receive feed sequence numbers in physical order. Back up and restore agents and webhook deliveries with the database. Webhook secrets are stored in the database and shown once; rotate them from `/admin/mcp` if a backup is exposed. See [agent collaboration](AGENT-COLLABORATION.md).

## Context discovery upgrades

Run ordered platform migration 0003 before deploying the application. Verify PostgreSQL pg_trgm is available on the isolated candidate. Back up discovery settings and immutable code snapshots with the database; monitor aggregate snapshot growth. Restores must retain approvals, applicability, revision pins and code provenance with jobs/outbound effects disabled. See [context discovery](CONTEXT-DISCOVERY.md) for browser/MCP workflows, limits and permissions.
