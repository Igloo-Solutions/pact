# Platform architecture

Implementation decision, September 9, 2026.

## Foundation

PACT uses Next.js 16, React, PostgreSQL through `pg`, and its own authentication, content and migration modules. The selected wiki foundation at commit `0719e0f3c52972ba7e179c4a63f8cf5de166a2e7` supplied the initial shell, the content collections, session authentication, migrations and legacy MCP tools on Payload 3; the September 19, 2026 change removed Payload (see [Payload removal](#payload-removal-september-19-2026)) while keeping the schema it created. Comparison with upstream commit `1b5c6d6d91ef0b836dbf10fd1e104d5667a5248b` found 80 common source files, 55 identical. Source labels are project-neutral; the original commit identities remain provenance evidence.

[Comparison](foundation-comparison.json) and [import manifest](foundation-import.json) identify the selected source. The import includes the locally developed private-access patch; it is not represented as a byte-identical upstream export. No customer database, secret, seed corpus, logo or generated dependency tree was imported. The foundation's authors permitted its release as part of PACT, which is licensed under the [GNU AGPL v3.0](../../LICENSE). Dependency licenses remain with their packages.

## Runtime boundaries

Each project runs the same code with its own database, secrets, accounts, origin, settings and integration mappings. There is no shared organization discriminator or shared SaaS database. Site Settings holds branding; boards hold task configuration. A project-specific source fork is not required.

The `public` schema holds users, sessions, API-key grants, MCP usage telemetry, site configuration and the imported wiki collections; PACT's account (`src/modules/accounts`), credential (`src/modules/credentials`) and content (`src/modules/legacy-content`) modules own them. The `pact` schema owns tasks, immutable source revisions, reviewed records, proposals, votes, receipts and background work. There is no generic collection endpoint. Browser `/api/pact` and MCP tools dispatch to the same TypeScript operation services. Authorization, schema validation, transactions, expected versions and idempotency are shared.

Task mutations lock their board and compare task/schema versions. An operation receipt, task change, activity and outbox message commit together. Retries require the same principal, operation, key and payload hash; credentials are checked again before receipt replay. SQL filters are parameterized, sorts end with a UUID tie-breaker, and signed cursors bind principal, board, schema and query. Human membership is instance-wide; API keys also require explicit board grants.

Approved context is separate from task permissions. Sources retain full text, provenance and content hash. Proposals reference exact source revisions and an approved base revision. Administrators assign policy; an administrator-sponsored key needs wiki:decide to triage. Agents can draft, reconcile and, with an explicitly delegated wiki:approve grant, record their named sponsor's approval or objection through MCP. Only the sponsor can enable that delegation; removing it or revoking the credential blocks later calls. Votes and application evidence retain sponsor, credential and agent identity. Conflicts require every named approver and at least two distinct active humans. Revision or policy changes invalidate old votes. Applying an approved proposal locks the record, verifies the full current policy and creates one application receipt. Linked task actions have separate receipts and can remain pending without undoing the decision. Legacy Records are read-only in PACT and do not acquire invented approval receipts.

## Jobs and integrations

Outbox workers create deduplicated in-app notifications for assignees, subscribers and @mentioned members or agents, skipping the event's own actor, and queue signed webhook deliveries for agent identities; the digest uses board-local dates. Board events take a per-board advisory lock so their `seq` matches commit order and `tasks.events` plus the `/api/pact/events` stream are resumable without gaps. Agent identities live in `pact.agents`; a key acting as one is audited as `agent:<id>` and owns its inbox. See [agent collaboration](../AGENT-COLLABORATION.md) for the handoff protocol, push channels and the local watcher. Recurrence uses Temporal with explicit timezone, gap/repeated-hour rules, occurrence uniqueness and latest-only catch-up. GitHub accepts signed events for configured repository/installation IDs, rechecks mapping and sponsor authority, and only changes a matching driving PR task from the configured active status to review. It never completes a task or approves context.

`PACT_JOBS_ENABLED` and `PACT_EXTERNAL_EFFECTS_ENABLED` default off. Restores must retain those defaults. Email requires an explicitly enabled SMTP adapter; tokens are never printed by a console fallback. There is no model subscription or paid table component required to use the application.

## Migration and compatibility

Legacy schema migrations (`src/modules/migrations/legacy`, recorded by name in `public.payload_migrations`) run first, followed by the checksummed platform migrations (`pact.schema_migrations`). Never rewrite an applied migration; add an ordered migration and rehearse an upgrade. Both runners are idempotent on repeat runs.

PACT uses a reviewed-record lifecycle that may differ from a source wiki. Compare actual publication and API contracts before migration; do not assume they are interchangeable. Preserve old IDs, slugs, URLs and explicit legacy classifications when moving actual knowledge. The local synthetic restore proves database copying, not semantic reconciliation of any live source wiki.

## POC storage, September 11, 2026

POC metadata and immutable manifests use `pact.pocs` and `pact.poc_versions`. Ordered platform migration `0002` follows the unchanged checksum-protected `0001`; legacy migration `20260911_poc_grants` adds separate read/write scopes. File contents use private R2 or an isolated external local directory. The browser and CLI transfer complete ZIPs over HTTP; MCP provides metadata and workflow instructions. Five-minute signed preview capabilities are scoped to one version and recheck live account/key/board access for each asset. See [workflow](../POC-WORKFLOW.md) and [storage configuration](../R2-STORAGE.md).

## Context discovery services

The context discovery module adds shared ranked search, task briefings, bounded relationships and extractive tours. New proposal applicability is copied only when a reviewed revision is applied. PostgreSQL stores code snapshot metadata; the platform executes no imported source. Task neighbors and snapshots use live board grants. No shared cross-instance graph or vector service is introduced. See [context discovery](../CONTEXT-DISCOVERY.md) for browser/MCP workflows, limits and permissions.

## Payload removal, September 19, 2026

Payload and its coordinated packages are no longer dependencies. Their responsibilities moved into PACT modules on the tables Payload had created, so no data moved and the previous application can still read the database:

- **Accounts and sessions** (`src/modules/accounts`): PBKDF2-SHA256 password verification and hashing in the stored format, HS256 session tokens in the same `payload-token` cookie with the same key derivation, session rows in `users_sessions`, lockout after five failures for ten minutes, one-hour recovery tokens, unlock, first-administrator bootstrap and member administration with administrator-only role, scope and disablement changes. Existing password hashes, sessions and member IDs are accepted unchanged; the cutover was rehearsed with a session and key issued by the previous release authenticating against this one.
- **Credentials and telemetry** (`src/modules/credentials`): API keys, scope and section-grant rows, board allowlists, agent links and MCP usage events, read and written where identity.ts and the context services already read them. Token format, prefixes, hashes and the separate pepper are unchanged.
- **Imported wiki content** (`src/modules/legacy-content`): a field-descriptor repository over every collection and global, with the draft and version semantics existing callers relied on (draft saves stage a version only; publishing lands the staged text; every write records a version; versions can be inspected and restored). The `wiki.*` MCP tools run on it through `LegacyWikiBackend`; browser administration lives under `/admin/content` and `/admin/settings`; read-only compatibility routes serve `GET /api/<collection>` and `GET /api/globals/<slug>`. Legacy records stay read-only and legacy sources keep their protected-write rules.
- **Administration** lives in the product shell at `/admin` (members, MCP, branding and overview, imported content, versions). Old `/admin/collections/...` and `/admin/globals/...` addresses redirect; `/admin/forgot`, `/admin/reset/<token>` and `/admin/create-first-user` are PACT pages.
- **Migrations and build**: `npm run migrate` runs PACT's legacy runner and then the platform runner; there is no type generation step and no framework wrapper in `next.config.mjs`. `PACT_SESSION_SECRET` names the signing secret, with `PAYLOAD_SECRET` still accepted so existing instances keep their sessions, cursors and preview links.

Rich text stays Lexical JSON. The administration editor edits the supported node set as Markdown and converts back; documents with nodes outside that set are edited as exact JSON rather than flattened. Per-instance cutover and rollback steps are in the [cutover runbook](../PAYLOAD-CUTOVER.md).
