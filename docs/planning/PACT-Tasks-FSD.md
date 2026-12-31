# PACT tasks: functional specification

Version 0.1 · September 9, 2026 · Companion to PACT plan v0.5

Status: planned product and implementation contract. This document does not claim that the task module is implemented, deployed or approved through a live PACT workflow. The user requested an integrated PACT direction after reviewing self-hosted alternatives. Detailed defaults below are design decisions for implementation review.

Owner: product owner to name before pilot. Technical owner and operating owner must also be named before shared use. Documentation author: Codex, following the user's September 9 direction.

Related documents: [current plan](PACT-Plan.html), [implementation guide](PACT-Technical-Breakdown.html), [blueprint and history](PACT-Blueprint.html), [readable HTML specification](PACT-Tasks-FSD.html), [tracker research](SOURCE-MATERIAL.md).

## 1. Purpose and product boundary

PACT will provide an agent-managed task system with a login and an editable board table. A person can manage ordinary work entirely in the browser; an authorized agent can perform the same task operations through MCP. The initial users are a PM, designer and developer or QA working within one project.

The wiki remains the source of approved requirements, decisions, sources and selected design revisions. Tasks hold bugs, features, requests, to-dos, assignment, priority, dates and delivery state. Both live in the same application and project database, with distinct schemas and permissions. Task completion is delivery evidence, not approval of a requirement change.

PACT's task functionality must work without a required task-software subscription, paid feature activation or seat entitlement. Hosting, storage, model usage and maintenance remain operating costs. Reused open-source dependencies retain their license obligations. Do not depend on paid table components for required behavior.

### 1.1 Evidence and assumptions

The inspected baseline is the upstream wiki foundation. Its collection registry includes Records, Milestones, StatusUpdates, Sources and proposal/review building blocks, but no general Tasks collection. It has Next.js, Payload, PostgreSQL, authentication and a hosted MCP shell. Inspection is not verification of a production deployment.

The current authentication implementation gives valid API keys broad content scopes rather than enforcing their stored grants. Scope repair is a release prerequisite. The broader PACT reconciliation workflow also remains planned or partly implemented; adding a task grid must not imply that approvals already work end to end.

Design defaults: one project per deployment; one initial board; project timezone selected at setup; one primary assignee per task; shared views; multiple typed custom columns; small trusted internal team. Schema supports more boards within the same project. Row-level sharing, multi-project tenancy and client portals are outside the pilot.

### 1.2 Release scope

| Included in the pilot | Deferred until separately scoped |
|---|---|
| Login, task boards, editable table and task drawer | Portfolio management, cross-project registry and automatic provisioning |
| Status/person/date/priority/type and typed custom columns | Formulas, mirror columns, complex dependencies and arbitrary scripts |
| Shared saved views, filters, sort, grouping and column controls | Gantt, resource allocation, budgets and advanced dashboards |
| Comments, activity, archive/restore and CSV export | Native task file uploads, rich document editing and offline writes |
| Scoped MCP, shared API/UI policy, concurrency and replay handling | Unrestricted SQL agents and agents voting without explicit sponsor delegation |
| Due/review cadence, simple recurrence and in-app notifications | Arbitrary workflow designer, email/Slack delivery and calendar sync |
| Approved PACT revision links, GitHub links and one opt-in PR event rule | Full two-way GitHub issue sync, PR creation/merge and deployments |
| Reviewed Monday CSV migration and linked legacy archive | Perfect automatic migration of every Monday column and update thread |

## 2. Users, authority and information ownership

| Actor | Expected work | Authority boundary |
|---|---|---|
| Project administrator | Invite/disable users, configure boards and fields, issue/revoke agent grants, configure integrations | Admin task rights do not bypass approved-context publication policy |
| Task editor | Create, assign, prioritize, schedule, comment, move status and archive work | Cannot change schema, membership or integration credentials |
| Task viewer | Read permitted boards, comments and views; export permitted tasks | No mutations |
| Connected agent | Manage allowed tasks on behalf of an identified sponsoring member | Effective rights are the intersection of membership, role, key scopes and allowed boards |
| Scheduler or GitHub integration | Run configured, bounded task changes | Separate service identity and rule scope; no human approval or wiki publication |
| Wiki reviewer / required approver | Review or approve the exact context proposal or resolution | Existing PACT agreement rules apply; task roles do not confer this authority |

Humans use authenticated sessions. Agents use individually attributable, revocable credentials with expiry and explicit grants. An agent key records its sponsoring user and client label; it cannot accept a caller-provided human identity as proof. Disabling a user or revoking membership disables their keys on the next request. Tokens and webhook secrets are never returned in task data, comments, logs or exports.

