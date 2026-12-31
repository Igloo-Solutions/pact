# Migrate a legacy wiki database

Run the maintained PACT release as an independent instance. This covers bringing a database from the earlier wiki application into PACT; moving a PACT instance from the Payload-based release to the current one is the shorter [cutover runbook](PAYLOAD-CUTOVER.md). Keep customer identity,
connection strings, inventories and backup receipts outside this repository.

## Prepare and verify the database copy

1. Inventory the deployed source revision and database. Back up its configuration
   and create a retained database snapshot. Keep the old deployment available for
   rollback until acceptance.
2. Create an isolated writable copy from that snapshot. Give the comparison process
   read-only access to the snapshot. Do not run these commands against the live wiki.
3. Set `MIGRATION_SOURCE_DATABASE_URL` to the snapshot and
   `MIGRATION_TARGET_DATABASE_URL` to its writable copy in the process environment.
4. Run `npx tsx scripts/baseline-legacy-wiki.ts`. It verifies the initial legacy schema's
   columns, enum values, indexes and foreign keys, then compares counts and complete
   row fingerprints for every original public table except migration metadata.
   Unexpected schemas or changed data fail before any writes.
5. Review the result. Set `MIGRATION_CONFIRM_TARGET` to the exact target
   `hostname/database`, then run the same command with `--apply`. It retains the old
   `dev` migration as batch 0 and records the verified initial migration. It does not
   recreate tables or erase the original migration marker.
6. Set `DATABASE_URL` to the writable copy and both `PACT_JOBS_ENABLED` and
   `PACT_EXTERNAL_EFFECTS_ENABLED` to `false`. Run `npm run migrate`; it applies the
   remaining legacy schema migrations under their original names and then the platform
   migrations. Existing migration records and ordered migrations remain authoritative. Do not edit an
   already-applied migration to accommodate a source instance.

The baseline is intentionally restricted to the known initial schema. An unrelated
content database needs its own reviewed conversion. Extra legacy columns and enum
values remain intact. Constraint names may differ if their relationships and
delete/update behavior are equivalent. A mismatch needs investigation; never bypass
it by marking an unchecked schema as migrated.

## Make retained knowledge available in PACT

Run `npx tsx scripts/import-legacy-context.ts` with the target environment above.
Review its counts and input fingerprint, then repeat with `--apply`.

The import copies published Sources, Records and wiki-page snapshots into immutable
PACT evidence. Current published, non-archived Records and wiki pages also become
PACT record revisions with classification `legacy` and no approval receipt. Stable
IDs derive from the original collection and document ID; provenance retains original
IDs, slugs, version IDs, source hashes and paths. Earlier publications remain evidence
even when a current document is a draft. Draft text never becomes a public PACT source
through this import.

All original rows, drafts, revision tables, relationships, users, credentials,
artifacts and usage history remain in the same database. PACT no longer reads or
serves the imported wiki collections: the browsing pages, the administration screens
and the `wiki.*` collection tools were removed on 19 September 2026, so what this
importer carries into documents and sources is the only copy the application shows.
Import everything you intend to keep before decommissioning the source system, and
retain the database snapshot. A source without Markdown needs an explicit conversion;
this tool does not extract PDFs or flatten arbitrary rich text.

The importer commits atomically and records one migration receipt, which is not a
human approval. Exact retries do nothing. A changed legacy corpus fails replay and
requires an explicit delta migration. All reviewed changes use `context.*`. Imported
documents carry the `legacy` classification, which records that they were carried in
as written and never re-approved through PACT review.

## Acceptance and production switch

Run application tests, build, `verify:db` and `verify:platform`. Record pre-existing
source-integrity failures separately from migration losses. Preserve the original
evidence and classify imports as legacy; never invent missing promotion timestamps,
canon IDs or human approvals merely to make a verifier pass.

Verify row hashes after schema changes using the original column projection. Exercise
login, original URLs, authenticated artifacts, scoped MCP reads, task mutations and
POC transfer/preview with private object storage. Verify unauthorized access fails.
Restore the database and its referenced POC objects together before relying on backups.

Check legacy credential formats as well as password/key hashes. Preserve a custom key
prefix with `WIKI_API_KEY_PREFIX`; PACT also accepts the default `wiki` prefix. Keys need
an active named sponsor. Replace ownerless local credentials with explicitly sponsored,
scoped keys, update the private client configuration, and record their expiry. Do not
weaken authentication to accept orphaned keys or add blanket grants to every old key.
Task and POC access requires separate scopes and explicit board IDs.

For final cutover, quiesce the source, capture a final retained snapshot, and repeat the
rehearsed procedure on a fresh production copy if the source changed. Point the PACT
instance at that verified database, switch the domain and agent endpoint, then retire
old hosting. A temporary migration copy does not require permanent staging. Keep the
old database and configuration for rollback. Reconcile any writes made in PACT before
returning ownership to the old system.

Deploy from the shared PACT repository. Instance differences belong in database and
hosting configuration. Pin each deployment to a reviewed commit and use the same
migration/verification procedure for later platform upgrades.
