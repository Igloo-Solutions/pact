# PACT platform and instance plan

Version 0.3, September 11, 2026. Project-independent platform direction. This plan complements [product plan v0.5](PACT-Plan.html) and [task FSD v0.1](PACT-Tasks-FSD.md). Start from [START-HERE](../../START-HERE.md) for the current documentation.

## Platform purpose

PACT is a private workspace for agreed project knowledge, decisions, task execution and versioned design POCs. People use the browser; agents use scoped MCP operations against the same state and authorization rules.

Maintain one codebase that can be installed independently for different projects. A clean installation is the default. Migration is optional and depends on the sources an instance owner actually selects. No customer name, source database, external tracker, local workspace layout or live endpoint is a platform prerequisite.

## Instance model

Each project has its own deployment, PostgreSQL database, private file storage, domain, secrets, members, branding, board configuration and integration mappings. Shared multi-organization SaaS and automatic provisioning are outside the first release.

| Platform code | Instance configuration or database |
|---|---|
| Schemas, permissions, browser UI, MCP and review rules | Project identity, members, reviewers and actual knowledge |
| Migrations, workers, storage adapters and bounded integrations | Database, origin, secrets, storage bucket and provider mappings |
| Task field types, saved-view behavior and version checks | Board names, statuses, typed custom fields, timezone and views |
| Release and recovery procedures | Selected release, operating owners and private recovery records |

See [instance setup](../INSTANCE-SETUP.md) for clean installation, optional migration and independent reuse. Keep customer source material and operating credentials out of this repository.

## The product people will use

| Area | Everyday behavior |
|---|---|
| Current project | Current knowledge, my tasks, pending reviews and unresolved questions |
| Tasks | Editable table, shared views, typed fields, comments, history and task details |
| Knowledge | Approved record revisions with citations and visible conflict notices |
| Sources | Captured text, provenance, immutable revisions and derived-record links |
| Review | Ordinary proposals and confirmed conflicts, each with an owner and next action |
| POCs | Whole-project checkout, local editing, complete check-in and version previews |
| Changes | Applied decisions and delivery history linked to exact revisions |
| Settings | Members, roles, boards, branding, agents and enabled integrations |

One browser session serves the product and administration. A reader does not receive administrative authority. Everyday task work must be usable without an agent, a paid table entitlement or administrative UI assistance.

Task fields, filtering, saved views, keyboard behavior, archive/restore, notifications and cadence follow the task FSD. Failed saves stay visibly failed. Simultaneous edits require version reconciliation instead of silently overwriting another writer.

## Shared application and private access

The platform uses Next.js, Payload and PostgreSQL. Browser and MCP operations share application services for principal validation, permissions, input validation, concurrency and transactions. [Architecture](../architecture/platform.md) records the selected foundation and storage boundaries.

Authenticate at the data layer as well as at page navigation. Protect collection APIs, globals, server reads and artifacts. Sessions identify humans; agent keys carry current sponsor authority, explicit scopes and board grants. Disabled users and revoked credentials lose access on the next request. Agents cannot use task rights to publish requirements or cast human votes.

Keep health checks free of project data. Restrict static POC previews with sandboxing and short-lived, version-scoped access. Validate every file and transfer through private storage paths; do not give designers object-store credentials.

## Evidence and human agreement

Capture full source text with origin, revision and extraction metadata. Evidence is not automatically approved context. A person or agent proposes a bounded diff against an exact approved base revision.

An ordinary proposal needs one authorized human reviewer. A confirmed conflict needs every named required human approver, with at least two distinct people, to agree to the same resolution revision. An objection blocks application. A changed resolution, base revision or approver policy invalidates applicable approvals. Agents may propose and reconcile. A key explicitly delegated wiki:approve may record its named sponsor's approval or objection on their instruction through MCP, with current revision checks and sponsor/key/agent attribution. Only the sponsor can enable delegation; task rights and wiki:decide do not imply approval authority. Administrators have no publication bypass.

Apply an accepted change and its receipt atomically and once. Retain earlier revisions, source citations, objections and valid approval evidence. Legacy publications keep their actual provenance; never invent agreement receipts for them.

Routine task edits use task permissions. A task may begin with unreviewed evidence and does not require approved context at creation. Approved context pins identify exact revisions. A newer approved revision prompts explicit adoption rather than silently changing the task. If a related task action fails after context application, retain the pending task action and retry it without applying the decision again.

## POC editing and design handoff