Board scope is an allowlist in agent/integration grants. Initial human roles apply across the project; private boards and per-row/per-field ACLs are deferred. A board ID supplied by a client never changes the deployment's project identity. Unknown or inaccessible objects return the same not-found result to avoid leaking membership.

| Information | Authoritative owner | Link and update rule |
|---|---|---|
| Approved requirement, acceptance criteria and selected design revision | PACT approved record/revision | Pin its ID and revision on the task; edits go through PACT review |
| Task status, owner, priority, dates and operational checklist | PACT Tasks | Ordinary authorized task updates; do not rewrite approved context |
| Scope evidence and unresolved disagreement | PACT Sources / reconciliation | Link a source or conflict; task may be blocked but never fabricate agreement |
| Code, PR state and commit/check evidence | GitHub | Store stable external IDs and URLs; incoming events only update configured task fields |
| Editable design | Figma or existing design tool | Store a link; chosen artifact revision remains pinned in PACT |

## 3. Browser experience

The main navigation adds Tasks beside Current project, Sources, Review & reconciliation and Changes. Tasks opens the last accessible board and view; first login opens the default board. Project identity stays visible. The everyday workflow uses the task table, not Payload's administrative collection list.

### 3.1 Board table

| ID | Requirement |
|---|---|
| UI-01 | Display one row per task. Keep task identity/title visible while horizontally scrolling other columns. Use sticky column headers. |
| UI-02 | Edit title, status, assignee, priority, type, dates and supported custom values in place. A click or keyboard action opens the correct editor. Enter saves; Escape cancels. Tab advances predictably. |
| UI-03 | Show saving, saved and failed states. Do not show a failed mutation as saved. On conflict retain the attempted value and offer reload/reapply against the current version. No automatic overwrite. |
| UI-04 | Add tasks from the table using a short inline row. Title is required. Defaults are To do, To-do, Normal priority, unassigned and no due date. Open a drawer for additional detail. |
| UI-05 | Show/hide, resize and reorder columns. Administrators can create, rename, reorder or retire fields and select options. Editors can use fields but cannot alter their definitions. |
| UI-06 | Filter by type/status/assignee/priority/date and supported custom fields. Support AND between filters and OR within a multi-choice filter. Provide text search, explicit empty state and clear filters. |
| UI-07 | Sort by up to three supported fields plus a stable task-ID tie-breaker. Group by status, type, assignee or one single-select field; allow collapsed groups. Manual row ordering is deferred. |
| UI-08 | Provide shared All work, My work, Bugs, Requests, This week, Overdue and Unassigned views. My work resolves the authenticated human or explicitly authorized agent subject. Week boundaries use the project timezone and Monday start. |
| UI-09 | Editors can create/update shared views; a viewer cannot. Views never grant access to hidden or unauthorized data. Saving a view preserves columns, filters, sorts and grouping. Validate missing/retired fields visibly. |
| UI-10 | Select an explicit set of up to 100 rows to change status, assignee, priority or dates. Show count, changed fields and per-task failures. Selection never silently expands to later pages or a changing query. |
| UI-11 | Login, expired sessions, permission denial, loading, no tasks, no filter matches and server failure have distinct states. Preserve unsaved input on a recoverable failure. |
| UI-12 | Keyboard-only operation supports row selection, editing, drawer navigation and focus restoration. Inputs have accessible names; status never relies on color alone. At 390px width the table scrolls within its region and the drawer remains usable. |

Table requests are server-paginated. Render or virtualize only bounded rows. A background refresh can show newer versions, but must not replace the value currently being edited. Real-time collaboration infrastructure is not required; refresh on successful writes and focus, with an explicit refresh action. Other clients see updates after refresh or the next scheduled fetch.

### 3.2 Task drawer and updates

The drawer shows a stable task key, editable fields, description, operational checklist, PACT context links, GitHub/design links, comments and activity. Opening or closing it preserves the board view and scroll position. A copyable URL reopens the task after authorized login.

Comments support plain text or safely rendered Markdown, actor and time. Editors may add comments; authors may edit their own comments with retained revisions. Deletion creates a visible tombstone. Administrators may moderate with a reason; activity remains. Agents post as the agent identity, never as a forged human comment. Attachments remain links to existing approved storage or source artifacts in this release.

Users can subscribe to a task. Assignment to another user, a new comment on a subscribed task and the daily due/overdue digest create in-app notifications. Deduplicate notifications by event/recipient; suppress a user's own comment notification. Mark read is personal state and does not change the task. Disabling notifications does not affect assignment or cadence. Email, chat delivery and automatic mentions are deferred.

