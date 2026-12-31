# PACT milestones plan

Design record for milestones: the full vision agreed by Claude Opus 5.5 and GPT-6.2 Sol over nine review rounds
(November 30 2026), then revised after a product team review (scope lock, approvers, delivery in steps). This is intent,
not a statement of what is built or deployed; see
[MILESTONES.md](../MILESTONES.md) for the behavior that ships.

## Delivery

- **Fix now (0.18.0):** decision details private to keys without documentation access; hidden decision links kept on
  edit; outbox entries delivered and retried one at a time.
- **Release 1 (0.19.0):** milestones, "Reached when" checks, approvers and the scope lock, Triage with agent
  suggestions, the board column, filter and drawer picker, agent tools and hints, reaching with recorded exceptions,
  batch notices.
- **Release 2:** decisions linked to milestones (required or informational) and rolled up from blocking task links;
  readiness including decisions; "Decisions that need me" in milestone order with reminders; roadmap timeline with
  target dates and forecasts; slip alerts; overview panel; readiness nudge; group and sort boards by milestone; drag
  reorder; a saved view for the current milestone.
- **Release 3:** task dependencies across boards (project advisory lock, normalized priority rank,
  `tasks.release_dependents` through the outbox with an explicit operation registry); "depends on work outside this
  milestone"; pinned documents with revision adoption and an optional brief; the explicit `milestones:manage` agent
  grant.

## Scope lock (team review)

- Planned milestones are open: anyone who can edit a task places it.
- Activation is a request every named approver must approve. It records the milestone's top-level task set and goes
  stale if that set or the definition changes before the last approval.
- Once active, adding a task (from any write path, an agent suggestion, a move from another milestone, or making an
  outside task a subtask of a member) is a scope request naming the "Reached when" check it serves. Changing checks,
  rules or approvers is a change request. Every approver must approve; declining needs a reason.
- New subtasks under member tasks are breakdown, recorded in scope history, not held.
- A request whose cited check is reworded or removed, or whose milestone leaves active, goes stale.
- The owner runs order, assignments, dates, ticks and removal; removal notifies every approver. Whether removal
  should also need approval is an open team question.
- Measure: tasks requested for M1 after activation, approved versus declined.

## Engineering contracts for releases 2 and 3

The contracts below were agreed for the full vision. Release 1 implements the milestone, check, approver, request,
suggestion and placement parts in `src/modules/milestones`; the rest is for later releases.

