import { database } from "../src/modules/db";
import { LEGACY_MIGRATIONS, appliedLegacyMigrations } from "../src/modules/migrations/legacy";

/** Report which legacy and platform migrations the configured database has applied. Read-only. */
const pool = database();
const legacy = new Map((await appliedLegacyMigrations(pool)).map(row => [row.name, row.batch]));
const platformPresent = (await pool.query("SELECT to_regclass('pact.schema_migrations') IS NOT NULL AS present")).rows[0].present;
const platform = platformPresent ? (await pool.query("SELECT version,checksum,applied_at FROM pact.schema_migrations ORDER BY version")).rows : [];
console.log(JSON.stringify({
    legacy: LEGACY_MIGRATIONS.map(name => ({ name, applied: legacy.has(name), batch: legacy.get(name) ?? null })),
    extraLegacyRows: [...legacy.keys()].filter(name => !(LEGACY_MIGRATIONS as readonly string[]).includes(name)),
    platform: platform.map(row => ({ version: row.version, checksum: String(row.checksum).slice(0, 12), appliedAt: row.applied_at })),
}, null, 2));
await pool.end();