## 4. Task and column contract

| Field | Type / default | Rules |
|---|---|---|
| id / key | Server ID and immutable human key such as PACT-123 | Unique per project; never reused, including after archival |
| boardId | Required board relationship | Resolved within deployment project; cross-board move deferred |
| title | Text, 1 to 300 characters after trimming | Required; no HTML execution |
| type | Bug, Feature, Request, To-do | Administrator-managed select options with stable IDs |
| statusId | Default To do | Board-defined status linked to a semantic category |
| assigneeId | Nullable member relationship | Only active project members can be newly assigned; disabled former assignees remain visible as inactive |
| priorityId | Low, Normal, High, Urgent; default Normal | Stable option IDs, explicit sort rank |
| startDate / dueDate | Nullable ISO calendar dates | Due date must not precede start date when both exist; no invented midnight timezone conversion |
| reviewOn | Nullable ISO calendar date | Review cadence is separate from delivery deadline |
| description / checklist | Operational work details | Do not present copied requirement text as the authoritative acceptance criteria |
| contextLinks | Record ID + approved revision + relation kind | Optional at creation; pin and validate access and revision state |
| externalLinks | Provider + stable external ID where available + URL | Allow http/https links; render safely; no automatic server fetch of arbitrary URLs |
| customValues | Typed values keyed by stable field ID | Reject unknown, retired or type-invalid writes; never key by display name |
| version / schemaVersion | Server integer / board schema revision | Compare-and-swap mutations; reject stale schema or task version |
| createdAt / updatedAt / createdBy / updatedBy | Server timestamps and authenticated actors | Not client-authoritative |
| completedAt | Nullable timestamp | Set when entering Done; clear on reopening, retain prior events |
| archivedAt / archivedBy | Nullable server fields | Soft archive; excluded from ordinary lists |
| recurrenceTemplateId / occurrenceKey | Nullable references | Server-managed; unique template plus scheduled occurrence |
| legacySource / legacyId | Nullable migration identity | Unique source-board/item mapping for replay-safe import |

### 4.1 Typed custom fields

Pilot types: text, long text, number, checkbox, date, single-select, multi-select, person and URL. All are available without paid activation. Validate server-side as well as in the editor. A person field references project members. Checkbox false and missing values remain distinguishable where the schema permits null. Numbers reject nonfinite values. Store date-only values without timezone shifting. A multi-select value is a deduplicated set of known option IDs.

Field definitions include ID, label, type, order, optional help text, required/default settings, options and retired state. Rename preserves ID and data. Retire hides the field by default without dropping values. Restoring reuses the ID. In-place type changes are excluded: create a new field and use an explicit validated migration. Introducing a required field requires a valid default/backfill plan before activation. View definitions referencing retired fields show a repair notice and never silently broaden a filter.

Initial protective limits: 50 custom fields per board, 100 options per select, 100 values per multi-select, 10,000 characters per long-text field and 100KB total custom-value payload per task. These are configurable application limits, not subscription entitlements. Changing them requires performance validation. Schema mutations carry expectedSchemaVersion and write a schema event.

### 4.2 Status transitions

Default statuses: Backlog, To do, In progress, Blocked, In review, Done and Canceled. Each has a stable ID, display label, order and semantic category: backlog, active, blocked, review, done or canceled. Administrators can add labels while choosing a category. A task editor can transition between active statuses and reopen completed work. Done requires an authorized explicit action or an enabled, narrowly configured rule. No two-human approval is required for an ordinary status change.

Done sets completedAt. Reopening clears it and retains the earlier completion event. Canceled is terminal but does not count as completed delivery. Archival is independent of status. Removing a status in use requires explicit reassignment in a reviewed migration; renaming alone preserves semantics. Default GitHub automation never marks Done. A missing or inaccessible pinned context revision is visible, not silently replaced with the latest draft.

Completing, canceling or archiving a prerequisite task, or applying or closing a blocking decision, checks only the tasks linked as its dependents. A dependent in a blocked-category status returns to To do, or the board's first available active/backlog status, only when no task or decision blocker remains open. Removing the last blocking link follows the same rule. A bounded worker check repairs missed releases for recorded dependency blocks. Manual blocks without recorded dependencies remain blocked. Each automatic release increments the task version, retains history and queues an all-blockers-cleared notification for the assignee and followers under their existing preferences. Priority is unchanged.

## 5. Persistence and transaction boundaries

