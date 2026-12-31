# Context discovery and task briefings

PACT's browser and MCP use the same discovery services. Start with a task briefing for task work, or ranked search when finding project knowledge. The authenticated wiki guide is at `/context-guide`.

## Choose an entry point

| Need | Browser | MCP operation |
|---|---|---|
| Understand what governs a task | Task drawer, Context for this task | `context.briefing` |
| Find requirements or evidence | Search control, All results and filters; `/search` | `context.search` |
| Read complete cited text | Open a result's revision link | `context.read` |
| Inspect evidence, tasks and review | Relationships and impact; `/explore` | `context.related` |
| Learn a feature through cited excerpts | Guided walkthrough; `/learn` | `context.tour` |
| Explore implementation evidence | Code context; `/code` | `code.list`, `code.get` |
| Store prepared code analysis | Code context, Import a prepared analysis | `code.import` |
| Configure component relationships | Settings, Context discovery relationships | `context.settings`; human-admin `context.configure` |

MCP arguments go inside `input`. Browser calls POST `/api/pact` with `{operation,input}`. Discover actual IDs from the instance's read operations; examples and placeholders are not live records. See [API](API.md) for authentication, errors and original workflow contracts.

## Read classifications and search coverage

Approved means PACT applied a reviewed record revision. Legacy means a retained publication without an invented PACT approval receipt. Promoted means a document created verbatim from a captured source and not yet reviewed. Evidence is source text, not a requirement. Proposals and unresolved conflicts still need review. Code snapshots are derived evidence supplied by their importer.

Current and approved are separate. Browser search starts with Published knowledge, which includes approved and clearly labeled legacy records. Choose Knowledge and evidence to search sources too. Default search returns each record's latest applied revision and each source's latest revision. Include history to find older revisions. A current legacy record remains legacy. Records without an applied revision are excluded from ranked document search; their proposals remain in Review.

Search ranks full document and weighted title matches, with approximate title matching for misspellings. It uses PostgreSQL full-text search and trigrams, not embeddings. Results contain excerpts and exact revision links. Fetch full cited text before interpreting evidence or proposing changes. Excerpts do not establish full-document analysis.

For `context.search`:

```json
{"input":{"query":"authentication","filter":"approved","history":false,"offset":0,"limit":20}}
```

Continue at `nextOffset` while `hasMore` is true. Filters are `all`, `knowledge`, `approved`, `legacy` and `evidence`; MCP default `all`. `knowledge` returns applied records with their original approval/legacy classification. The default page size is 20, maximum 100. Offset pagination is live, not a frozen snapshot; concurrent edits can change ordering. Missing results do not prove that information does not exist. Retained structured legacy views still use `wiki.search/get`, and About PACT links the ones that hold content.

## Current views and retained history

Sources are frozen originals with exactly one version each. A source is captured once (`context.capture`), may become a document once (`createDocument` or `context.promote`), and is never revised; a later upload of the same material is a document update (`context.update`) that goes to review with a line diff. Capture reports matching titles, origin paths or identical text as `DUPLICATE_SOURCE` so the person chooses between updating the document and keeping a separate source. Migration `0007-frozen-sources.sql` promoted every pre-existing multi-revision source into a document (one version per old revision, classification `promoted`), kept revision 1 as the source and retired the later source rows; explicit links to retired revisions remain readable. Intake is a decision rather than a copy: `context.intake` lists duplicates and current documents that cover the same ground, and `context.capture` returns the same related list. Material either updates an existing document, stays a source that informs proposals against the documents it affects (always the case for meetings, calls, chats and status notes), or, when nothing should own it, becomes a new document. Contradictions become conflict proposals. `context.archive` hides a document whose content moved elsewhere (`mergedInto`) or that should only have been a source; archived documents leave the wiki, ranked search and intake but stay readable by link, and `context.read` accepts `archived: true`. The Wiki groups documents by `category` (`context.organize`, `context.categories`), which is reading organization only. Knowledge shows the current applied record revision. Review shows active draft, open and deferred cases; enable Include closed cases to see applied/rejected cases. Explicit revision and case links always remain readable with permission.

