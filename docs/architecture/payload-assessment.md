# Payload value and removal assessment

Decision brief for removing Payload while preserving PACT's data and capabilities, written on September 19, 2026 before implementation. The removal was implemented the same day; see [platform architecture](platform.md#payload-removal-september-19-2026) for what exists now and the [cutover runbook](../PAYLOAD-CUTOVER.md) for moving an instance. The text below is retained as the analysis baseline and is not a description of current code. It was not authorization to migrate an instance.

## Recommendation

Remove Payload through a staged backend replacement. Keep Next.js, PostgreSQL, the custom product UI, PACT's operation services, MCP transport and private POC storage. Preserve the existing database layout initially where that reduces migration risk. Replace Payload's responsibilities before uninstalling its packages.

Payload still adds real value. It supplies authentication, persistence for users and credentials, legacy content management, draft/version behavior, generated collection APIs and schema tooling. Its importance to task execution and reviewed decisions is much smaller: PACT already implements those rules itself.

Adding native MCP and users areas would remove much of the visible dependence on its admin panel. It would not remove the backend dependency. Branding, account recovery, legacy content editing and legacy version history also need replacements if every existing capability must survive.

The owner's selected outcome is complete removal with data and capability preservation. For that outcome, budget **35-60 engineer-days**, roughly **7-12 working weeks for one engineer familiar with this codebase**. This includes implementation, regression work, migration rehearsal and review. It is a planning estimate, not a delivery commitment. Live data inventory, authentication compatibility and the required legacy editor coverage can change it.

## What Payload contributes

| Area | What Payload supplies | What PACT already supplies | Remaining value and removal work |
|---|---|---|---|
| Human authentication | Password authentication, sessions, cookie/token helpers, account recovery operations and login lockout | Custom login UI, disabled-account checks, CSRF controls, custom refresh/logout handling | High. Replace the complete account lifecycle, not only the users table or login form. |
| Members and profiles | User collection, role/section fields, validation, generated member endpoints and admin forms | Task member lookup, profile dialog, human/agent identity conventions | High infrastructure value; straightforward admin UI value. Preserve IDs, role changes, disablement, handles and profile data. |
| Agent credentials | Collection persistence and generated schema for keys and grants | Secret generation/hashing, sponsor restrictions, board allowlists, expiry/revocation checks and agent identity | Moderate. The difficult policy already belongs to PACT, but its storage and read paths need replacement. |
| MCP administration | Admin page wrapper and storage for usage events | MCP SDK transport, tools, client setup instructions, credential UI and agent management | Low value as an MCP framework. PACT does not rely on a Payload MCP plugin. Reuse the client component and replace its data access. |
| Legacy wiki | Collection storage, validation, relationships, publication status, draft versions and rich-text editor | Custom reading pages, Markdown rendering, search/impact logic and content restrictions | High if capabilities are preserved. Every retained editor, draft and history operation needs a supported destination. |
| Reviewed knowledge and decisions | Authentication and shared user/grant tables used by authorization | SQL records, source evidence, proposals, votes, policy, immutable revisions and application receipts | Low direct workflow value. Keep the PACT decision engine. Payload draft publication is not a substitute for human review. |
| Tasks and collaboration | Identity dependencies | Boards, fields, views, tasks, comments, history, events, notifications, recurrence, concurrency and idempotency | Low direct task value. No task-engine rewrite is needed. |
| POCs and repository integration | Identity dependencies; the Payload-named secret is reused for some signing | Whole-project archives, immutable versions, private storage, previews, repository synchronization and task delivery evidence | Low direct value. Retain these services and replace their identity/configuration dependencies. |
| Branding and overview | Two global documents and generated editing forms | Custom shell and overview presentation | Small but visible. Replace settings reads and editing controls. |
| Database and build tooling | Collection migrations, type generation, Next integration and a separate database pool | `pg` transactions, ordered platform migrations, workers and deployment scripts | Useful infrastructure that must be transferred. Removal can simplify ownership after the transition. |

The source configuration registers 17 collections and two globals. Eleven content collections enable draft versions. These counts describe configured code, not the number of populated collections or rows in an instance. See [configuration](../../src/payload.config.ts), [collections](../../src/collections/index.ts) and [users](../../src/collections/Users.ts).

## Why the custom UI does not establish independence

The principal request paths still cross Payload:

| Request | Dependency behind the UI |
|---|---|
| Sign in | `LoginScreen` posts to Payload's generated `/api/users/login`. |
| Open a private page | `currentWikiUser` calls `payload.auth`; site settings come from `findGlobal`. |
| Open boards, decisions or settings | Several clients call the generated `/api/users/me`. Their business operations use PACT services. |
| Update a profile | `ProfileDialog` patches the generated `/api/users/:id` endpoint. |
| Use an agent key | Authentication loads the key and sponsor through Payload. Transactional authorization then checks the underlying SQL tables again. |
| Open MCP administration | `/keys` redirects to `/admin/mcp`; the admin server component wraps a largely reusable custom React client. |
| Read imported wiki content | `wiki-data.ts` queries Payload collections and relationships. The shared shell also reads Payload data. |
| Run legacy wiki tools | `PayloadWikiBackend` performs collection CRUD, publication, ingestion, relationship queries and global updates. |
| Open an older workflow artifact | `/artifacts/:slug` authenticates through Payload and reads the workflow's stored HTML. |

Sources: [login](../../src/components/LoginScreen.tsx), [private access](../../src/lib/private-access.ts), [authentication](../../src/lib/authenticate.ts), [profile](../../src/components/pact/ProfileDialog.tsx), [keys redirect](../../src/app/%28wiki%29/keys/page.tsx), [MCP admin wrapper](../../src/components/admin/McpAdminView.tsx), [wiki queries](../../src/lib/wiki-data.ts), [legacy backend](../../src/mcp/payload-backend.ts), [artifact route](../../src/app/artifacts/%5Bslug%5D/route.ts).

The standalone SQL services also depend on Payload-owned table shapes. `identity.ts` reads `users`, `api_keys` and `api_keys_scopes`; context authorization reads `api_keys_section_scopes`. Session refresh/logout directly update `users_sessions`. Context discovery bridges imported evidence through `public.relations`. Replacing imports without accounting for these SQL references would leave broken behavior.

See [identity](../../src/modules/identity.ts), [context authorization](../../src/modules/context/service.ts), [discovery](../../src/modules/context/discovery.ts), [refresh](../../src/app/api/users/refresh-token/route.ts) and [logout](../../src/app/api/users/logout/route.ts).

## Value already replaced by PACT

PACT's central product behavior runs through [shared operations](../../src/modules/operations.ts), [SQL transactions](../../src/modules/db.ts), [task services](../../src/modules/tasks/service.ts) and [context services](../../src/modules/context/service.ts). These services own the behavior that makes PACT different from a generic CMS:

- Task version checks, board permissions, activity, idempotent receipts and transactional outbox writes.
- Frozen source evidence and reviewed document revisions, including attribution and provenance.
- Named human approvals, conflict policy, stale-approval invalidation and exact-once application.
- Agent identities, scoped execution, inboxes, mentions and attributable history.
- Whole-project POC check-in, private artifacts and version-specific previews.
- Repository connections and task-linked delivery evidence.

These should remain intact. Extraction work belongs around authentication, account storage, legacy content and configuration. Some shared services need dependency changes, but their business rules do not need to be reimplemented.

Legacy Payload `records` are deliberately read-only. Preserve that restriction. A new generic content editor must not become a way to bypass PACT's reviewed-record workflow.

## Capability-preserving replacement scope

### Accounts and authentication

Build native members administration for account creation, editing, disablement, roles and section scopes. Preserve display names, avatars, unique handles and the cross-user/agent handle checks. Prefer disabling accounts to deleting identities referenced by history. Preserve supported deletion semantics only after their reference behavior is inventoried.

Replace login, current-user lookup, password change/reset, lockout/unlock, session creation, renewal, single-session logout and all-session logout. The login screen's recovery link currently points to `/admin/forgot`, so a users page alone cannot close this dependency. Preserve first-admin bootstrap as well.

Use a maintained authentication implementation after a compatibility evaluation. No specific replacement library is selected by this report. Choosing a hosted identity service would introduce a separate operating dependency and does not automatically simplify identity migration for independent private deployments.

Keep PACT's authorization separate from the authentication provider. A valid session establishes identity; current database roles, disablement and grants establish permission. Existing human IDs must remain stable because assignments, actor strings, votes and sponsorship refer to them.

Inventory the exact stored password hash format before promising transparent password migration. Prove compatible verification and optional rehash-on-login, or arrange an explicit reset transition. Session continuity is a separate decision: retaining login capability does not require retaining every active session. A planned sign-in again is the simpler default, subject to rollout agreement. No user passwords should be exported into a report or repository.