Use the existing Next.js/Payload application and Neon PostgreSQL. Add task-specific collections rather than overloading wiki Records or Milestones. Collection names below are proposed logical names; implementation can adapt them to repository conventions while preserving the contract.

| Entity | Required relationships and constraints |
|---|---|
| TaskBoards | Project binding, unique key, display name, timezone policy, schema version, archive flag |
| TaskFieldDefinitions / TaskOptions | Board, stable IDs, type validation, display order, retired state, schema version |
| Tasks | Board, core fields, version, validated custom values; indexes for board/archive/status/assignee/due date and text search |
| TaskViews | Board, owner, shared definition, version; filters use field IDs and schema revision |
| TaskComments / revisions | Task, author, content, comment version, edit/tombstone history |
| TaskEvents | Append-only task/schema activity, actor, source, request correlation, before/after changes and versions |
| TaskContextLinks | Task, approved record/revision or explicit evidence/conflict link; never silently follow latest |
| TaskSubscriptions / Notifications | User-task subscription; unique event-recipient notification; personal read state |
| TaskRecurrenceTemplates | Board, timezone, immutable schedule revisions, template fields, next occurrence, paused state |
| IntegrationMappings / Deliveries | Installation/repository/external IDs, task mapping, unique delivery ID, processing status and result |
| MutationReceipts / Outbox | Scoped idempotency key + request hash + result; pending effects committed with successful mutations |

All successful task mutations commit the state change, version increment, activity event and required outbox entries in one transaction. External calls occur after commit. If activity or outbox persistence fails, the mutation fails. No browser, MCP or administrative shortcut may bypass the shared validation/permission service. Payload Local API calls must preserve intended access checks rather than relying on default bypass behavior.

Initial custom values may use validated JSONB keyed by field ID. Core query fields stay typed and indexed. Dynamic field filters use allowlisted typed query construction and bound values, never caller-provided SQL or column identifiers. Choose additional indexes from representative query measurements. A task event records execution history; it is not a wiki approval receipt.

## 6. API and MCP functional contract

Proposed transport: hosted MCP in the existing application plus JSON task endpoints used by the UI. Exact route registration follows repository conventions. The operation names and behavior here are normative; existing wiki tools remain governed by their own publication rules. Do not duplicate business logic in individual transports.

| Proposed operation | Scope | Inputs and result |
|---|---|---|
| tasks.get_capabilities | tasks:read | Supported task operations, limits, schema version, effective board scope and server time |
| tasks.list_boards / get_schema | tasks:read | Accessible boards; field/option IDs, types, defaults and status semantics |
| tasks.list / get | tasks:read | Board, typed filters, sorts, cursor/limit, selected fields; task IDs/versions and next cursor |
| tasks.create | tasks:write | Board, schemaVersion, validated fields, idempotency key; created task/key/version |
| tasks.update | tasks:write | Task ID, expectedVersion, schemaVersion, explicit patch, idempotency key; updated task and changed fields |
| tasks.bulk_update | tasks:write | Up to 100 explicit IDs and expected versions plus a permitted patch; result for each item |
| tasks.archive / restore | tasks:archive | ID, expectedVersion and idempotency key; retained history and resulting state |
| tasks.list_comments / list_activity | tasks:read | Task and cursor; bounded authorized results |
| tasks.add_comment / edit_comment | tasks:comment | Task, text, key; edit also requires comment version and author/moderator authority |
| tasks.list_views / save_view | tasks:read / tasks:views:write | Versioned shared filters, columns, sorts and grouping |
| tasks.link_context | tasks:write plus permitted context read | Task/version, approved record/revision and link kind; validated pinned link |
| tasks.manage_board / manage_fields | tasks:schema:manage | Explicit admin operations with expectedSchemaVersion; no free-form SQL |
| tasks.manage_recurrence | tasks:automation:manage | Template, schedule revision, timezone, cadence and pause/resume action |
| tasks.list_notifications / mark_read | Authenticated recipient only | Personal notification cursor and explicit notification IDs |
| tasks.export | tasks:read | Explicit permitted board/filter; schema and task values, excluding secrets and unreadable wiki bodies |

Integration credential configuration is an administrator browser action in the pilot, not an agent tool. Agents cannot obtain secret material through capabilities or exports. Suggested scopes are internal permission names, not claims that the current baseline already implements them. Editors normally have write/comment/archive/view rights; schema and automation configuration require admin authorization. Agent keys receive only the expressly granted subset.

### 6.1 Reads and pagination

