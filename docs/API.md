# Browser API and MCP

The browser sends `POST /api/pact` with the PACT session cookie, JSON content type and the configured same-origin header. MCP uses Streamable HTTP at `/mcp` and an explicitly scoped bearer key. Both dispatch through [operations.ts](../src/modules/operations.ts) to the same services. MCP tool arguments wrap the operation input in `{ "input": { ... } }`.

```json
{
  "operation": "tasks.update",
  "input": {
    "boardId": "<board UUID from boards.list>",
    "taskId": "<task UUID from tasks.list>",
    "schemaVersion": 1,
    "expectedVersion": 3,
    "idempotencyKey": "<new random operation UUID>",
    "patch": { "statusId": "in-progress" }
  }
}
```

Placeholder IDs above are not issued task IDs. Read the actual board schema before writing. Dates are calendar `YYYY-MM-DD` values in the board timezone, not UTC timestamps. Omitted patch values are unchanged; `null` clears optional fields. Core option and custom-field IDs are stable across label renames. Arrays in a patch replace the corresponding array. The server rejects unknown fields and invalid, retired or inaccessible references.

Reuse the same idempotency key and exact input after a timeout or network error. A new intended operation requires a new key. Reusing a key with different content conflicts. Version/schema conflicts require rereading the affected object and reviewing the change; do not automatically overwrite it. Task edits never change approved context.

## Operations

POC metadata operations are `pocs.list`, `pocs.create`, `pocs.update` (title and description, with `expectedMetadataVersion`), `pocs.get`, and `pocs.checkout`. They require explicit `pocs:read`/`pocs:write` grants and board access for keys. Complete archives transfer over authenticated HTTP, not MCP. See [POC workflow](POC-WORKFLOW.md) for upload/download contracts, limits and the local helper. No per-file mutation tool exists.

