import type { Pool } from "pg";

/** Ordered legacy schema migrations. Names match the rows already present in `payload_migrations` on
 *  instances installed before the Payload removal. Add a new SQL file and append its name here; never
 *  edit a file once a release has applied it. */
export const LEGACY_MIGRATIONS = [
    "20260907_141722_initial",
    "20260909_private_access",
    "20260909_task_grants",
    "20260911_poc_grants",
    "20260916_agent_identity",
    "20260916_user_profile",
    "20260918_decide_grant",
    "20260923_board_grants",
    "20261010_approval_grant",
    "20261030_email_grant",
] as const;
export type LegacyMigrationName = (typeof LEGACY_MIGRATIONS)[number];

const MIGRATION_TABLE = `CREATE TABLE IF NOT EXISTS public.payload_migrations (
    id serial PRIMARY KEY NOT NULL, name varchar, batch numeric,
    updated_at timestamp(3) with time zone DEFAULT now() NOT NULL, created_at timestamp(3) with time zone DEFAULT now() NOT NULL)`;

export async function appliedLegacyMigrations(pool: Pool): Promise<{ name: string; batch: number }[]> {
    const exists = (await pool.query("SELECT to_regclass('public.payload_migrations') IS NOT NULL AS present")).rows[0].present;
    if (!exists) return [];
    return (await pool.query("SELECT name,batch::int AS batch FROM public.payload_migrations WHERE name IS NOT NULL ORDER BY id")).rows;
}

/** Apply every legacy migration not yet recorded, each in its own transaction, under one advisory lock so
 *  two deploys cannot race. Enum additions (`ALTER TYPE ... ADD VALUE`) must not share a transaction with
 *  statements that use the new value, which is why the files are applied one at a time. */
export async function applyLegacyMigrations(pool: Pool, read: (name: LegacyMigrationName) => Promise<string>): Promise<{ applied: string[]; batch: number | null }> {
    const lock = await pool.connect();
    try {
        await lock.query("SELECT pg_advisory_lock(73489209)");
        const applied = new Set((await appliedLegacyMigrations(pool)).map(row => row.name));
        const pending = LEGACY_MIGRATIONS.filter(name => !applied.has(name));
        if (!pending.length) return { applied: [], batch: null };
        const batch = applied.size ? Number((await pool.query("SELECT COALESCE(max(batch),0)::int AS batch FROM public.payload_migrations")).rows[0].batch) + 1 : 1;
        for (const name of pending) {
            const sql = await read(name);
            const client = await pool.connect();
            try {
                await client.query("BEGIN");
                await client.query(sql);
                await client.query(MIGRATION_TABLE);
                await client.query("INSERT INTO public.payload_migrations(name,batch,created_at,updated_at) VALUES($1,$2,now(),now())", [name, batch]);
                await client.query("COMMIT");
            } catch (error) {
                await client.query("ROLLBACK").catch(() => undefined);
                throw new Error(`Legacy migration ${name} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
            } finally { client.release(); }
        }
        return { applied: [...pending], batch };
    } finally {
        await lock.query("SELECT pg_advisory_unlock(73489209)").catch(() => undefined);
        lock.release();
    }
}