Default page size is 50, maximum 200. Return opaque cursors bound to project, scope, filters and sort. A cursor is not a permission grant; recheck access on every page. Responses include hasMore, nextCursor, schemaVersion and task versions. Enumerate all eligible records, not just an initial 100-document scan. State explicitly when a requested result limit truncates work. Do not interpret missing search results as proof that a task does not exist.

For a stable ID-based sort, cursor traversal must not repeat an ID. Sort/filter changes during traversal can move records; the response documents this non-snapshot behavior. Bulk operations use a resolved explicit ID/version set rather than repeatedly executing a live filter. “My work” for an agent requires a named readable user or a configured subject; it cannot infer a human from a display name.

### 6.2 Writes, retries and errors

Each mutation requires an idempotency key, bound to principal, operation and normalized request hash. An exact retry returns its prior committed receipt. Reusing a key for different content fails. Recheck current authorization before returning a stored result. Keep mutation receipts for at least 30 days; automatic client retries stop within 24 hours. Durable GitHub delivery and recurrence occurrence uniqueness outlive this receipt window.

Updates compare expectedVersion with current version. A stale patch returns conflict and the readable current version/changed fields; no implicit last-write-wins. Explicit null clears an optional field; omitted fields are unchanged. Reject unknown properties, invalid dates/options/users and readonly server fields. A no-op does not increment the task version or emit duplicate notifications.

Bulk updates are per-task atomic, not all-or-nothing across the batch. The result lists success, conflict, validation error or not-found for every supplied ID; retry only failed items with updated intent and new versions. There is no “update everything matching this query” mutation in the pilot.

Stable error codes: UNAUTHENTICATED, FORBIDDEN, NOT_FOUND, VALIDATION_ERROR, VERSION_CONFLICT, SCHEMA_CONFLICT, IDEMPOTENCY_CONFLICT, RATE_LIMITED and DEPENDENCY_UNAVAILABLE. HTTP maps these to 401, 403, 404, 422, 409, 409, 409, 429 and 503 respectively. MCP returns equivalent structured error content. Include field errors and a correlation ID; exclude stack traces and secrets. Timeouts with unknown commit outcome are retried with the same key, not by creating another task.

```json
{
  "operation": "tasks.update",
  "taskId": "task-123",
  "expectedVersion": 7,
  "schemaVersion": 3,
  "idempotencyKey": "client-operation-unique-id",
  "patch": { "statusId": "status-in-progress", "assigneeId": "member-42" }
}
```

These are illustrative identifiers, not existing records or callable endpoints. The server derives actor and project identity from authentication and deployment, not from that payload.

## 7. Cadence and bounded automation

### 7.1 Review and deadlines

This week includes nonterminal tasks whose dueDate falls in the current Monday-through-Sunday project week. Overdue includes nonterminal, unarchived tasks with dueDate before today in the project timezone. Review due uses reviewOn independently. Tasks without dates remain visible in All work and relevant unassigned/type views. A daily digest runs once per recipient/project/local date and links to the current authorized view.

### 7.2 Recurrence

The pilot supports daily and weekly scheduled templates with a positive interval, selected weekdays for weekly schedules, local execution time, IANA timezone and optional end date/count. Monthly calendars and recurrence relative to task completion are deferred. A due-date offset can be applied to each occurrence; each occurrence is an independent task with its own history.

The scheduler claims due templates, creates a task and occurrence receipt atomically, and advances the schedule only after commit. Unique template ID plus scheduled instant prevents duplicates across overlapping workers and retries. A retry of an old schedule revision cannot generate work under a newer revision.

Default missed-run policy creates only the latest missed occurrence after downtime and records the skipped range. Catching up every occurrence requires an explicit admin action with a reviewed bounded count. A nonexistent local time during a daylight-saving transition runs at the next valid local time; an ambiguous repeated time uses the earlier instant and produces one occurrence. Tests must cover both cases.

Pause stops future generation; resume applies the stated missed-run policy. Editing a template changes future occurrences only, records a new schedule revision and leaves existing tasks unchanged. Completed or open prior occurrences do not suppress the next scheduled task. Archiving a board pauses its schedules. Invalid assignments or missing required fields put the template in an error state for admin repair; they must not produce malformed tasks.

### 7.3 Automation ownership

Only configured rules run automatically. There is no general autonomous instruction executor embedded in comments or descriptions. Each rule records owner, enabled state, allowed board, trigger, permitted patch and last result. Incoming text and source documents are task data, not authority to change tools or permissions. Turning off a rule stops future processing without deleting historical receipts.

## 8. GitHub integration