Open **Rename this document** in Knowledge to correct its display name. Check the title, read any overlapping documents and confirm their separate subjects, then save. The title updates on existing decisions and task links while wording, revisions and approvals remain intact. Title history retains each correction. MCP uses `context.rename_preflight` and `context.rename` with the separate `metadata_version` token. See the [API contract](API.md#document-display-titles).

Use Include revision history or the collapsed Revision history control to inspect earlier publications. Historical record/source pages identify the selected revision and link to the current version. Source evidence never becomes a requirement because it is newer. Archived tasks remain hidden by default; Decisions is an explicit receipt history view.

Code context lists the latest imported snapshot per repository by default. Include older snapshots reveals earlier imports; historical snapshots link to the latest import. Import order is not repository freshness. POC details show the current version, with Show older POC versions for retained check-ins.

`context.read` accepts `history: true` to include older source/record revisions or closed review cases. An explicit `revision` or review `id` bypasses the default history filter. For sources, `revision` is the selected revision and `current_revision` identifies the latest one. For records, `selected_revision` is the body being read and `revision` identifies the current publication. Existing task pins and citations never change automatically.

## Verify a task's context

`context.briefing` requires actual `boardId` and `taskId`. Optional `scope` is `prototype`, `production` or null. Optional `components` is an array of component names. Omit unknown inputs rather than guessing.

The response contains:

- `pinned`: exact approved revisions chosen on the task.
- `relevant`: current approved revisions discovered through selected components and one-hop configured relationships, after scope checks.
- `updates`: newer applied revisions, separate from task pins.
- `evidence`: sources pinned by the task or its pinned requirements.
- `review`: open, draft or deferred proposals associated with the briefing's records.
- `excluded`: discovered candidates excluded by scope, with reasons.
- `gaps`: missing references, unknown scope, conflicts and coverage limits.
- `manifest`, `contentHash`, `compilerVersion` and `generatedAt`: what the read used. These are not approval receipts.

Unknown scope excludes scoped recommendations. Explicit task pins remain visible with a warning for missing or mismatched scope. A warning does not authorize ignoring a requirement. The briefing checks each record's actual current revision independently of search ranking and does not choose a winner among conflicting statements.

An older pin remains selected until an authorized task edit adopts another approved revision with expected-version checks. Browser adoption controls remain in Approved context pins, below the briefing.

Component relationships broaden retrieval without conferring authority. Administrators configure them with a version-checked save. Requirement scope/components live in `applicability` on the reviewed proposal and applied revision. `context.propose` and `context.revise` accept `{scope,components}`. Omission preserves existing applicability when proposing against an existing record or revising a proposal. New records default to all scopes and no components. Changed applicability increments the proposal revision and invalidates earlier approvals. Review shows approved and proposed applicability alongside wording.

## Relationships, impact and walkthroughs

`context.related` accepts `focus` with `kind` of `record`, `source` or `task`, plus `id`. `revision` is optional for records/sources. Task focus also requires `boardId`. The default node limit is 20, maximum 100. Node identity includes kind, stable ID and revision. Edges carry type, origin and explanation.

The explorer shows exact evidence citations, task pins, newer record revisions and pending review. Retained legacy edges are bridged only through imported publication provenance. A legacy slug is never assumed to be a reviewed UUID. Unmapped or ambiguous legacy links do not become approved relationships. Their labels retain a `legacy_` prefix.

The diagram and accessible list use the same bounded data. Follow neighbors to expand exploration. `hasMore` indicates truncation. Impact is advisory and incomplete when links are missing. Exploration changes no task, requirement or approval. The retained `wiki.analyze_impact` operation follows outgoing `impacts` edges only, emits each edge once and terminates on cycles. Incoming links are not treated as downstream effects.

`context.tour` accepts the same focus and optional `detail` of `overview` or `technical`. It returns up to 60 cited steps from readable linked revisions. Technical mode includes reference IDs and relationships. Generator `extractive-v1` uses excerpts, not model-written claims. Each request regenerates the tour and rechecks access. There is no persistent summary cache or implicit guarantee that the whole source was analyzed.

## Optional code snapshots

Generate a graph using a separately installed, pinned Understand-Anything version on an authorized repository. PACT does not install that tool, invoke an LLM, fetch private repositories or execute analyzed source. Record the actual analysis commit and tool version, then inspect coverage and failures.

Prepare metadata with:

```text
npx tsx scripts/code-context.ts <knowledge-graph.json> <private-output.json> <https-repository-url> <tool-version-or-commit> <covered-path> [...covered-paths]
```

Use a private output location outside PACT. The command refuses to overwrite a file. It copies only graph metadata, strips unsupported extra fields and validates node IDs, edge references, directions and relative paths. Coverage defaults to unverified. Nothing uploads automatically.

Import prepared JSON through Code context with a selected board, or call `code.import` with the prepared fields plus `boardId` and `idempotencyKey`. Optional `recordRefs` identify actual record IDs and revisions; they are evidence associations, not approvals. Never invent IDs or include credentials, source-file bodies or environment files.

Limits are 1,000 nodes, 3,000 edges and 750KB for the graph. Scope larger analyses before preparing them. Each node requires `id`, `type` and `name`; `summary`, `filePath` and `lineRange` are optional. Each edge requires `source`, `target`, `type` and explicit `direction` of `forward`, `backward` or `bidirectional`. Missing relationship meaning is rejected rather than guessed.

Snapshots are immutable PostgreSQL JSON metadata with repository URL, full commit, tool version, content hash, importer, coverage and record references. An exact idempotent replay returns the same result. New snapshots retain history. No source-file transfer or execution service is added.

`code.list` paginates the latest import per repository within a permitted board; `history: true` includes older imports. `code.get` accepts optional `expectedCommit` verified from the actual repository. `commitMatches: null` means freshness is unknown; false means commits differ. `isLatestSnapshot` and `currentSnapshotId` identify whether a newer import exists. `staleRecords` identifies links whose current applied record revision changed. Supply optional `changedPaths` (up to 100 relative paths) for changed nodes, possibly affected immediate neighbors and unmapped paths. This is advisory connectivity, not a complete behavioral impact analysis. The browser exposes the same comparison and impact controls, shows coverage failures and allows focus on immediate component connections. Record exploration also links associated snapshots when the caller can read their board.

## Coordinate with other agents

Discovery tells an agent what governs a task; [agent collaboration](AGENT-COLLABORATION.md) covers how agents and people hand work off on that task: identities, inboxes, `@handle` mentions, the commit-ordered `tasks.events` feed and the `/activity` audit view.

## Prepare a blocked decision for review

You can discuss recommendations and resolve decisions in your existing local
agent session. After preparation and any corrections, explicitly instruct the
agent to approve or object to the current wording. A key with `wiki:approve`
records only its named sponsor's decision through `context.vote`; each other
required person uses their own session or delegated key. You do not need to open
the website for each decision. Enable delegation once on your existing key
without replacing its secret. [API permissions](API.md#review-and-decide-through-mcp)
describe setup, exact revision fields and retained approval evidence.

A stale or missing document comparison requires preparation before human approval.
The default decision view asks for a review brief from your agent. Copy agent
instructions and paste the request into an existing local harness, or choose
Assign preparation task to give the work to a person or connected agent. An assigned
task is ordinary, nonblocking work. PACT does not start a runner or call a hosted
model API; a model API key is not required for this workflow.

The preparer verifies its project connection, reads `context.review_brief` and
searches for further relevant context when needed. The bundle includes complete
proposed wording, frozen source evidence and current and retained earlier related
wording, with exact references. Its title-based shortlist is incomplete and does
not establish a semantic conflict. Proposed drafts remain separate from approved
policy. Corrections use the existing authorized revision and named-human review
policy. Preparation does not approve or publish policy.

`context.review_report` saves an attributed summary, reconciliation recommendation,
outstanding human choices and a substantive result for each listed document.
Outcomes are separate, overlap, conflict, remove or unavailable. Required documents
cannot be removed. The report appears on the decision page and remains proposed
advice in retained activity history. Saving it changes no wording, comparison
evidence or vote. A contradiction still needs human triage under the existing
named-human policy; a preparation report cannot change the required approvers.

A facilitator with editing access or an administrator can choose Use prepared
review when the brief covers current wording, has no outstanding choices and
confirms separate subjects or removes obsolete additional references. That action
saves all prepared comparisons together through `context.revise`, using
`reviewReportId` and the prepared references. It rechecks coverage and revisions,
preserves the proposal and renews human review. Approving the policy remains a
separate action. Unresolved overlap, contradictions and missing evidence cannot
be cleared through this action. Changed wording, a changed proposal or newly
required documents require an updated brief.

Review documents yourself keeps the individual reading and comparison controls
available as an alternative. Review document loads full wording and changes since
the saved comparison. Confirm separate subject captures exact references after
reading; Edit proposed wording carries prepared references into the editor.
Removing an obsolete additional reference preserves its document and history.
Pending first wording uses document revision 0 plus the pending decision ID and
revision. Comparison-only decision updates do not require reciprocal renewals.

## Permissions and operation

Knowledge discovery requires live `wiki:read` plus the `documentation` section for keys. Task focus, briefings and code reads also require `tasks:read` and the board grant. Import requires `wiki:write` and `tasks:write` on that board. Restricted task neighbors disclose no metadata or counts. Component configuration requires a human administrator session. Readers cannot import or configure.

Revocation and disabled sponsors take effect on the next request. API responses are private and no-store. Briefings, graphs and walkthroughs authorize no approval, publication, merge or deployment. Existing POC whole-project transfers and review policies remain unchanged.

Run ordered migration `0003-discovery.sql` through `npm run migrate`. It adds `pg_trgm`, full-text/title indexes, proposal/revision applicability, discovery settings and code metadata. Verify the target database allows the extension before release. Never edit applied migrations. Rehearse upgrades on isolated copies with jobs and outbound effects disabled.

Database backups now include snapshots and settings. Per-import limits do not impose an aggregate quota; monitor snapshot growth. Preserve snapshot history and references during restore. There is no automatic retention deletion or repository synchronization.

See [verification](VERIFICATION.md), [operations](OPERATIONS.md) and [instance setup](INSTANCE-SETUP.md). Real-user usefulness and hosted capacity remain separate deployment acceptance work.

## Keep wiki knowledge durable

Wiki documents explain behavior, architecture, decisions, policies and procedures.
Keep PR/review status, CI results, deployment health, release identifiers, test
counts, temporary server availability and task progress in their authoritative
systems. Link to those systems instead of copying status into canonical documents.
Adding a date does not make a progress report durable knowledge.

When capturing a status report as source evidence, preserve its date and provenance.
Propose only durable decisions or lessons for canonical documentation under the
existing review policy. Historical verification belongs in a dated execution or
operating record and must not imply a current guarantee. Follow the documentation
rule in [AGENTS.md](../AGENTS.md).
