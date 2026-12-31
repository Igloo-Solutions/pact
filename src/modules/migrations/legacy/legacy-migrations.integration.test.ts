import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { LEGACY_MIGRATIONS, appliedLegacyMigrations, applyLegacyMigrations } from "./index";

const read = async (name: string) => (await readFile(new URL(`./${name}.sql`, import.meta.url), "utf8")).replace(/\r\n/g, "\n");

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("legacy schema migrations owned by PACT", () => {
    let admin: pg.Client;
    const names = ["pact_legacy_clean_", "pact_legacy_upgrade_"].map(prefix => prefix + randomUUID().replaceAll("-", ""));
    const pools: pg.Pool[] = [];
    beforeAll(async () => {
        const connection = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["127.0.0.1", "localhost"].includes(connection.hostname) || !connection.pathname.endsWith("_test")) throw new Error("Migration tests require local *_test configuration");
        connection.pathname = "/postgres";
        admin = new pg.Client({ connectionString: connection.toString() }); await admin.connect();
        for (const name of names) { await admin.query(`CREATE DATABASE "${name}"`); connection.pathname = "/" + name; pools.push(new pg.Pool({ connectionString: connection.toString(), max: 3 })); }
    }, 30000);
    afterAll(async () => { for (const pool of pools) await pool.end(); if (admin) { for (const name of names) await admin.query(`DROP DATABASE IF EXISTS "${name}"`); await admin.end(); } });

    it("installs every legacy migration into an empty database once and records the same history rows", async () => {
        const pool = pools[0];
        expect(await appliedLegacyMigrations(pool)).toEqual([]);
        const first = await applyLegacyMigrations(pool, read);
        expect(first.applied).toEqual([...LEGACY_MIGRATIONS]); expect(first.batch).toBe(1);
        expect((await appliedLegacyMigrations(pool)).map(row => row.name)).toEqual([...LEGACY_MIGRATIONS]);
        const second = await applyLegacyMigrations(pool, read);
        expect(second.applied).toEqual([]);
        expect((await pool.query("SELECT count(*)::int AS n FROM payload_migrations")).rows[0].n).toBe(LEGACY_MIGRATIONS.length);
        const columns = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name='users' ORDER BY column_name")).rows.map(row => row.column_name);
        expect(columns).toEqual(expect.arrayContaining(["disabled", "handle", "display_name", "avatar", "salt", "hash", "lock_until", "login_attempts", "reset_password_token"]));
        const scopes = (await pool.query("SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='enum_api_keys_scopes' ORDER BY enumsortorder")).rows.map(row => row.enumlabel);
        expect(scopes).toEqual(["wiki:read", "wiki:write", "wiki:publish", "wiki:reconcile", "wiki:rules", "keys:manage", "tasks:read", "tasks:write", "pocs:read", "pocs:write", "wiki:decide", "boards:manage", "wiki:approve", "email:manage"]);
    }, 60000);

    it("upgrades a database whose history stops after the initial migration, keeping the earlier rows and batches", async () => {
        const pool = pools[1];
        const initial = await pool.query(await read("20260907_141722_initial"));
        expect(initial).toBeTruthy();
        // History as the previous runner recorded it on an instance that stopped at the first release.
        await pool.query("INSERT INTO payload_migrations(name,batch) VALUES('dev',0),('20260907_141722_initial',1)");
        await pool.query("INSERT INTO users(email,role) VALUES('kept@synthetic.invalid','admin')");
        const result = await applyLegacyMigrations(pool, read);
        expect(result.applied).toEqual(LEGACY_MIGRATIONS.slice(1)); expect(result.batch).toBe(2);
        const rows = (await pool.query("SELECT name,batch::int AS batch FROM payload_migrations ORDER BY id")).rows;
        expect(rows.slice(0, 2)).toEqual([{ name: "dev", batch: 0 }, { name: "20260907_141722_initial", batch: 1 }]);
        expect(rows.slice(2).every(row => row.batch === 2)).toBe(true);
        expect((await pool.query("SELECT email,disabled FROM users")).rows).toEqual([{ email: "kept@synthetic.invalid", disabled: false }]);
        expect((await applyLegacyMigrations(pool, read)).applied).toEqual([]);
    }, 60000);
});