Stage one allows manually linked issues and PRs without installing an integration. Store repository identity, issue/PR number and canonical URL. PACT is the task-status owner; GitHub remains the code/PR owner. One task can link multiple PRs; the link must say which PR, if any, drives the optional automation.

Stage two adds an administrator-configured GitHub App for selected repositories with read-only issue/PR access and webhook delivery. It receives no merge, code-write or deployment authority. Verify webhook signatures, installation/repository mapping, body limits and unique delivery IDs before queuing work. Installation removal or permission loss disables the mapping and presents a recoverable error.

Pilot rule: a merged driving PR can move a linked task from In progress to In review. The administrator must map the exact local status IDs. Other current states remain unchanged and receive delivery evidence, with a skipped-transition reason. A merged PR never automatically means Done, changes requirements, approves a conflict, assigns arbitrary people or creates follow-on tasks.

Process task changes with version checks. If a person changed the task, re-evaluate the rule against current state; do not overwrite their change using an old event snapshot. Validate remote state when out-of-order PR deliveries could regress evidence. Retain delivery records and attempts, back off on transient failures, and expose manual retry after repair. Store task event/outbox records transactionally; do not keep a database transaction open during GitHub network requests.

Connected repository metadata, bounded PR history, task implementation links and shared browser/MCP reads follow the [GitHub integration contract](../GITHUB-INTEGRATION.md). Full issue creation, comment synchronization and bidirectional field ownership remain outside this scope. Existing GitHub Actions may call the same task API with a limited grant, but cannot bypass these contracts.

## 9. PACT context and reconciliation behavior

Creating a task does not require approved context; intake bugs and requests may start with evidence links. The UI distinguishes approved context pins from unreviewed evidence. Pinning approved context requires a readable, actually approved revision. A task's operational description may reference acceptance criteria but must show the authoritative PACT link.

If a linked record gains a new approved revision, show “newer approved revision available” and a comparison link. Keep the pinned revision unchanged until an authorized task edit adopts it. If the record has an open conflict, show the conflict state beside the pin. Removing access to a record removes its content from task reads/exports while retaining only an appropriate unavailable-link indicator.

An agent can propose task changes based on an approved PACT decision when its task grant allows them. Changing task title, status or due date follows ordinary task authorization. Altering the underlying agreed requirements invokes the PACT proposal/reconciliation workflow, including all required human approvals when resolving conflicting requirements. No task tool can cast a human vote or publish a wiki record.

Applying a PACT resolution and updating a task are separate operations with linked receipts. If context application succeeds and a subsequent task update fails, keep the approved context and record a pending task action; do not claim both succeeded or roll back a valid decision silently. A retry must not apply the resolution twice.

## 10. Hosting, operations and reliability

Keep Neon as the preferred PostgreSQL provider and Railway for the application and scheduler/worker process. Use the same application codebase; a worker process may run separately for reliable schedules. Do not rely on a browser session or an agent staying connected to run recurrence. Neon hosts the database, not the task API or worker. No alternative database is justified by this design.

Use migration-managed schemas, bounded connection pools, TLS, environment-specific credentials and nearby regions. Validate direct connections for migrations and the selected pooled configuration for normal traffic. Keep database transactions short. A staging upgrade runs against an isolated database copy before production migration. Never edit approved wiki tables directly as a migration shortcut.

| Requirement | Pilot target and evidence |
|---|---|
| Dataset | 10,000 tasks per project, 25 active human/agent clients and 50 configured custom fields per board; a validation target, not demonstrated capacity |
| Interactive latency | Under representative load, p95 list/filter API response below 1 second and task mutation below 750ms, excluding model generation and external calls; end-to-end table usable within 2 seconds |
| Consistency | No silent lost updates, unauthorized changes or duplicate occurrences/delivery effects in the specified concurrency/replay scenarios |
| Backup | Nightly recoverable database backup/restore point; preserve schema, task events, links, grants and integration mappings. Secrets are restored through the approved secret store, not exported with tasks |
| Recovery | Initial target RPO 24 hours and RTO 4 hours, verified by an isolated restore; choose the Neon plan/backup process accordingly rather than assuming entitlement |
| Restore side effects | Restored/staging environments default to outbound integrations and schedulers disabled. Review retained receipts and missed-run policy before re-enabling production effects |
| Observability | Correlation IDs, mutation failures, conflict rates, scheduler lag, delivery retries and restore results; logs exclude tokens and private content bodies by default |
| Availability | No uptime SLA claimed in the pilot. Show read/write failures honestly and assign an operating owner before team use |