Create a POC entry, work locally and check in the complete project. For an existing POC, check out a full version, edit locally and upload a complete new version from that base. Concurrent check-ins must fail visibly when the base is stale. Previous versions remain available.

Routine POC check-in needs no PR, exclusive lock or human approval. A save does not approve requirements or change the version selected in a task or reviewed record. Wiki checks are advisory. Automated designer reconciliation, Git synchronization and hosted development workspaces remain deferred.

MCP carries metadata and transfer instructions. Authenticated HTTP transfers whole bundles. PostgreSQL holds metadata and manifests; private object storage holds file bytes. Static previews do not run server processes or build scripts. See [POC workflow](../POC-WORKFLOW.md) and [R2 setup](../R2-STORAGE.md) for supported configuration and limits.

## Optional knowledge and task migration

Skip migration for a new project. For an existing project, the operator selects authorized source systems, confirms their scope and keeps them authoritative until acceptance and cutover.

1. Inventory source knowledge, revisions, relationships, publications, artifacts, users and task history. Verify source board selection through its authorized connection. A planning file or seed corpus is not an export of live data.
2. Back up and restore into an isolated environment with schedules and outbound integration effects disabled. Keep source data outside this repository.
3. Review mappings for IDs, slugs, fields, people, statuses, dates, references and legacy approval classification. Preserve stable references and unsupported history in an accepted readable archive.
4. Dry-run imports and inspect all rejections and unsupported fields. Compare counts, source/file hashes, links, history and representative browser/MCP answers. Verify retries do not duplicate records.
5. Rehearse credentials, freeze/final delta, ownership transfer and rollback. The existing CSV task importer is not a universal migration engine or automatic delta synchronizer.
6. Obtain the instance owner's acceptance and explicit cutover authorization. Reconcile later PACT writes before any rollback to source ownership; never reopen two systems for competing writes silently.

Source publication workflows may differ from PACT's reviewed-record contract. Validate compatibility instead of assuming that existing collections or accounts can be moved unchanged. Any external repository work follows that repository's instructions and deployment policy.

## Release, operations and reuse

Use scoped topic branches and reviewed PRs against the verified remote integration branch. Repository merge authorization does not imply a production deployment. Inspect CI and review integrations before claiming protection or external review enforcement.

Release a reviewed immutable revision. Each instance pins a release, tests upgrades in isolation, then promotes deliberately. Preserve migration checksums; introduce ordered migrations for schema changes. Record app/schema versions and prove compatibility before rolling an older app back onto an upgraded database.

Back up the database together with all referenced POC objects. Restore both into an isolated instance and verify hashes, IDs, revisions, approvals and access. Keep restored schedules and outbound effects disabled. Define operating owners, storage retention, alerting and recovery acceptance before shared use.

A clean second deployment must prove there are no project-specific code edits or copied project records. A later release upgrade must show that the same maintained code can serve both independently. Local clean-database tests alone do not establish hosted reuse.

## Delivery gates and current limits

| Gate | Required evidence |
|---|---|
| Clean foundation | Empty-database install, repeat migrations, configured identity and private page/API/artifact access |
| Shared context | Two people and a fresh agent retrieve the same approved record and revision |
| Reviewed change | Exact diff, human policy, objection/stale-revision handling and one application receipt |
| Task delivery | FSD T0 through T7 and AT-01 through AT-25, with explicit pending acceptance gaps |
| POC handoff | Full transfer, preview isolation, retained versions and stale-base rejection |
| Hosted pilot | Named owners, usable workflows, capacity, integration and full recovery acceptance |
| Optional migration | Reviewed source mapping, complete history, reconciled cutover and rollback evidence |
| Independent reuse | Separate hosted instance and later release upgrade from the same code |

Local implementation and synthetic verification exist. Hosted deployment, real migration, team acceptance and hosted second-instance evidence remain pending as recorded in the execution documents. No named customer, live source endpoint or approved project corpus is assigned by this plan.

Hosting, database, file storage, optional model use and maintenance have operating costs. The September 9 engineering estimates were historical planning ranges, not current commitments. Re-estimate bounded work against the selected instance's needs.

## Revision and provenance

Version 0.3 records the September 11 user direction to make the repository independent of any project. It replaces customer-specific rollout requirements with clean installation, configurable instances and optional migration. It retains the human-agreement, task and POC contracts.

[Planning provenance](SOURCE-MATERIAL.md) describes where the planning documents came from. No fictional example or historical plan becomes an approved Record through this documentation change.