| Operation | Input and behavior |
|---|---|
| `boards.list` | `{}`; boards the caller reaches, configuration, schema versions and each board's `guide` (the working rules its administrators wrote; empty when none) with `guide_updated_at` |
| `boards.create` | Admin session, or an administrator-sponsored key with `boards:manage`: key, name, timezone, optional taskPrefix, idempotencyKey. The creating key reaches the new board |
| `boards.configure` | Admin session, or an administrator-sponsored key with `boards:manage` that reaches the board: boardId, expectedSchemaVersion, name, guide (up to 20,000 characters; empty clears it), definition, taskPrefix, timezone and/or archived, idempotencyKey. A save that changes only the guide keeps `schema_version`. definition replaces the whole set of fields, statuses, types and priorities; array order is display order. Fields, options, statuses, types and priorities retire (`retired: true`) instead of disappearing, and each of statuses, types and priorities keeps one active option. A task created without naming them starts with `todo`, `to-do` and `normal` while they are active, otherwise with the first active status of an active then backlog category and the first active type and priority |
| `tasks.list` | boardId, optional query; returns data, total, nextCursor. Each task carries `decisions`, the decisions it waits on; filter the field `decisions` with `in` (keys) or `empty`. Completing or closing a prerequisite checks only its dependent tasks. All task and decision blockers must clear before a dependency-blocked task returns to the board's ready status. Removing the last blocker has the same effect; manual blocks without dependencies are preserved. Each task also carries `blockedBy` `[{id,key,open}]` and `blocking` `{open,highestPriorityId}`, counting blocked tasks that are not done, canceled or archived (zero when the task itself is closed or archived); filter `blockedBy` with `in` (task keys or IDs) or `empty` (no open blocker), filter `blocks` with `empty` (`value: false` for tasks that block open work), and sort by `blocks` or `blocksPriority` |
| `tasks.get` | boardId, taskId; task, comments, activity and readable pin status; `blockedBy` (tasks it waits on) and `blocks` (tasks waiting on it), each `[{id,key,title,statusId,priorityId,closed,archived,open}]` |
| `teams.list` | Optional includeArchived. Readers can list teams and members. |
| `teams.save` | Administrator session or administrator-sponsored tasks:write key. Send handle, name, members, idempotencyKey and optional description or archived. Include teamId and expectedVersion on edits. |
| `tasks.take` | boardId, taskId (ID or key), idempotencyKey. Takes an open offer atomically with board write access. |
| `tasks.release` | boardId, taskId, expectedVersion, idempotencyKey. Give open work back to a live pool. |
| `tasks.create` | boardId, schemaVersion, patch with title, optional decisions [{decision:"DECI-7",blocking}], optional blockedBy (up to 50 task keys or IDs on the same board), optional notDuplicate (task key or ID to reason, up to 1,000 characters each), idempotencyKey. A title sharing 60% or more of its words with an open task's title (not done, canceled or archived; the new subtask's parent is skipped) is refused with `POSSIBLE_DUPLICATE` and `details.matches` until notDuplicate gives a reason for every match; the reasons are kept in the create event. Overlapping title and description wording only warns: the result carries `similar`, up to five tasks. Email intake and schedules are not checked |
| `tasks.update` | Adding offer recipients or sending a nonempty offer across a review boundary clears the holder unless assigneeId is explicit. Removing recipients alone keeps the holder. boardId, taskId, schemaVersion, expectedVersion, patch, optional decisions and blockedBy (each replaces the whole set; `[]` clears it) and archived, idempotencyKey. blockedBy refuses self links, other boards, archived blockers and cycles; priority is never changed from it |
| `tasks.bulk` | items: up to 100 complete update inputs; explicit success/error per item |
| `tasks.approve` | boardId, taskId, expectedVersion, optional note and inPlaceOfReviewer, idempotencyKey. Only while the status is in the board's `review` category; moves the task to the first active `done` status. See [deciding a review](AGENT-COLLABORATION.md#deciding-a-review) |
| `tasks.request_changes` | boardId, taskId, expectedVersion, required reason (posted as a comment), optional assigneeId and inPlaceOfReviewer, idempotencyKey. Moves the task to the first active `active` status and returns it to its last assignee from before the review; refused with `details.needs: "assigneeId"` when history names nobody who can take it |
| `tasks.comment` | boardId, taskId, body, idempotencyKey; edits add commentId and expectedVersion; moderation requires reason. `@handle` mentions resolve to members, agents and teams. Team mentions notify current members once without subscribing them; response adds `unresolvedMentions` |
| `tasks.subscribe` | boardId, taskId, subscribed; human session or key with an agent identity |
| `tasks.events` | boardId, after (cursor, default 0), optional taskId, operations, actors, agentsOnly, limit ≤ 200; commit-ordered feed with data, hasMore, cursor; `latest: true` returns the newest events first for dashboards and must not be used for cursor catch-up |
| `tasks.export` | boardId, format `json` or `csv`, optional query/history; paginates all matching tasks. Filter `key` with `in` (up to 200 keys or IDs) or `updatedAt` with `after` to export history for a bounded set |
| `views.list` / `views.save` | Read shared views or save boardId, name, definition `{query, columns}`, idempotencyKey; `query` is the `tasks.list` query and `columns` is `[{id,width,hidden}]` or `[]` for the board default; updates require viewId and expectedVersion |
| `members.list` | Human members with id, email, handle, displayName, avatar (small data URL) and disabled; people set their own name and picture from the account menu |
| `agents.list` / `agents.save` | List agent identities (optional includeDisabled); human admin creates or updates handle, name, sponsorUserId, description, webhookUrl, disabled with expectedVersion and idempotencyKey |
| `notifications.list` | Own notification history for a human session or agent identity; optional unreadOnly, limit up to 200, readIds to acknowledge. Retains the array response. Agent reads and acknowledgements check current board grants. Task entries carry the task; decision entries carry decisionKey and proposalId and no task |
| `agents.send` | Agent key with messaging on (see [agent messages](AGENT-COLLABORATION.md#agent-messages)): `to` (agent handles, or `"updates"`), `body` (up to 4,000 characters), optional `about {kind,id}` naming a task, decision, milestone, POC or document, optional `replyTo`, `idempotencyKey`. Refused unless the sender and every recipient can read `about`. Returns `messageId`, `seq`, `expiresAt`; a replay returns the same IDs without the text |
| `agents.inbox` | Agent key with messaging on: optional `unreadOnly` (default true), `after`, `waitSeconds` (0-45), `limit`. Messages to the caller and visible `updates` posts, oldest first, rechecked against the key on every read, with `cursor`, `hasMore` and the caller's unread task `notifications` |
| `agents.inbox_ack` | Agent key with messaging on: `messageIds` (1-100). Acknowledges messages `agents.inbox` handed to this key that it can still see; returns `acknowledged` and `skipped` |
| `agents.messaging_settings` / `agents.configure_messaging` / `agents.key_messaging` / `agents.messages_audit` | Signed-in person only. Read and change whether your own agent uses messages (`enabled`) and what it may send and accept (`expectedVersion`), turn messaging off (sponsor or administrator) or back on (sponsor only) for a key, and read agent messages for audit |
| `notifications.feed` | Optional filter inbox/unread/archived/history, category assigned/offered/mentioned/comments/updates/decisions/digest/releases/intake, cursor and limit up to 100. Returns data, nextCursor, unread and preferences. Inbox/unread exclude muted categories and archived entries; history retains both. Entries include category, archived_at, readable actorName when available, and bounded comment previews |
| `notifications.update` | Own personal state only: action read/unread/archive/restore with ids, 1-100 UUIDs; or read-all without ids for the complete active inbox at the time of the update, regardless of page or category filter. Archive preserves history and read state; restore preserves read state. Returns updated. Uses the same live recipient and board checks as reads |
| `notifications.totals` | Complete active, unmuted unread count, excluding archived entries; independent of display page size |
| `notifications.in_app_settings` | Own browser session only; enabled, popups, assigned, offered, mentioned, comments, updates, decisions, digest, releases, intake and version. All choices start on. History and email remain independent |
| `notifications.configure_in_app` | Own browser session only; required expectedVersion and at least one boolean choice from in_app_settings. Stale versions return VERSION_CONFLICT. Muting categories or pausing alerts preserves all history; keys cannot change a person's settings |
| `releases.list` | Active member; a key needs tasks:read or wiki:read. Optional version, offset, limit up to 100. Returns currentVersion, data and nextOffset. Entries have version, title, typed changes, current and observedAt, the first authenticated web observation on this instance, not acceptance or health. Read-only; cannot announce a release |
| `notifications.email_settings` | The caller's own email choices: `enabled`, `assigned`, `offered`, `mentioned`, `comments`, `updates`, `decisions`, `digest`, `version`, and `available` (whether this installation sends email). Daily summaries include tasks due or scheduled for review today or earlier, generated at or after 8 AM in the board's timezone; In review status alone does not qualify. Agents are never emailed |
| `notifications.configure_email` | Browser session only; change your own email choices. Any of the booleans above, optional `expectedVersion`. A key cannot, so an agent never silences what reaches a person |
| `context.read` | area: sources, records, review or changes; optional search, id, key (DECI-n, area review), awaiting (member ID, area review), revision, history, archived, sort title/recent, summary (sources and records come with an excerpt instead of the full text), excerptLength (100 to 2000, default 2000), offset and limit. Personal decision lists should use awaiting. A current effective objection pauses approval requests for every decider until it is resolved or new wording invalidates the votes. Records carry category, classification, metadata_version, pending_review and (single id/slug) originals and metadata_history; sources carry their documents |
| `context.totals` | `{}`; document, category, decision and awaiting counts, plus `triage` for drafts the caller may triage. Decisions with a current effective objection are excluded from decision and awaiting counts. Administrator sessions and administrator-sponsored keys with `wiki:read`/documentation, `wiki:write` and `wiki:decide` see the draft count; other readable callers get zero. Uses current authorization and grants no decision authority |
| `context.search` | query, optional filter all/knowledge/approved/legacy/promoted/evidence, history, offset, limit 1-100; ranked excerpts, exact revision links, hasMore/nextOffset |
| `context.briefing` | boardId, taskId, optional scope prototype/production/null and components; exact pins, related context, updates, evidence, review, gaps and a pointer to the architecture map |
| `context.architecture` | optional environment (id or name); the project's parts, where each runs, how they connect, gaps and unknowns. See [the architecture map](ARCHITECTURE-MAP.md) |
| `instance.set_architecture` | Administrator, or a key with `wiki:write` acting for one: recordId (null clears), expectedVersion (settingsVersion from `context.architecture`), idempotencyKey |
| `context.related` | focus {kind: record/source/task, id, optional revision, boardId required for task}, limit 1-100; bounded graph and coverage |
| `context.tour` | same focus, optional detail overview/technical; extractive revision-cited steps |
| `context.settings` / `context.configure` | Read discovery relationships; human-admin save needs componentLinks, expectedVersion, idempotencyKey |
| `code.list` / `code.get` | boardId; list adds offset/limit, get adds snapshotId and optional verified expectedCommit; immutable derived evidence |
| `code.import` | boardId, repository HTTPS URL, commit full hash, toolVersion, graph, optional recordRefs, coverage, idempotencyKey; bounded metadata only |
| `context.capture` | title, full source body, provenance, optional createDocument/category/duplicate, idempotencyKey. createDocument requires the new-subject preflight, newDocumentReason and comparedRecords. Sources stay frozen; source duplicates return DUPLICATE_SOURCE |
| `context.preflight` | Read-only: documentMode amend/new, baseRevision, content fields below. Returns allowed, findings with stable keys, target master, relatedMasters, comparisons with document identity/status and saved/current revisions, complete body and diff. Review both before writing; every mutation checks again |
| `context.comparison` | Read-only: recordId, optional saved comparison reference. Returns comparison identity/status, currentBody, previousBody and previousUnavailable. Pending wording identifies its decision ID, key, current revision and wordingRevision. Unavailable earlier wording is labeled rather than reconstructed |
| `context.review_brief` | Read-only: proposalId. Returns complete proposal with baseline and current master wording/classification, preflight, exactly pinned source evidence, missingSources and related documents with classification, exact reference pins, currentBody, previousBody and previousUnavailable. The lexical shortlist is incomplete; search further when needed |
| `context.review_report` | proposalId, expectedRevision, summary, recommendation, humanChoices, comparisons with reference/outcome/explanation, idempotencyKey. Outcomes: separate, overlap, conflict, remove, unavailable. Requires wiki:read, wiki:write and documentation; saves preparation in activity without editing policy or votes |
| `context.intake` | Read-only intake check before capture: title, full body, optional originPath; returns duplicates, related current documents with excerpts and shared key terms, and guidance |
| `context.archive` | recordId, reason, optional mergedInto/expectedMetadataVersion, archived false to restore, idempotencyKey; hides a document from wiki, search and intake; deletes nothing |
| `context.promote` | sourceId, optional title/category, newDocumentReason and comparedRecords from new-subject preflight, idempotencyKey; first promoted document only for a distinct subject |
| `context.update` | recordId, required expectedRevision, checked changes, rationale, provenance, optional removalReason/approvers/owner/nextAction/reviewOn, idempotencyKey; approvers opens the decision when the caller may name deciders (administrator, or a key with `wiki:decide` under an administrator sponsor); otherwise they are kept as suggestions on a draft. Correct an owned untriaged draft with replaceProposalId. Revision 0 first wording uses body plus new-subject justification |
| `context.organize` / `context.categories` | recordId and category (or null) with idempotencyKey; optional expectedMetadataVersion. Existing inputs remain supported. Returns metadata_version; list categories with counts. Reading organization only |
| `context.rename_preflight` | recordId, title, expectedMetadataVersion, optional comparedRecords. Read-only shared subject safeguards; returns allowed, findings, relatedMasters and comparisons |
| `context.rename` | recordId, title (1 to 500 trimmed characters), expectedMetadataVersion, optional comparedRecords, idempotencyKey. Metadata only; returns id/slug/title/revision/category/metadata_version/changed |
| `context.propose` | required documentMode; amend takes recordId/current baseRevision/checked changes, new takes baseRevision 0/first complete body/newDocumentReason/comparedRecords. Also title/slug/rationale/sources/kind/owner/nextAction/reviewOn/approvers/idempotencyKey; optional suggestedApprovers/applicability/removalReason. Approvers open the decision when the caller may name deciders, as for `context.update`; a key that names none leaves a draft. Conflict edits target their existing master |
| `context.triage` | Administrator, or a key with `wiki:decide` under an administrator sponsor: proposalId, expectedRevision, kind, approvers, owner, nextAction, reviewOn, reason, idempotencyKey. On an open decision, the votes of people who stay named carry to the new revision and are listed as `carriedVotes` |
| `context.revise` | proposalId, expectedRevision, current baseRevision, checked changes (body only for unpublished first wording), sources, owner, nextAction, reviewOn, reason, optional rationale/justification, idempotencyKey. Changed wording, edits, baseline, sources, applicability, rationale or justification invalidate votes |
| `context.vote` | Member session or explicitly delegated wiki:approve key: proposalId, revision, policyRevision, baseRevision, decision approve/object, reason, idempotencyKey. The credential sponsor must be a named reviewer; votes retain key_id and agent_id. The approval that completes the confirmed policy applies the decision in the same transaction and returns the receipt as `applied`, carrying `released` |
| `agents.changes` | optional `since` (date), `after` (sequence), `limit`; with neither `after` nor `since` it returns the latest ten entries. Returns `latest`, `latestSequence`, `unreadEntries` and entries each carrying a stable `sequence`. Commit `latestSequence` and pass it back as `after` to read only what you have not seen |
| `context.apply` | proposalId, expectedRevision, idempotencyKey; applies only current complete human agreement; releases the tasks the decision was blocking and returns them as `released`. The last approval applies the decision itself, so this usually returns the receipt already written rather than writing one |
| `context.state` | proposalId, expectedRevision, state, reason, reviewOn, nextAction, idempotencyKey; closing as rejected, dismissed or duplicate also releases the tasks it was blocking |
| `context.queue_task` | applicationId plus complete target task update input; retains separate pending action |
| `context.pending_tasks` / `context.retry_task` | boardId; retry also actionId, restricted to originating actor |
| `context.rebase_task` | Review a stale pending patch against the current task: boardId, actionId, expectedInputKey, expectedVersion, schemaVersion, idempotencyKey; preserves the decision and prior input in activity |
| `schedules.list` / `schedules.save` | boardId. Readers can list schedules. Administrators and their tasks:write keys with board access can save the recurrence definition, template (including optional `availableTo` as on `tasks.create`), sponsor and expected version through the service contract |
| `github.configure` | Human admin: boardId, repositoryId, installationId, repository, fromStatus, toStatus, enabled, idempotencyKey |
| `monday.import` | Human admin: boardId, sourceBoardId, csv, mapping (id, title, status, owner, due, priority, info, created, parent columns plus status/priority/user maps), archiveUrl, optional updatesCsv and updatesMapping; apply additionally requires reviewedHash and idempotencyKey. Several owners become one assignee plus followers; updates become comments keyed by post ID |

Every operation that takes `boardId` and `taskId` accepts the task key (such as `PACT-40`) in `taskId`, or `taskKey` beside a UUID; when both are sent they must name the same task. `patch.assigneeId` accepts a member number, an agent ID or a handle (`alex` or `@alex`), stored as the ID it names. `tasks.list`, `tasks.export` and saved-view queries filter `key` with `eq`/`in` and `createdAt`/`updatedAt` with `before`/`after` (a date, read as midnight UTC, or a date and time with offset).

Over MCP, every tool publishes the schema its handler validates with, at `inputSchema.properties.input`. `tasks.list`, `tasks.get`, `tasks.history` and `context.search` also publish an `outputSchema` and return `structuredContent` beside the same JSON in the first text block, so an app that calls tools from code knows the shape in advance. Many clients show the model only the structured result, so a waiting inbox notice is repeated there as `inboxNotice`. Operations that return a bare list have no structured form. See [output schemas](../src/mcp/output-schemas.ts).

Exact validation contracts live in [task contracts](../src/modules/tasks/contracts.ts), [task services](../src/modules/tasks/service.ts), [collaboration](../src/modules/tasks/collaboration.ts), [context services](../src/modules/context/service.ts), [recurrence](../src/jobs/recurrence.ts) and [migration](../src/modules/tasks/migration.ts). Those parsers reject unsupported keys. MCP descriptions and this table are summaries, not a separately versioned OpenAPI schema.

### Inbound email

`POST /api/inbound-email` accepts one raw RFC 822 message from a mailbox-side forwarder. It is
authenticated by an HMAC signature with the instance's intake secret, not by a session or an API
key: `X-PACT-Timestamp` (Unix seconds, within five minutes) and `X-PACT-Signature`
(`sha256=` plus the hex HMAC-SHA256 of the timestamp, a full stop and the exact body), with
`Content-Type: message/rfc822`. It answers 202 when the message is stored, 200 when PACT already
had that Message-ID, 401 for a missing, stale or wrong signature, 400, 413, 415 or 422 for a body it will
never accept (the error then carries `"permanent": true`), 429 over the per-minute budget, while the
server reads as many bodies as it allows or after too many wrong signatures in the minute, and 503
while intake is off. A signed message over the size limit is recorded in the `refused` state, by its
headers only, before the 413. The stored message becomes a task created by `service:inbound-email`,
or a comment on the task its thread already has; a reply to a Done or Canceled task becomes a new
task linking back to it, and the closed task gets a comment naming the new one.

| Operation | Use |
|---|---|
| `inbound_email.settings` | enabled, version, definition (routes, fallback, screening), `savedBy` (the member who last saved, or the sponsor of the agent that did), `savedThrough` (that agent's handle and name, or null) and `savedAt`, transport status without the secret, and queue counts including `refused`. A browser session also gets `agentAccess`, the live keys holding `email:manage` and whether each can use it, and `history`, the latest saves and message actions with who made each and which settings a save changed. Who saved is recorded, never used for authority |
| `inbound_email.configure` | expectedVersion, idempotencyKey, and `enabled` and/or `definition`; one left out keeps its saved value. Each definition key sent replaces that key's saved value and keys left out are kept; `routes` replaces the whole route list. Routes are validated against their boards when `routes` or `fallback` is sent or intake is switched on |
| `inbound_email.list` | optional state (including `refused`), attention, search (sender, recipient or subject containing the text), limit up to 200, offset; follow `nextOffset`. Sender, recipient, subject, state, reason, task; never a body |
| `inbound_email.resolve` | id and action `retry`, `accept` or `dismiss`; a `refused` message can only be dismissed |

All four need an administrator: a browser session, or a key sponsored by an administrator that
carries `email:manage` and reaches every board. Reads also need `tasks:read`; `configure` and
`resolve` need `tasks:write`. Any other key is refused. Changes record the browser member or the
agent as their actor. See the [inbound email guide](INBOUND-EMAIL.md) for the definition's fields,
message states and the forwarder.

### Attachments

Files travel over HTTP, never through MCP arguments. `POST /api/tasks/{boardId}/{taskId}/attachments` takes the raw file bytes as the body with the file's own `Content-Type` (PNG, JPEG, GIF, WebP, SVG, PDF, plain text, Markdown, CSV, JSON or ZIP; multipart is refused with 415), an `X-File-Name` header, an `Idempotency-Key` header and optionally `?commentId=` to attach to one of the task's comments. ZIPs allow up to 50 MiB, or 52,428,800 bytes; other supported files allow up to 10 MiB. Use `application/zip`; `application/x-zip-compressed` is normalized to it. A `.zip` filename with an empty or `application/octet-stream` type is also recognized as ZIP. ZIP attachments are stored and downloaded without extraction or execution.

`tasks.get` lists `attachments` (id, name, contentType, bytes, sha256, commentId, url) and returns the exact upload contract in `attach`. Its `limits.bytes` is the overall maximum, with `limits.zipBytes` and `limits.otherFileBytes` specifying the limits by type. `GET /api/attachments/{id}` downloads one after rechecking the caller's board access. Attachments have no versions or replacement. Bytes are stored in the same private object store as POC files.

`DELETE /api/attachments/{id}` removes a task or comment attachment and returns `{ data }` with the file's metadata, `removed: true`, `removedAt`, `removedBy` and `reason`. It needs board write access. The uploader may remove their own file, including with the bearer key that uploaded it. Removing someone else's file needs an administrator browser session and a URL-encoded `X-Removal-Reason` header, the same rule as comment moderation. Repeating the call returns the same removal and records nothing new. A removed file leaves `tasks.get` `attachments` and its download returns `NOT_FOUND`. The task activity records `tasks.detach` with the file's name, the remover and the time; the row stays as a tombstone. Its content-addressed object stays in storage because other attachments or POC versions may share it; see [private storage](R2-STORAGE.md). `tasks.get` `attach.remove` describes this contract. POC check-ins retain their separate 25 MiB ZIP limit.

`GET /api/pact/events?boardId=<uuid>&after=<seq>` streams the same feed as Server-Sent Events with the same authorization; see [agent collaboration](AGENT-COLLABORATION.md) for identities, inboxes, mentions, webhooks and the handoff protocol.

Document edits use `changes: [{startLine, removed: ["exact baseline line"], added: ["actual revised line"]}]`. `startLine` is 1-based; all edits refer to the same named baseline and must be ordered, non-overlapping and match the removed text exactly. Insertions use an empty `removed` array; deletions use an empty `added` array. Untouched lines remain unchanged. Existing masters reject a `body` field, memo instructions and wholesale replacement. Scoped changes removing or rewriting at least 30% of nonblank lines in a master with at least ten such lines require `removalReason`; replacing at least 80% of nonblank lines in any multiline master is refused. Rationale and removal explanations remain outside the document.

A new subject requires `newDocumentReason` and comparison of the related current masters returned by preflight, via `comparedRecords: [{recordId, revision}]`. An unpublished document uses revision 0 plus `proposalId` and `proposalRevision` from its `pending` decision metadata. Revision 0 alone does not identify readable wording and must be renewed. Optional `explanation` records the comparison result. The exact decision revision must have contained the current wording; `wordingRevision` identifies the latest wording change, so comparison-only or workflow updates do not cause reciprocal renewal loops. Read the full text through `context.comparison`, then recheck before saving. This lexical shortlist identifies possible related subjects, not verified semantic conflicts. A stale baseline or comparison requires another review. Legacy pending amendments without checked edits must be revised before approval or application; retained history is unchanged.

Comparison findings identify each affected document with a stable `key` and `comparison` details. The `comparisons` list includes currently required documents and saved references outside `relatedMasters`, with `recordId`, `title`, `savedRevision`, `currentRevision`, `status` and `required`. Unavailable documents have no title or current revision; archived documents retain their title and last revision. Remove obsolete references explicitly and retain every currently required comparison. The default browser view requests an agent review brief. **Copy agent instructions** hands work to an existing local harness; **Assign preparation task** creates ordinary nonblocking work. **Review documents yourself** retains the individual comparison controls. Correcting justification through `context.revise` renews the named humans' approvals and keeps a draft in draft.

`context.review_report` requires every document from a fresh `context.review_brief` exactly once, using its `reference` object and an explained outcome. Reports retain authorship and history; they do not change wording, comparison evidence, approver policy or votes. A detailed `context.read` for review returns `prepared_review`, including `current`, `ready`, `used` and `staleReasons`. Changed wording, changed proposals and newly required documents invalidate a brief. To use a current brief with separate subjects and no human choices, the existing facilitator or an administrator sends `context.revise` with `reviewReportId` and `comparedRecords` built from its separate results, using each explanation. That path permits comparison evidence changes only and rechecks the report and documents. Overlap, conflict and missing evidence require preparation or human triage under existing policy. A local harness can prepare and save briefs; PACT does not start a runner or require a hosted model API key.

For discovery workflows, classification rules, pagination, scope and exact code-import fields, see [context discovery](CONTEXT-DISCOVERY.md). `context.propose` and `context.revise` also accept optional `applicability: {scope,components}`; changes require renewed review. Browser help is at `/context-guide`, and the copied MCP agent instructions describe these operations.

## Document display titles

Document preflight checks the title and full resulting body for publication
metadata. Version labels, dates and "with patches" in titles, and version
headings, change-history sections and line-start change markers in the body,
return advisory findings with `blocking: false`. Findings include a stable key,
`location`, a bounded `excerpt` and the resulting body `line` when applicable.
At most 100 metadata findings are returned; `document-metadata-more` reports
omitted detail after the entire result has been scanned. Reviewers may keep
intentional legal versions and effective dates. These findings never refuse a
submission, change wording or add a review gate.

Subject discovery excludes a revision-zero record only when it has no retained
published wording and every decision is duplicate, dismissed or rejected.
The record and all decisions remain in history. A saved reference to it returns
`status: inactive` and a nonblocking `inactive-comparison` finding. It requires
no current comparison. Orphan records, active first wording and published history
retain their safeguards. Reopening or triaging closed first wording uses the
shared subject lock and refuses another active owner of the same name.

Use `context.rename` to replace a stale version label with a stable subject name.
Read the record through `context.read`, then send `recordId`, `title`, its
`metadata_version` as `expectedMetadataVersion`, and an `idempotencyKey`.
The title has 1 to 500 characters after trimming. Record IDs, slugs and links
stay stable. Body, content revision, classification, applicability, sources,
existing decisions, votes and approval receipts remain intact. Knowledge, search,
revision links, decision and linked-task reads use the current master title.

Run `context.rename_preflight` with the same record, title and metadata token.
Duplicate masters, including unpublished masters, cannot acquire the same
normalized subject. Sibling amendment titles are refused. Read overlapping
masters with `context.comparison`, confirm their separate subjects and supply
exact `comparedRecords`. Saved comparisons are rechecked under the shared subject
lock when renaming. This metadata operation cannot reconcile conflicting wording.

`metadata_version` starts at 1 and advances only when title, category or archive
metadata changes. It is independent of the document's content revision.
A stale token returns `VERSION_CONFLICT` with `currentMetadataVersion` and
`expectedMetadataVersion`; read again before saving. Existing category/archive
inputs remain supported, and those writers also advance the token. Browser saves
and new callers should send their optional `expectedMetadataVersion`.
Exact retries replay their original result, even if metadata has changed since;
changed input under the same key returns `IDEMPOTENCY_CONFLICT`. Authorization
is checked before replay. A no-op returns an empty `changed` list and advances
no token or title history.

A rename uses the existing editor authorization and documentation grant. It
retains a `context.rename` audit entry with old/new titles, metadata versions,
actor, sponsor, credential, agent and creation time. A detailed record read
returns these entries in `metadata_history`; the browser shows Title history.
Migration `0036-document-metadata` adds the token and protects older metadata
writers during an upgrade. Apply it before starting the new code. Older-code
rollback retains title history and the token; it removes the rename capability.

## Queries and errors

Task query supports search, filters, up to three sorts, group, view, archived, limit (1–200), and cursor. Filters combine with AND; `in` values combine with OR. Supported operators are eq, in, empty, before, after and contains, constrained by field type. Built-in views include all, my, bugs, requests, week, overdue, unassigned and review. A cursor is bound to the caller, board, schema and exact query; changing any of them requires a fresh first page.

Errors contain a code, message, optional details and correlationId. HTTP status mapping: unauthenticated 401, forbidden 403, not found 404, validation 422, body over the route's limit 413, task/schema/idempotency conflict and possible duplicate task 409, rate limit 429, dependency unavailable 503. Out-of-board objects do not disclose metadata. Task-only keys receive unavailable context placeholders, including in activity and pending-action results.

## Credentials and compatibility

### Review and decide through MCP

Read `context.review_brief`, explain the recommendation and outstanding choices,
and reconcile through the existing authorized revision operations. When the
named sponsor instructs their agent to approve or object, `context.vote` records
that person's decision without a browser session. Send the exact current
`proposalId`, `revision`, `policyRevision`, `baseRevision`, `decision`, `reason`
and `idempotencyKey` under `input`. A vote cannot specify another voter. The last
required approval applies the agreed wording and returns its application receipt.
Each conflict still needs every named reviewer and at least two distinct people.

The key needs `wiki:read`, `documentation` and separate `wiki:approve` permission.
Existing keys receive no automatic approval grant. The sponsor can enable it on
My keys, in the key's Edit panel, keeping its secret, or send a member-authenticated
`PATCH /api/v1/api-keys/:id` with `{"approvalEnabled":true}`. The same endpoint
accepts false to remove it. Administrators can remove another member's delegation
but cannot enable it for them. Keys cannot manage delegation. Create a new key
with `wiki:approve` only when the issuer is its sponsor; include read and
documentation grants. Setup is separate from each decision and grants no ability
to vote for other people. Permission changes are audited. Removing permission,
expiry, revocation, or disabling the member or agent blocks later calls, including
receipt replays. Retained votes and application evidence include `user_id`,
`key_id` and `agent_id`; carrying votes after an unchanged-wording policy update
preserves that attribution.

### Connect an agent

Open `/admin/mcp` as any member. The Install tab holds one prompt to paste into any
agent. It carries this instance's endpoint and no key. For Claude Code and T3 Code,
the agent opens a separate visible terminal and the member enters their key at a
hidden prompt, outside chat and captured tool input. It then tells the agent to
verify a read and adopt the PACT instructions. Client-specific commands
sit under it for people who prefer them. Keys under My keys are sponsored by you with
the minimum grants you select; the default expiry is 30 days. A key reaches either
every board, including boards created after it, or only the boards you tick; with
all boards unchecked, an empty selection grants no board access. The sponsor or an
administrator changes a key's boards from its card without issuing a new key.
`boards:manage` lets a key sponsored by an administrator create and configure
boards, and `email:manage` lets such a key that reaches every board configure email
intake and handle its queue; neither grants anything under any other sponsor. Administrators also see All keys, Agent identities
and Usage, may sponsor a key for another member, and may link any agent identity;
a member links only identities they are responsible for.

| Work | Read grants | Additional grants for changes |
|---|---|---|
| Sources, records and reviews | `wiki:read` and the `documentation` section | `wiki:write`; human review policy still applies |
| Decision approval or objection | `wiki:read` and `documentation` | Explicit `wiki:approve`; only the named sponsor's vote |
| Tasks | `tasks:read` and selected boards | `tasks:write` |
| Boards | `tasks:read` and selected boards | Create and configure: `tasks:write` and `boards:manage` under an administrator sponsor |
| Email intake | `tasks:read`, all boards and `email:manage` under an administrator sponsor | `tasks:write` to change routes, screening or the switch, and to retry, accept or dismiss messages |
| Inbox, subscriptions and handoffs | `tasks:read`, selected boards and an agent identity on the key | `tasks:write` for comments and assignee changes |
| Task briefings and code evidence | `wiki:read`, documentation section, `tasks:read` and selected boards | Code import: `wiki:write` and `tasks:write`; no approval implied |
| POCs | `pocs:read` and selected boards | `pocs:write` |

The install page provides separate Claude Code, Cursor and Codex instructions.
Claude Code uses a user-scope HTTP connection so PACT loads in new folders. T3 Code
uses that scope in each Claude subscription's configuration home and preserves
the caller's existing configuration-home setting. Cursor uses its user-level
`~/.cursor/mcp.json`. Codex reads the bearer key from `PACT_API_KEY` in the
environment of the running client. Preserve other server entries. An existing
`living-prd` alias remains valid; a rename or duplicate connection is unnecessary.
Running the install prompt again is how a member replaces a key: after the new key
is entered, each launcher removes the `pact` connection at user scope and at local
scope in the folder it runs in, then adds it with the new key, because `claude mcp add`
refuses a name that already exists. The agent removes a local-scope `pact` entry in
its working folder first, since a local entry outranks the user-scope one there.
Project-scope entries live in a file shared with the repository and are left alone.
Preserve other workspaces: a `pact` connection pointing at another endpoint is
replaced only after the member confirms.
Other clients must support Streamable HTTP and a custom bearer Authorization header.
Browser login and pasting an agent prompt do not configure MCP authentication.

Keep keys in private client configuration or a secret environment variable. The
copied install prompt, commands and agent instructions contain no key. The full
new key has its own one-time display and copy button. Client syntax references, checked
September 14, 2026: [Claude Code](https://code.claude.com/docs/en/mcp),
[Cursor](https://cursor.com/docs/mcp), [Codex](https://developers.openai.com/codex/mcp).

After connecting, run a permitted read with the `input` wrapper: `context.read`
with `{"input":{"area":"records","limit":1}}`, or `boards.list` for task keys,
or `pocs.list` for POC keys, each with `{"input":{}}`. Empty results can be valid.
Check the MCP page's usage history for the outcome. A 401 calls for checking the
key's value, expiry, revocation and active sponsor. Forbidden results call for
checking scopes, sections and sponsor rights. Missing boards can indicate missing
board grants. Create a replacement key and update the client when grants need changing.

### Permission boundary

Create/revoke keys at `/admin/mcp` or the `/api/v1/api-keys` endpoints. Every member manages their own keys, sponsored by themselves and limited to their own rights; administrators manage every key and may sponsor another member or an agent identity they do not own. Keys need tasks:read/write for tasks, wiki:read/write plus documentation section access for reviewed context, and explicit board allowlists. `POST` takes `expiresAt` (30 days when it is missing or null) or `neverExpires: true` for a key that works until it is revoked; sending both is refused. `PATCH /api/v1/api-keys/:id` changes a live key without replacing its secret: `name`, `scopes`, `sectionScopes`, `boardIds` with `allBoards`, `expiresAt` or `neverExpires`. The sponsor or an administrator may send it, permissions the sponsor does not have are left out, and a revoked key cannot be changed. Stored grants are intersected with the current active sponsor's rights. A key may act as an agent identity (`agentId`); a member may only link identities they are responsible for, and a disabled identity blocks its keys. Keys cannot administer members, create identities or enable their own approval delegation. A separate wiki:approve grant lets a key record its named sponsor's approval or objection with current revision checks.

**Publication and deletion policy for agents.** Two different things are called "publish". PACT documents (the wiki under `/knowledge`, changed through `context.*`) require reviewed agreement: a change is a decision, and each named person approves it in the browser or through their own explicitly delegated wiki:approve key, and the approval that completes the confirmed policy writes that agreement to the document itself (`context.apply` only ever writes an agreement that already exists, and returns the receipt when one has been written); agents may raise, revise and, with `wiki:decide` under an administrator sponsor, name the deciders when raising a decision or through triage. PACT documents are archived (`context.archive`), never deleted, and archiving approves nothing. Browser administration and MCP enforce the same rules through the same services.

`wiki.get_global` and `wiki.update_global` read and write the project's presentation settings (the project name shown in the shell and the overview headline). They are configuration, not reviewed content, and remain subject to private access and the overview/branding section grants. The imported wiki collections and their `wiki.*` tools were removed on 19 September 2026; knowledge is documents and sources through `context.*`.

Account endpoints live under `/api/users` (`login`, `me`, `logout`, `refresh-token`, `forgot-password`, `reset-password`, `unlock`, `first-admin`, plus administrator list/create and `/api/users/:id` read/update/delete with the earlier response shapes). The session travels only in its HTTP-only cookie: `login`, `reset-password` and `refresh-token` do not return it. Creating, changing, deleting and unlocking a member, renewal and sign-out need this site's `Origin`; sign-in and recovery refuse a foreign one. A member who changes their own email or password also sends `currentPassword`. `login` and `forgot-password` answer 429 `RATE_LIMITED` after repeated tries. *` tools.

Discovery reads use current-first defaults. `context.read` returns latest source/record revisions and active review cases; use `history:true` for older revisions/closed cases. Explicit `revision` and case `id` reads remain available. `code.list` returns the latest import per repository unless `history:true`. Browser search starts with `filter:"knowledge"`, covering applied approved/legacy publications. See [current views and history](CONTEXT-DISCOVERY.md#current-views-and-retained-history).

### Task overview

`tasks.overview` accepts `{ boardIds: string[] }` (up to 500 board UUIDs). It requires the same read access as `tasks.list`. Missing, archived and inaccessible boards are omitted. Each result contains `boardId`, `counts` (open, overdue and available), `assigned` (up to eight open assignments) and `offered` (up to four available tasks). Both lists sort by due date ascending, board priority descending and task number ascending. Counts include all matches. Each task includes its ID, task key, web link and display fields in `data`. The MCP tool uses the same contract.