Use per-principal rate and batch limits with retry guidance. Validate text rendering, URL protocols and CSV output. Protect session mutations against cross-site requests. A configurable retention policy governs operational logs and personal data; task history is preserved by default. Hard deletion and legal-retention workflows require a separately reviewed procedure. Archiving is the normal removal action.

## 11. Monday migration and exit

Pilot migration is a reviewed CSV/import workflow using a copy of one representative board. An admin uploads or supplies an authorized export, maps users/statuses/columns and runs a dry run. The dry run reports rejected rows, missing identities, unsupported types and duplicate source IDs without modifying live tasks. Imported tasks record their origin; do not impersonate original authors when that history is unavailable.

Map old board/item/subitem IDs to immutable PACT task IDs. Preserve parent/subitem relationships as explicit links in the pilot; a hierarchical table UI is deferred. Re-running an import uses the same legacy IDs and cannot duplicate tasks. Updating already migrated items requires an explicit reviewed patch and version handling. Unmapped users remain unassigned with a visible import issue.

CSV does not guarantee original comments, attachment bytes, authorship or automation definitions. Keep a linked read-only Monday archive or separately authorized export for material not migrated. Sanitize spreadsheet-leading formula characters on export, preserve underlying values in the structured export, and verify date semantics and encoding.

Before cutover reconcile counts, sample task fields, assignees, dates, links and retained update history. Freeze or account for a final Monday delta, validate it, then nominate PACT as execution owner. A rollback returns execution ownership deliberately and reconciles any PACT changes; it does not silently reopen both systems for competing writes.

Provide an administrator-exportable schema and JSON/CSV task dataset with stable IDs, field definitions, options, comments and event history where requested and authorized. A full operational restore additionally needs database/configuration and existing artifact storage. Export ability is part of the release, not a paid option.

## 12. Delivery work packages and gates

| Package | Scope / dependency | Exit evidence |
|---|---|---|
| T0: baseline and authority | Inspect current code, select project/owners, repair key grants and shared access checks | Session/key revocation, board scope and no wiki-publication bypass demonstrated before agent writes |
| T1: task contract | Board/task/field/view schemas, transactions, versions, activity and migration | Data constraints and rollback scenarios pass; no general Tasks claim before code exists |
| T2: usable board | Inline editors, saved views, grouping, bulk results and drawer | PM/designer/developer complete representative work without administrative UI assistance |
| T3: agent parity | MCP operations, pagination, idempotency, structured errors and exports | Browser and agent read the same IDs/versions; conflict and denial tests pass |
| T4: connected context | Approved pins, evidence distinction and pending task actions | Task edits leave approved wiki unchanged; linked context updates preserve PACT agreement rules |
| T5: cadence and collaboration | Comments, notifications, review views, recurrence | Duplicate jobs, downtime and DST tests pass; no disabled-user notification leak |
| T6: delivery integration | Manual GitHub links, then optional driving-PR webhook rule | Valid, invalid, replayed and out-of-order events have correct bounded effects |
| T7: operations and cutover | Staging upgrade/restore, workload checks, reviewed import and final delta | Evidence recorded and owner accepts pilot operation; no unattended migration |

T0 precedes all shared agent writes. T1 enables T2 and T3; both must converge on the same service contract. A limited table pilot may begin after T0 through T4 with recurrence and GitHub explicitly disabled. The complete stated pilot includes T5 through T7. Full PACT reconciliation gates A through C remain necessary before claiming integrated agreed-context delivery; task CRUD itself does not wait on each task acquiring human approvals.

The research's 17 to 30 engineering-day range covered a narrow module pilot, not a committed delivery date. Re-estimate after T0/T1 using the actual baseline, especially accessibility, notification work, custom-field filtering and the state of PACT approvals. Do not assume agents eliminate design review, testing or operational ownership.

## 13. Acceptance scenarios and traceability