### MCP and agent administration

Move [McpAdminClient](../../src/components/admin/McpAdminClient.tsx) into the product shell. Its custom UI already handles much of the work. Replace the Payload wrapper, styles as needed and the sponsor lookup at `/api/users?limit=100`. Keep native agent operations and existing MCP transport.

Replace persistence behind key creation, listing, revocation and usage reporting. Preserve token format, accepted legacy prefix, key IDs, secret hashes, pepper, expiry, sponsors, scopes, section scopes, board grants and agent associations. That permits existing clients to keep their credentials if compatibility tests pass; mass key rotation is not an inherent requirement of removing Payload.

Preserve the intersection of key grants and the sponsor's current authority. Disabled sponsors, disabled agents, expired keys and revoked keys must lose access promptly. Telemetry must not restore revoked grants or cause an otherwise valid MCP call to fail.

Update setup links, MCP resource metadata and documentation pointing at `/admin/mcp`. The replacement must also expose usage summaries and agent management, not just a token creation form.

Sources: [key routes](../../src/app/api/v1/api-keys/route.ts), [key material](../../src/lib/credentials.ts), [usage endpoint](../../src/app/api/v1/mcp-usage/route.ts), [MCP HTTP integration](../../src/lib/mcp-http.ts).

### Legacy content, editing and history

Preserving all capabilities requires explicit treatment of every collection family:

| Data family | Required destination behavior |
|---|---|
| Sections | Names, slugs, ordering, descriptions and supported administration. |
| Branding pages and workflows | Rich text, Markdown where present, metadata, drafts, publication and workflow artifacts. |
| Wiki pages and amendments | Full text, workflow links, hashes, provenance, draft versions and publication state. |
| Sources | Full source text, origin metadata, current/promoted hashes, authority flags and protected-write rules. Preserve restrictions on legacy writes. |
| Knowledge items | External IDs, question/status fields, source relationships and structured metadata. |
| Legacy records | Read-only access, original publications, relationships and retained history. No invented approvals. |
| Milestones and status updates | Structured roadmap fields, dates, progress and historical versions. |
| Agent rules and discussions | Content, metadata, permissions, publication and versions. |
| Relations | Typed endpoints and labels, including discovery links between imported evidence. |
| Change proposals | Legacy drafts, target references, impact reports, authorship and state. Keep distinct from PACT's reviewed proposals. |

Build a PACT-owned content repository behind the existing [WikiBackend interface](../../src/mcp/backend.ts). Reuse browser reading views and the MCP contract while replacing storage calls. Add native content administration for the editing and history operations that currently exist only in Payload admin.

Preserve Lexical JSON and its supported formatting. Lexical itself can remain as an editor dependency without retaining `@payloadcms/richtext-lexical`. Any conversion to Markdown needs render-level comparison for links, lists, tables and other stored nodes. Flattening rich text to plain text would violate the selected scope.

Retain published and draft versions separately. Saving a draft over a published document must not change the published result; publication must select the intended revision. Preserve timestamps, IDs, relationships, historical content and read restrictions. Provide history inspection and permitted restoration in the replacement UI. The legacy MCP history response currently directs people to Payload admin for full versions, which makes that UI capability easy to overlook.

The existing [legacy importer](../../scripts/import-legacy-context.ts) is useful but insufficient. It imports published Markdown snapshots from `sources`, `records` and `wiki_pages`. It does not replace all collection families, draft history, rich-text content, accounts, global settings or general CMS editing. Do not treat a successful importer run as proof that Payload can be deleted.

### Settings and runtime ownership

Add native editing for `site-settings` and `overview`, including overview repository metadata. Replace global reads in the shared shell. [SettingsClient](../../src/components/pact/SettingsClient.tsx) links to Payload for members, credentials and project branding.

Transfer ownership of the existing public tables, indexes, enums, child tables and version tables to PACT migrations. Keeping those tables initially is compatible with complete package removal. It avoids changing storage layout, authentication and every content reader in one release. Later schema cleanup can be a separate change.

Replace the Payload migration runner and type generator. Preserve applied migration records and checksums. Provide a clean-install baseline and an explicit upgrade path for existing instances; neither may require Payload to remain installed. Old migration source can be retained as historical evidence, but executable imports and normal build/test paths must no longer depend on it.

