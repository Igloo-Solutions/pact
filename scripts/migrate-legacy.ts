import { readFile } from "node:fs/promises";
import { database } from "../src/modules/db";
import { LEGACY_MIGRATIONS, applyLegacyMigrations } from "../src/modules/migrations/legacy";

/** First migration stage: the `public` schema that holds accounts, credentials, usage telemetry, the
 *  imported wiki collections and the presentation globals. Applied history stays in
 *  `public.payload_migrations`, one row per migration name, exactly as the previous runner recorded
 *  it, so an instance upgraded from the Payload-based release continues from its existing history and
 *  the earlier application could still read the table if a rollback were ever needed. */
const result = await applyLegacyMigrations(database(), async name => (await readFile(new URL(`../src/modules/migrations/legacy/${name}.sql`, import.meta.url), "utf8")).replace(/\r\n/g, "\n"));
await database().end();
console.log(JSON.stringify({ event: "migration.legacy", applied: result.applied, alreadyApplied: LEGACY_MIGRATIONS.length - result.applied.length }));