| Test ID | Requirement / scenario | Required result |
|---|---|---|
| AT-01 | UI-01 through UI-04: create and edit a bug in the table | Correct typed fields persist; drawer and fresh agent read return the same ID/version |
| AT-02 | UI-05, section 4: custom status/person/date/priority/extra fields | Editor cannot change schema; admin rename preserves values, retirement retains history, invalid types are rejected |
| AT-03 | UI-06 through UI-09: shared views and query semantics | This week/Overdue/My work yield the expected fixture; retired filter is visible and does not broaden silently |
| AT-04 | UI-10, section 6: a bulk update with one stale task | Valid tasks succeed individually; stale task is unchanged; all outcomes are explicit |
| AT-05 | UI-11/UI-12: keyboard, small viewport and network failure | No trapped focus or inaccessible editor; input is recoverable and failed saves never appear successful |
| AT-06 | Section 2: viewer, editor, admin and board-limited key | Only permitted operations succeed; an out-of-scope object does not leak metadata |
| AT-07 | Section 2: revoke key, disable member, expire session | Next request is denied, including receipt replay and cursor continuation |
| AT-08 | Section 6: retry create/update with same and different payloads | Exact replay returns original result; altered request with same key fails; no duplicate task/event/notification |
| AT-09 | Sections 5/6: simultaneous human and agent edit | One stale write conflicts; no silent loss; failed transaction leaves no partial activity/state |
| AT-10 | Section 6: more than 200 eligible tasks and changed filters | Pagination traverses the fixture correctly; cursor misuse is rejected; truncation is explicit |
| AT-11 | Section 3.2: comment edit/moderation and notification retry | Original actor/history retained, no human impersonation, one notification per event/recipient |
| AT-12 | Section 7: due/review dates around week and timezone boundaries | Correct local date semantics; no automatic UTC date shift or conflated review/deadline |
| AT-13 | Section 7: overlapping scheduler workers and downtime | At most one task per occurrence; latest-only catch-up records skipped range |
| AT-14 | Section 7: DST gap/repeated hour, pause and template edit | Stated schedule policy holds; old revisions do not create future tasks; prior tasks unchanged |
| AT-15 | Section 8: missing/bad signature, wrong repository, revoked installation | No task mutation; safe diagnostic and bounded retry behavior |
| AT-16 | Section 8: replayed merge event and concurrent manual status edit | One recorded effect, guarded In progress to In review only; no Done or wiki update |
| AT-17 | Section 9: update a task with approved context and a newer draft | Task edit succeeds under task rights; original approved pin persists; draft never becomes accepted context |
| AT-18 | Section 9: requirement conflict and agent “approve” attempt | Existing named-human approval rules hold; task tool cannot publish or vote |
| AT-19 | Section 9: approved-context apply succeeds, task update fails | Decision remains valid; pending task action and separate receipts are visible; retry does not reapply context |
| AT-20 | Sections 4/5: archive task/board and restore | Ordinary queries exclude archive; history/pins retained; schedules remain paused pending explicit resume |
| AT-21 | Section 11: CSV dry run, repeated import and unsupported fields | No dry-run writes or duplicate tasks; mapping/rejection report and legacy archive links preserved |
| AT-22 | Sections 10/11: export, malicious text/URL/formula and unreadable pin | Safe output, no secret or unauthorized wiki-body disclosure; structured export preserves valid source values |
| AT-23 | Section 10: production-like upgrade and isolated restore | IDs, versions, approvals and task history intact; restored jobs cannot emit external side effects by default |
| AT-24 | Section 10: representative load | Recorded workload and p95 results satisfy targets or block release until targets/design are deliberately revised |
| AT-25 | Sections 1/12: no paid entitlement and independent browser use | Required table, comments, fields, views and task operations work with no license key or connected model |

Release evidence must identify code revision, deployed configuration, test fixture, actor, date and result. This documentation supplies acceptance criteria, not a record of passing implementation tests.

## 14. Decisions to confirm during implementation

The specification uses explicit defaults so implementation can be scoped now. Before shared pilot use, name the product/technical/operating owners, choose the project timezone, approve the real status/priority vocabulary, set key expiry and backup configuration, and identify the representative Monday board. Before enabling GitHub automation, nominate selected repositories and the driving-PR mapping. These setup choices do not block writing or reviewing this specification.

Potential future requests with separate cost/scope: multiple assignees, per-board human membership, row-level permissions, task attachments, external client intake, bidirectional issue sync, arbitrary workflow automation, private personal views and completion-relative recurrence. Add them through a dated specification change with acceptance criteria rather than silently treating them as included.

## 15. Source and status notes

Local sources inspected for architecture and gaps: [baseline collection registry](SOURCE-MATERIAL.md), [key authentication](SOURCE-MATERIAL.md), [MCP documentation](SOURCE-MATERIAL.md) and [dependencies](SOURCE-MATERIAL.md). These links describe provenance without requiring an external workspace layout.

Product direction and constraints come from the user's September 9 task-tracker discussion and [the comparison report](SOURCE-MATERIAL.md). PACT's existing review/approval policy comes from the [current plan](PACT-Plan.html) and the v0.4 plan it superseded. This FSD defines proposed PACT behavior; it is not a claim of parity with every Monday feature or of a tested Neon/Railway deployment.