Remove the Next `withPayload` wrapper, admin routes/import map, generated collection route and configuration aliases only after replacements cover their callers. Inventory generated REST usage by scripts and integrations before retiring endpoints. Keep compatibility routes for callers that need them. A package dependency on GraphQL is not proof that PACT exposes a GraphQL endpoint; inspect actual routes and usage before promising or rebuilding one.

Review direct dependencies such as `graphql` and `sharp` individually. Remove only those with no remaining use, then regenerate the lockfile and inspect the installed dependency tree. Replace Payload-specific email typing while retaining the SMTP adapter and its outbound-effects guard.

`PAYLOAD_SECRET` also signs PACT task cursors and POC preview tokens. Rename it through a documented compatibility transition or retain its value under a new name. Deleting or rotating it casually would invalidate those tokens independently of login. Keep API-key pepper handling separate.

Sources: [migration runner](../../scripts/migrate.mjs), [Next configuration](../../next.config.mjs), [email](../../src/lib/email.ts), [cursor signing](../../src/modules/cursor.ts), [preview signing](../../src/modules/pocs/preview.ts).

## Costs and benefits of removal

Removal gives PACT one application-owned approach to data access, permissions and administration. It removes the need to coordinate Payload packages, collection code generation and its Next integration. It also eliminates the separate Payload database pool after all callers move to the replacement path.

There are already places where PACT works around broad collection writes. Session refresh/logout use direct SQL to avoid rewriting session arrays, and key last-used telemetry updates one column so it cannot rewrite authorization grants. These are concrete examples of a mismatch between generic collection operations and PACT's narrow transactional requirements. They do not establish that all performance or reliability problems come from Payload.

The cost is ongoing ownership of the services Payload currently supplies: account recovery, session security, content forms, validation, draft/history behavior, compatibility APIs and migration tooling. Even with an authentication library, PACT must maintain its integration and policy tests.

No hosting savings, build-time reduction or latency improvement is quantified here. Source inspection does not measure them. Before and after measurements should cover production image size, build duration, startup, memory, database connections, login, representative wiki reads and task/MCP latency under the same workload. Removing a library does not eliminate PostgreSQL, file storage, email or normal hosting costs.

## Effort and alternatives

These estimates assume one experienced engineer, reuse of the existing UI/services, no product redesign, no new SSO/MFA requirement and access to approved isolated restore fixtures. They include local implementation, tests, review and one representative upgrade rehearsal. Operator scheduling and separately authorized rollout to each instance add elapsed time. Unusual legacy content or undocumented API consumers can exceed the range.

| Outcome | Estimated effort | Fit with the selected decision |
|---|---|---|
| Native administration while retaining Payload internally | 5-9 engineer-days for MCP, members, branding and recovery coverage; complete legacy CMS UI parity would add work | Useful first milestone, but does not satisfy removal. |
| Full removal with reduced legacy editing scope | 25-45 engineer-days, with retained readable data/history and explicitly agreed feature retirements | Comparison only. Retiring capabilities is not authorized by the selected outcome. |
| Full removal with data and capability preservation | 35-60 engineer-days, roughly 7-12 working weeks | Recommended scope. |

Full-preservation estimate breakdown:

| Work package | Engineer-days |
|---|---:|
| Inventory, parity contract and replacement design | 2-4 |
| Native MCP, members, branding and account UI | 4-7 |
| Authentication/session replacement and identity compatibility | 6-10 |
| Key/grant/usage storage replacement | 2-4 |
| Legacy content repository, editor, drafts, history and API compatibility | 10-17 |
| Migration ownership, clean installation, build/configuration cleanup | 4-6 |
| Integrated regression, restored-data rehearsal, review and cutover preparation | 7-12 |
| Total | 35-60 |

These are total-scope estimates, not additive alternative projects. The native administration phase contributes to the full-removal estimate. Confidence is highest for reusing the MCP UI and lowest for legacy content parity and password migration until instance inventories are available.

## Proposed delivery sequence

