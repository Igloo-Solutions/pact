# Move an instance from the Payload-based release

The September 19, 2026 release removes Payload. Accounts, sessions, API keys, usage telemetry, the
imported wiki collections and the presentation globals stay in the same `public` tables with the same
IDs, hashes and version rows; PACT's own modules read and write them. This runbook is the per-instance
procedure for that upgrade and for rolling it back. It authorizes nothing by itself: each instance's
owner schedules the change, runs it against their own configuration, and keeps the receipts in private
operating records.

## What changes for the instance

| Area | Before | After |
|---|---|---|
| Sign-in, sessions, recovery, lockout | Generated account endpoints | PACT endpoints under `/api/users`, same request and response shapes, same cookie name and token format |
| Passwords | PBKDF2-SHA256 hashes in `users.salt`/`users.hash` | Unchanged. Nobody resets a password because of this release |
| Open browser sessions | `payload-token` cookie plus `users_sessions` row | Unchanged if the signing secret keeps its value. People stay signed in |
| API keys | `api_keys` and grant tables | Unchanged. Tokens, prefixes, hashes, pepper, expiry, revocation, sponsors, scopes, sections, boards and agent links carry over |
| Administration | `/admin` panel of the framework | `/admin` in PACT: members, MCP, GitHub, boards and branding. Old `/admin/collections/...` and `/admin/globals/...` addresses redirect |
| Imported wiki content | Framework collections, drafts, versions | No longer served. The 19 September 2026 release also removed the imported wiki: its pages, administration screens and `wiki.*` collection tools are gone. The tables keep their rows; migrate anything still wanted into documents and sources with the [legacy wiki migration](LEGACY-WIKI-MIGRATION.md) |
| Configuration | `PAYLOAD_SECRET`, `PAYLOAD_PUBLIC_SERVER_URL`, `PACT_PAYLOAD_DB_POOL_MAX` | `PACT_SESSION_SECRET`, `WIKI_PUBLIC_ORIGIN`; the old names are still read; the pool setting is obsolete |
| Migrations | Framework runner plus PACT runner | PACT runners only; history stays in `public.payload_migrations` and `pact.schema_migrations` |

Nothing in the instance database is renamed, dropped or converted by this release. Tables the framework
kept for itself (`payload_kv`, `payload_locked_documents*`, `payload_preferences*`) remain in place and
unused; their cleanup is a separate, later decision.

## Compatibility rules the release depends on

1. The session secret must keep its value. Leave `PAYLOAD_SECRET` as it is, or copy the same value into
   `PACT_SESSION_SECRET`. Rotating it signs everyone out and invalidates outstanding task cursors and POC
   preview links. It does not affect API keys, which use `API_KEY_PEPPER`.
2. `API_KEY_PEPPER` must keep its value, or every agent key stops verifying.
3. `WIKI_PUBLIC_ORIGIN` must name the exact origin. `PAYLOAD_PUBLIC_SERVER_URL` remains an accepted alias.
4. Password recovery by email still needs `SMTP_URL`, `SMTP_FROM_ADDRESS` and
   `PACT_EXTERNAL_EFFECTS_ENABLED=true`. Without them an administrator issues a one-hour recovery link
   from `/admin/members` and passes it on privately.
5. New passwords need at least 12 characters. Existing shorter passwords keep working until changed.

## Before the cutover

1. Confirm the instance runs the release immediately before this one and that `npm run migrate:status`
   shows every legacy migration applied. This release adds no legacy migration; it only changes who runs them.
2. Take the retained database backup and record the referenced POC objects. Note the deployed commit,
   the migration status output and the environment names in the instance's private records.
3. Capture a table fingerprint with outbound effects disabled:

   ```sh
   node scripts/fingerprint-tables.mjs --out before.json
   ```

   It records counts and content digests per table, not content. Keep the file with the receipts.
4. Rehearse on an isolated copy first if the instance has not been rehearsed: restore the backup to a
   separate database, run `npm run migrate`, then `node scripts/fingerprint-tables.mjs --compare before.json`.
   Only bookkeeping tables and new empty tables may differ. Sign in with a rehearsal account, open
   `/admin`, run a scoped MCP read with an existing key, and open an imported document and its versions.
   Keep `PACT_JOBS_ENABLED`, `PACT_EXTERNAL_EFFECTS_ENABLED` and `PACT_GITHUB_SYNC_ENABLED` false on the copy.

## Cutover

1. Set `PACT_SESSION_SECRET` to the current `PAYLOAD_SECRET` value (or leave the old variable in place)
   and confirm `API_KEY_PEPPER` and `WIKI_PUBLIC_ORIGIN` are set. Remove `PACT_PAYLOAD_DB_POOL_MAX`.
2. Deploy the release. The pre-deployment `npm run migrate` applies nothing new to a current instance
   and exits after confirming both histories.
3. Verify:
   - `/health` and `/ready` respond.
   - An existing member's browser session is still signed in; a fresh sign-in works; sign-out revokes.
   - `/settings`, `/admin/members`, `/admin/mcp`, `/admin/github`, `/boards` and `/admin/settings` open
     for an administrator and redirect non-administrators.
   - An existing agent key answers `tools/list` on `/mcp` and a permitted read, and a revoked or expired
     key gets 401. Usage history on `/admin/mcp` records the calls.
   - The project name and overview headline read and save under `/admin/settings`, and `wiki.get_global`
     through MCP returns the same values.
   - `node scripts/fingerprint-tables.mjs --compare before.json` reports only bookkeeping differences.
4. Record the receipts privately. Do not copy them into wiki pages.

## Writes after cutover and rollback

The schema is unchanged, so the previous release can read everything this release writes, with two
qualifications:

- Passwords changed after cutover are stored in the same format and verify in either release.
- Versions recorded after cutover are ordinary version rows; the previous release lists them.
- Members created after cutover have no rows the previous release lacks. Recovery links issued after
  cutover use the same token columns.

Rollback is therefore an application rollback: redeploy the previous release against the same database
with the same secrets. No table restore is needed for the schema. Restore from backup only if data was
damaged, and then reconcile writes made since the backup from the fingerprint comparison, the activity
log and `pact.events`. A backup alone is not a rollback plan; the reconciliation step is.

After a rollback, the framework's runner re-reads `public.payload_migrations`, finds every migration
recorded, and applies nothing. If the previous release is ever redeployed after a *later* PACT release
that adds a legacy migration, that migration's row will be unknown to the old runner; roll forward
instead of running the old runner in that case.

## Cleanup, deliberately later

Keep `payload_kv`, `payload_locked_documents`, `payload_locked_documents_rels`, `payload_preferences`
and `payload_preferences_rels` until the instance owner accepts their removal in a separate change.
Keep `PAYLOAD_SECRET` and `PAYLOAD_PUBLIC_SERVER_URL` in the environment as long as a rollback to the
previous release is being kept open; remove them afterwards.
