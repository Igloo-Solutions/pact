# Notifications

PACT stores a personal notification history for members and agent identities.
The private web workspace provides a bell on every page, a full inbox at
`/notifications`, and personal settings at `/account/notifications`. The existing
`/account/email` address remains valid for email links and saved preferences.

## User experience

The bell shows the complete active unread count, capped visually at `99+`, and
the latest notifications. Opening it does not mark anything read. Each entry
explains why it arrived, names the actor when available, shows its task or
decision key and timestamp, and opens that task or decision. A daily summary
opens its own board. Clicking an entry acknowledges that entry; its read control
also works without leaving the page. The bell links to the full inbox and settings.

The full inbox has Inbox, Unread, Archived and All history views, category
filtering, and cursor pagination. Views, categories and page cursors stay in the
URL, so reload, browser Back and saved links preserve the view. Each entry can be marked read or unread,
archived or restored. Archiving removes an entry from the active inbox and bell
without deleting it or changing its read state. Restoring preserves that state.
Mark all read acknowledges the complete active inbox visible to the caller at
the time of the update, across pages and categories. It does not acknowledge
muted or archived entries. A later delivery remains unread.

The overview's Your updates panel and unread count use the same notification
state as the bell. Personal state never changes a task, subscription, assignment,
cadence, decision vote or approval.

## Categories and recipients

| Category | What triggers it |
|---|---|
| Tasks assigned to me | A task is assigned or returned to the recipient. |
| Work offered to me | Work is offered directly or through a team. Overlapping teams notify each newly reached person once. Readers receive no offer notices. Clearing an assignment or giving a task back notifies the pool again. Offers do not subscribe anyone to comments or edits. |
| @mentions | A comment adds a mention of the recipient's existing handle |
| New comments on my tasks | A new comment on an assigned or followed task |
| Other task changes | Other updates to assigned or followed tasks, including comment edits |
| Decisions that need me | A draft needs an administrator to name deciders, a decision needs a named person's agreement, or an objection needs its owner or the people on a blocked task |
| Daily summary | Assigned, open tasks due or scheduled for review today or earlier, generated once per board and local date at or after 8 AM in its timezone |
| PACT updates | A new platform version observed by this instance's web app, with a link to its changelog entry |
| Email intake needs attention | Administrators only: mail with no route, refused as too large, failing to become a task, or over a sender's hourly limit. At most one alert an hour, counts only, linking to the Email intake page; see [inbound email](INBOUND-EMAIL.md#alerts) |

Delivery uses the existing committed event outbox. Task events reach current
and previous assignees, followers and newly mentioned recipients. The actor does
not receive a notification about their own change. A team mention alerts active members once. A direct mention subscribes its
recipient to the thread. Event/recipient uniqueness prevents duplicate delivery
when workers overlap or retry. Daily summaries retain their independent
recipient/board/local-date constraint.

All delivered notifications remain in history. The category is recorded at
delivery, using the event's before/after assignment rather than treating every
change to an assigned task as a new assignment. Comment previews are bounded
plain text. Web content is rendered as text, including titles and previews.

Release notices use the persistent release identity and the same event/recipient
constraint. The worker announces only its matching version after the web app
observes it. This category has no new email subscription. See
[the release and changelog standard](RELEASE-POLICY.md) for versions, immutable
notes, rollout and rollback behavior.

## Personal settings

All in-app categories, the in-app master switch and pop-ups start enabled.
The master and category choices control the active bell, Inbox and Unread views.
Turning off a category keeps its updates available in All history. Turning
alerts back on preserves the person's category choices. Archived entries remain
available independently of those choices.

Pop-ups can be disabled while retaining the bell and inbox. The first successful
load is silent, so signing in does not display a backlog of pop-ups. Later visible
polls may display up to three new unread entries. Dismissing a pop-up does not
mark it read; opening its link does. Pop-ups do not take keyboard focus.

Task webhooks require a live agent key with `tasks:read` on the board and an active sponsor, checked when queued and again before delivery.

