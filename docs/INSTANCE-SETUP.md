# Configure an independent PACT instance

PACT runs one project per deployment. Each instance uses the same application release with its own PostgreSQL database, private file storage, origin, secrets, people and settings. A clean instance does not need an existing wiki, external tracker or another project's workspace.

## Choose the starting point

| Starting point | Setup | Acceptance |
|---|---|---|
| New project | Install the platform into an empty database, bootstrap an administrator, configure members and a board | Verify login, permissions, a source/proposal review, ordinary tasks and POC transfers |
| Existing project | Establish an isolated target, inventory authorized source systems and review mappings before importing | Preserve source history, IDs and provenance; rehearse reconciliation, cutover and rollback |
| Separate second instance | Install the same release with independent data and configuration | Verify no shared users, keys, content or files; repeat migrations and rehearse a later release upgrade |

Follow the [quick start](../README.md#quick-start) for local development and [operations](OPERATIONS.md) for hosting. Do not run synthetic seed or benchmark commands on an instance holding real project knowledge.

## Configure the instance

| Setting | Where it belongs |
|---|---|
| Database and session/key secrets | DATABASE_URL, PACT_SESSION_SECRET (PAYLOAD_SECRET is still read for instances configured earlier) and API_KEY_PEPPER in server-only configuration |
| Exact browser and API origin | WIKI_PUBLIC_ORIGIN (PAYLOAD_PUBLIC_SERVER_URL remains an accepted alias) |
| Display name, short name, subtitle and description | Branding and overview on `/admin/settings` |
| The team's own agent setup guide, linked from the MCP page for every member | Agent setup guide on `/admin/settings`, or `setupGuideUrl` in the `site-settings` global |
| Members, roles, scopes and agent sponsors | `/admin/members` and scoped key management on `/admin/mcp` |
| Member handles and agent identities | Handles on `/admin/members`; agent identities, keys and optional webhooks on `/admin/mcp`; see [agent collaboration](AGENT-COLLABORATION.md) |
| Board name, timezone, statuses, custom fields and shared views | The instance's board settings and database |
| Source and review policy | Sources, reviewed records and named approver assignments in the instance |
| POC object storage | A private R2 bucket and server-only credentials unique to that environment; see [storage setup](R2-STORAGE.md) |
| Email and optional integrations | Instance-specific provider settings, mappings and scoped credentials |
| Inbound email | The switch and shared secret in server-only configuration; recipient-to-board routes, task defaults and screening on `/admin/inbound-email`; the forwarder in the mailbox. See [inbound email](INBOUND-EMAIL.md) |

Keep PACT_JOBS_ENABLED and PACT_EXTERNAL_EFFECTS_ENABLED false until their instance configuration and acceptance checks pass. Application users and designers do not receive database or object-store credentials.

An administrator can change a board's timezone in its board settings or through
`boards.configure` with `timezone`, the current `expectedSchemaVersion` and an
`idempotencyKey`. Use an IANA name such as `America/Chicago` or `UTC`. The change
affects the board's local day and week boundaries and daily digest. Task dates
keep their stored calendar values, and recurring schedules keep their own
timezones. The board's schema version increments, and activity records the old
and new settings.

The current deployment architecture isolates whole projects. Additional boards share that instance's human membership. It does not implement shared multi-organization SaaS, per-board human membership or automatic provisioning.

## Optional migration

An instance owner selects the actual source wiki, task board and authorized connection. This repository contains no assigned live endpoint, source board ID or required customer. The existing systems remain authoritative until an explicitly accepted cutover.

The supplied CSV task importer supports reviewed mappings and preserves legacy references. It is not a universal importer or an automatic final-delta synchronizer. Preserve unsupported history in a verified readable archive or implement and review an explicit conversion. See [migration operations](OPERATIONS.md#optional-knowledge-and-task-migration).

## Verify before use

Exercise login and expiry, private data/API/artifact access, scoped agent reads/writes, named-human review, task version conflicts and old/current POC downloads. Restore the database together with its referenced private objects into a separate environment with effects disabled.

Record the deployed release, schema state, owners, endpoint and recovery evidence in the instance's private operating records. Put reusable platform improvements in reviewed PRs; keep project facts and customer material out of the platform repository.

## Configure agent collaboration

Give each working agent an identity with a handle and a responsible member, then select that identity when creating its key. Give members handles so agents can address them. Agents read their inbox and the board feed through MCP; people audit every exchange on `/activity`. Enable webhook delivery only after jobs and external effects are validated. Verify one handoff end to end: assign a task to an agent, confirm its inbox entry, have it comment with an `@handle`, and confirm the member's notification and the Activity row.

## Configure context discovery

An empty instance needs no code repository or model provider. Human administrators can configure component discovery relationships in Settings. Scope/component assignments on requirements go through proposal review. Optional code snapshots require a permitted board and private prepared metadata; never put instance graphs in this reusable repository. See [context discovery](CONTEXT-DISCOVERY.md) for browser/MCP workflows, limits and permissions.