1. **Define parity and inventory.** Record every collection/global, generated endpoint in use, content type, version operation, account operation and external client contract. Inspect approved isolated copies with outbound effects disabled. Inventory counts and hashes privately, including child/version tables. Confirm authentication library suitability against the actual installed schema and stored hashes.
2. **Move administration into PACT.** Deliver MCP, members, branding and recovery UI. Keep Payload underneath temporarily. This provides useful visible progress without making the eventual extraction depend on unfinished screens.
3. **Introduce PACT-owned storage contracts.** Separate account, credential, settings and legacy-content access from UI/transport. Preserve the existing public schema initially. Move callers incrementally, with one authoritative writer for each responsibility at each stage. Compare read results in isolated fixtures before switching writes.
4. **Replace authentication and content services.** Preserve principal shape and stable IDs. Implement draft/version behavior and native legacy editors. Verify browser and MCP permissions together. Keep human review rules in existing PACT services.
5. **Remove runtime and installation dependencies.** Replace migrations/types/bootstrap, package integration, generated routes and scripts. Prove both installation into an empty database and upgrade from an existing database without Payload packages. Recheck restore tooling and archived-schema access.
6. **Rehearse and prepare each cutover.** Back up database and referenced files, record a rollback boundary, freeze or reconcile final writes, compare data and exercise representative users and clients. Each instance needs an authorized promotion. Stop before destructive table cleanup; old schemas can remain until retention and rollback decisions are accepted.

Do not dual-write independently through Payload and its replacement. A schema-compatible transition can allow an application rollback, but only if the old application can read all new writes. If it cannot, rollback requires restoration plus reconciliation of writes made since cutover. A backup alone does not solve that problem.

## Acceptance criteria

- No Payload package is required by application startup, build, clean installation, migrations, workers or tests. No configured flow redirects users into the old admin panel.
- Accounts can be created, authenticated, recovered, unlocked, updated and disabled through supported PACT flows. Role changes apply immediately. Refresh/logout races cannot restore invalid sessions, and members cannot promote their own roles.
- Existing human and agent IDs, assignments, actor strings, sponsors, approval identities and history remain valid. Existing supported keys work unchanged unless an explicit rotation is part of the rollout.
- Browser and MCP authorization deny revoked/expired credentials, disabled users/agents and out-of-scope data. Administrative access never permits agents to cast human approvals or bypass reviewed publication.
- Every collection/global has a documented parity result. Published text, drafts, version history, rich text, metadata, relationships, slugs, URLs and artifacts are preserved and usable. Historical legacy publications retain their actual classification.
- Task concurrency, expected versions, idempotent replay, decision policy, notifications, recurrence, repository integration and POC operations retain their existing contracts.
- Counts and content/file hashes reconcile in the restored-data rehearsal. Representative historical revisions, drafts, links and formatting receive functional inspection as well as row comparison.
- Clean install, repeated migrations, existing-instance upgrade, database/file restore and rollback rehearsal pass in isolated environments. Outbound effects remain disabled unless specifically exercised in an authorized fixture.
- Type checking, application tests, focused auth/key/content compatibility tests, production build, browser checks and dependency/runtime scans pass on the replacement. Measure performance separately; do not substitute test counts for capability parity.

## Remaining decisions

Complete removal and capability preservation are already selected. The implementation still needs an authentication choice, a verified password migration strategy and agreement on whether active sessions may expire at cutover. The recommended default is to preserve accounts, IDs and keys while allowing a planned sign-in again.

Preserve legacy editing, history and existing URLs by default. Treat any later proposal to archive an editor, drop a content family or retire an API contract as a scope change. Use the initial inventory to distinguish user capabilities from Payload-specific UI preferences and internal bookkeeping; retain uncertain data until its disposition is agreed.

## Source and evidence notes

This report is based on repository source and architecture requirements. It is not a live database inventory, a production benchmark or a passed removal rehearsal. No private instance content or credentials were needed to establish the dependency boundaries. Actual population, client usage and migration compatibility remain to be verified.

The repository pins Payload and its coordinated packages to 3.89.0. General framework behavior was cross-checked with official documentation; the installed code and repository configuration govern implementation details:

- [Authentication operations](https://payloadcms.com/docs/authentication/operations) describes the generated account operations that must be accounted for.
- [Local API](https://payloadcms.com/docs/local-api/overview) describes collection access and access-control overrides. PACT has callers with explicit overrides, so replacement policy must be traced at the service boundary.
- [Versions](https://payloadcms.com/docs/versions/overview) describes version storage and draft behavior that require parity where configured.
- [Migrations](https://payloadcms.com/docs/database/migrations) describes adapter-managed migrations whose ownership must move to PACT.

The existing [platform architecture](platform.md), [platform plan](../planning/PACT-Platform-Upgrade-Plan.md) and [task FSD](../planning/PACT-Tasks-FSD.md) remain authoritative requirements until an implementation decision updates them. This proposal preserves independent private deployments, shared browser/MCP authorization and the separation between task work and approved context.