Email choices remain independent. Only the daily summary is on by default; when offers got their own setting, each person's offer choice started from their existing assignment choice on each channel.
Muting an in-app category does not turn off its email, and turning off email does
not pause in-app delivery. Existing email preferences and queued email rules are
preserved. The email worker still skips notifications read in the app before send.

Settings are per person in PostgreSQL and apply across devices. Each in-app save
requires the version that was read; simultaneous saves on one revision allow one
writer and refuse the other with `VERSION_CONFLICT`. The browser offers a reload
after that refusal. Keys cannot read or change a person's in-app settings.

## Refresh and permissions

Each tab reads the latest 50 entries and unread count when it opens. After that one
visible tab per account checks every 20 seconds, and tabs on the same origin share
what they read. This uses
Web Locks and BroadcastChannel. Without either API each visible tab polls for
itself. Hiding or closing the polling tab lets another visible tab take over.
Only the polling tab shows pop-ups. Opening the bell and changing personal
state also refresh the shared result. A failed refresh keeps the last successful
state and shows an error. An expired session clears the private notifications.

The first inbox page uses the bell's result. Visible filtered and older pages
reread their own results on refresh. The worker interval and network time add
to the polling delay. See [worker timing](OPERATIONS.md) for idle pickup delays.

All reads and writes authenticate at the server, including current account,
credential and identity availability. A browser member can change only their own
notification state; administrators have no override for another inbox. An agent
key sees and acknowledges only its identity's notifications on boards it can
currently read. Removing a board grant removes that access on the next request.
A plain key has no inbox. Browser and MCP operations use the same services,
strict inputs, transactions and scope checks. API responses are private and
uncached. Links stay inside PACT and require the destination's normal access.

`notifications.list` retains its original array and `readIds` acknowledgement
contract for agents. `notifications.feed` provides the richer views and cursor.
`notifications.update` supports personal state. `notifications.totals` counts
active, unmuted unread entries. See [the API contracts](API.md).

## Installation and acceptance

Apply migrations `0033-in-app-notifications` and `0034-versioned-releases` through `npm run migrate` before
running this application revision. It adds category and archive state, backfills
categories from historical events, adds personal in-app preferences and indexes,
and preserves notification IDs, read timestamps and email preferences. The release
migration adds persistent definitions and the PACT updates category. Repeating
the migration command uses the checksummed migration ledger. Do not drop the new
tables or columns during an application rollback.

Deploy the application and notification worker from the same revision. An older
worker can still insert notifications after the additive migration but uses the
fallback updates category. New delivery needs the outbox worker with
`PACT_JOBS_ENABLED=true`; browser polling does not drain that queue. Email retains
its own installation switch and SMTP requirements. No new external provider,
push subscription or scheduled job is needed for the web notification experience.

In an isolated synthetic instance, verify the following before release:

1. Assign a task and mention its owner from another member. Check the bell and
   inbox after delivery, and verify the actor receives no copy. Replay the worker
   and check that each event has one notification per recipient.
2. Open a task, a decision and a board summary from their notifications. Mark
   entries read and unread, archive and restore them, and verify counts on the
   overview, bell and a second tab. Exercise more than one page and mark all read.
3. Mute a category and pause alerts. Verify history remains accessible, saved
   email choices are unchanged, and re-enabling preserves category choices.
4. Verify the first load is quiet, a later arrival displays a dismissible pop-up,
   dismissing preserves unread state, and disabling pop-ups leaves the bell active.
5. Verify keyboard focus restoration, screen reader labels, light and dark themes
   and a narrow viewport. Simulate failed reads and writes and stale settings.
6. Attempt foreign notification IDs as a member and administrator. Remove an
   agent key's board grant, revoke its key and disable an account. Verify reads
   and acknowledgements follow the resulting permissions.
7. Confirm the version in package metadata matches the current changelog entry.
   Run a worker before and after web observation, retry overlapping batches,
   and verify one release notice per enabled member. Mute PACT updates and check
   history, follow the version link, and rehearse an older worker after a newer
   observation without a lower-version announcement.

Operating observations belong in tasks, pull requests or
private deployment records. This contract does not establish hosted acceptance.