## Model
- `pact.milestones`: id, key (M1..), title, outcome (markdown), belongs, excludes, owner_id, status planned|active|reached|dropped, position, start_date null, target_date null, brief_record_id null (optional brief document), version, created/updated, activated_at, reached_at/by, reached_with_exceptions jsonb (what was waived, why, by whom). Never deleted.
- `pact.milestone_checks`: id (stable), milestone_id, text, text_revision, checked_by/at for that text_revision. Editing text bumps text_revision and clears the tick.
- `pact.milestone_documents`: milestone_id, record_id, planned_revision, adopted_at/by. A newer published revision raises a flag; owner adopts (sets planned_revision) or adjusts.
- `pact.milestone_decisions`: milestone_id, proposal_id, required bool, created_by/at, waived_by/at/reason null. Direct link only; never implied by a document pin.
- Task rollup: decisions from `pact.task_decisions` where blocking=true, the linked task is itself open and unarchived (a subtask is judged on its own status), its effective milestone (its parent's, for a subtask) is this one, and proposal state in OPEN_STATES. Shown once per proposal with all relationships.
- Optional brief: a `milestone_documents` row with role brief; same planned_revision pin and adoption flow as any other document. An unadopted newer revision is advisory: flagged, never blocks readiness.
- Tasks: `data.milestoneId` on top-level tasks, generated uuid column, FK RESTRICT, CHECK subtasks store none; derived membership; parent change rules as agreed in round 2.
- Cross-board task blockers: extend `pact.task_blockers` project-wide. Pairwise board locks can't prevent cycles (A←B, C←D with concurrent B→C and D→A lock disjoint pairs), so every blocker write, same-board included, takes one project-wide transaction advisory lock before the cycle check. Dependency release (unblock.ts) runs across boards, and blocker reads, filters, counts and highestPriorityId use each task's own board definition. Both boards' grants required to create or read a link; a link to an unreadable board shows as a generic "waiting on a task you can't see". Cross-board priority: each priority's rank is its position in its own board's list, normalized to 0 (lowest) .. 1 (highest), with retired options keeping their position; a board with a single priority gives it rank 0.5, and blocksPriority sorting and the highestPriority summary both use this same rank function; blocksPriority sorts by the highest normalized rank among visible open blocked tasks, ties broken by board key then task number. highestPriorityId becomes highestPriority {boardId, priorityId, label, rank} so the UI renders the label from the board it belongs to (BoardClient no longer resolves it against the current board); the old field stays for same-board results during a deprecation window, announced through agents.changes.
- `pact.milestone_suggestions` as agreed in round 2.
- Milestone association history: when a decision is applied/closed/waived, record the milestones it was associated with at that moment, so later task moves don't rewrite how scope was settled.

## Lock order (one order for every milestone-related write; supersedes the earlier draft's "milestone after board")
1. Project blocker advisory lock, only for writes that add or remove blocker links.
2. Board locks, in board key order, for every board the write touches.
3. Milestone rows, in milestone id order (FOR SHARE for placement/reparent validation, FOR UPDATE for reach, drop, activate and definition edits).
Placement and reparent: own board lock, then the source/destination milestone rows. Reach: board locks for every board holding an effective task of the milestone (read the board set first, lock in key order, then lock the milestone FOR UPDATE and re-read the board set; if it grew, restart), then evaluate readiness. Placement holds its board lock and the milestone FOR SHARE, so a concurrent reach either sees the placement or the placement sees the reached status and refuses.
Dependency release: same-board release stays inside the task write (today's behavior). Cross-board release is enqueued through the outbox in the same transaction as a `tasks.release_dependents` row and processed in its own transaction that takes locks in the order above, so a task write never acquires the advisory lock or another board's lock after its own board lock.
Consumer: the existing outbox processor (src/jobs/outbox.ts) is the only consumer; it gains a handler for `tasks.release_dependents`, not a second worker on the same queue. The handler rechecks dependencies, updates the released tasks and marks its outbox row done in that one transaction, so acknowledgment commits with the release; a failure rolls both back and the row is retried. Outbox dispositions (replaces the earlier "leave handler-less rows pending", which would let unhandled rows fill every 100-row batch and starve releases and notifications):
- The processor keeps a registry with an explicit disposition for every operation: handled, or audit-only. Existing audit-only events (e.g. boards.create, boards.configure) are registered audit-only and marked done without work, as today.
- Each row runs inside its own savepoint (or per-row transaction). A handler error, or an operation with no registry entry, rolls back that row's effects only; the row then stays `pending` with attempts+1, last_error set and `available_at` pushed out by capped exponential backoff, and that bookkeeping commits. Uses the existing outbox columns (state, attempts, available_at, last_error), so no migration. The batch selects pending rows with available_at <= now(), so rows in backoff are skipped; once due they compete for batch slots like any other row, bounded by the attempt cap. `failed` is reserved for exhausting the attempt cap; failed and unknown operations are logged and surfaced on the operations page until an operator requeues them. (Today a thrown error rolls back the whole batch.)
- Rollout is worker-first: release N ships the tasks.release_dependents handler and registry with enqueueing disabled; once every running worker is on release N (old workers drained), release N+1 (or a runtime flag) enables enqueueing. An old worker therefore never sees a release row it would acknowledge without acting.

## Readiness (one function, used by page, overview, roadmap, nudge)
All effective tasks closed (done/canceled categories, unarchived open children still count) AND all current checks ticked at their current text_revision AND every required milestone decision applied (state applied) or waived. Task-rollup decisions block only through their open tasks. Closed-without-applying releases tasks (existing behavior) but does not satisfy a required milestone link. The nudge, page, overview and roadmap call this one function. Reaching re-evaluates it inside the reach transaction (locks per "Lock order" above); if unmet, the owner must accept exceptions, recorded in reached_with_exceptions as exact task ids, check ids + text_revisions and proposal ids with a reason.

## Decisions UI and notices
- "Decisions that need me": only cases the person can act on now, sorted by earliest visible active milestone position, then decision_number. An approver's entry also requires the proposal's base to match the document's current revision (the check vote applies), so stale proposals that awaitingDecisionSQL would include go to revision instead. Never alters task priority.
- Routing: outstanding approvers on the current actionable revision get reminders; objected/stale cases to whoever must revise; drafts to policy triage; a deferred case whose review date arrives goes to policy triage to reopen (nobody can vote until it does). Reminder clock starts when the current revision became actionable; one reminder per proposal per interval, deduped through the outbox, regardless of milestone count.
- Slip alert ("forecast slipped; required decisions open") lists both facts without causation claims.

## Visibility
Decision and document details require documentation access (canReadTaskContext); tasks require board access; a task-derived decision detail or ordering requires both. Visibility is applied before filtering, sorting, counting and notifying, so a named-decision filter (query-sql.ts) cannot confirm a hidden link. Covers markers, history, exports, activity/events (objection events carry decision key and objection text) and notification payloads. Task-only readers see a generic "waiting on a decision" state for tasks they can read; readiness marked partial. Decision-link writes (tasks.update decisions, milestones.link_decision) require documentation access; resolveDecision currently has no such check. Prerequisite fix, at the shared task write/read boundary (createTaskTx, updateTask, bulkUpdate and every MCP/browser/import path that calls them):
- Reads: redact decisions and change: externalLinks in tasks.list/get, decision filters and events for actors without documentation access.
- Writes: supplying decisions, or change: entries in externalLinks, on create or update requires documentation access. For a caller without it, an ordinary externalLinks edit is merged with the hidden links instead of replacing them, so unseen decision links are preserved (today refsFromLinks treats a supplied externalLinks array as the full decision set).
- Mutation results, idempotent replays, VERSION_CONFLICT/SCHEMA_CONFLICT details and other errors are redacted the same way as reads.
- Stored results: one projection function, applied with the caller's current grants at every return boundary, not at write time. That covers receipts replayed by idempotency, context.rebase_task reading a stored tasks.update receipt, and context.retry_task and pending-action lists returning stored results (src/modules/context/pending.ts). Stored payloads stay complete; only what is returned is projected, so a later grant change is honored both ways.

## Forecast and roadmap
Unit: top-level tasks. Rate: transitions into a done-category status by tasks effectively in that milestone over the last 6 weeks, read from task events (completedAt is cleared on reopen, so it can't supply history). A reopen removes that closure from the sample; a task moved out leaves the sample; cancellations reduce remaining scope but are not pace. Remaining includes scope added since activation. Under 3 weeks of history or under 5 done closures: "not enough history". Planned bar starts at the previous milestone's forecast end unless start_date is set; if the previous milestone has no forecast, at its target date; with neither (including the first planned milestone with no predecessor and no start_date), listed in order without a bar. An active milestone with no target date starts at start_date or activated_at and is open-ended. Overview shows the earliest active milestone by position; other active ones listed beneath.

## Agents
milestones.list / get / suggest / triage; decision linking via existing tasks.update decisions; milestones.link_decision (owner/admin; agent only with grant). `milestones:manage` grant: explicit opt-in by a current admin sponsor; every agent write rechecks the live admin sponsor, the explicit grant, tasks:write and the live all-boards grant. Limited to planned milestone definitions and their decision links; decision-link writes also need documentation access. Never approval or apply authority. Never auto-granted by migration (unlike boards:manage in 0026).
