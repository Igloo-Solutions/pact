import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import pg from "pg";

// This command only establishes migration history on an isolated copy. It never
// runs the initial CREATE TABLE migration against an existing wiki database.
// The snapshot describes the initial legacy schema exactly as the previous migration tooling recorded it.
const initial = "20260907_141722_initial";
const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';
type Column = { name: string; type: string; notNull: boolean; primaryKey: boolean };
type ForeignKey = { tableFrom: string; tableTo: string; columnsFrom: string[]; columnsTo: string[]; onDelete: string; onUpdate: string };
type Index = { columns: { expression: string; isExpression: boolean; asc: boolean; nulls: string }[]; isUnique: boolean; method: string };
type Snapshot = {
    tables: Record<string, { name: string; columns: Record<string, Column>; indexes: Record<string, Index>; foreignKeys: Record<string, ForeignKey> }>;
    enums: Record<string, { name: string; values: string[] }>;
};
const types: Record<string, string> = { serial: "int4", integer: "int4", varchar: "varchar", numeric: "numeric", boolean: "bool", jsonb: "jsonb", "timestamp(3) with time zone": "timestamptz" };

export async function baseline(sourceUrl: string, targetUrl: string, apply: boolean, confirmation?: string) {
    const sourceIdentity = new URL(sourceUrl), targetIdentity = new URL(targetUrl);
    const host = (url: URL) => url.hostname.replace(/-pooler(?=\.)/, "");
    if (host(sourceIdentity) === host(targetIdentity) && sourceIdentity.port === targetIdentity.port && sourceIdentity.pathname === targetIdentity.pathname) throw new Error("Source and target must be separate databases");
    if (apply && confirmation !== targetIdentity.hostname + targetIdentity.pathname) throw new Error("Set MIGRATION_CONFIRM_TARGET to the exact target hostname/database");
    const snapshot: Snapshot = JSON.parse(await readFile(new URL("../src/modules/migrations/legacy/20260907_141722_initial.snapshot.json", import.meta.url), "utf8"));
    const source = new pg.Client({ connectionString: sourceUrl });
    const target = new pg.Client({ connectionString: targetUrl });
    await source.connect();
    try {
        await target.connect();
        await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        await target.query(apply ? "BEGIN ISOLATION LEVEL REPEATABLE READ" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const columns = (await target.query("SELECT table_name,column_name,udt_name,is_nullable FROM information_schema.columns WHERE table_schema='public'")).rows;
        const enums = (await target.query("SELECT t.typname,e.enumlabel FROM pg_type t JOIN pg_enum e ON e.enumtypid=t.oid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public'")).rows;
        const indexes = (await target.query(`SELECT ci.relname AS name,ct.relname AS table_name,i.indisunique,i.indisvalid,am.amname,
            ARRAY(SELECT pg_get_indexdef(i.indexrelid,k,true) FROM generate_series(1,i.indnkeyatts) k) AS columns,
            i.indpred IS NOT NULL AS partial, i.indoption::text AS order_options
            FROM pg_index i JOIN pg_class ci ON ci.oid=i.indexrelid JOIN pg_class ct ON ct.oid=i.indrelid
            JOIN pg_am am ON am.oid=ci.relam WHERE ci.relnamespace='public'::regnamespace`)).rows;
        const primaryKeys = (await target.query(`SELECT r.relname AS table_name,
            ARRAY(SELECT attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num,ord) JOIN pg_attribute x ON x.attrelid=c.conrelid AND x.attnum=k.num ORDER BY ord) AS columns
            FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid WHERE c.contype='p' AND c.connamespace='public'::regnamespace`)).rows;
        const constraints = (await target.query(`SELECT c.conname, a.relname AS "tableFrom", b.relname AS "tableTo", c.confdeltype, c.confupdtype,
            ARRAY(SELECT attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num,ord) JOIN pg_attribute x ON x.attrelid=c.conrelid AND x.attnum=k.num ORDER BY ord) AS "columnsFrom",
            ARRAY(SELECT attname::text FROM unnest(c.confkey) WITH ORDINALITY k(num,ord) JOIN pg_attribute x ON x.attrelid=c.confrelid AND x.attnum=k.num ORDER BY ord) AS "columnsTo"
            FROM pg_constraint c JOIN pg_class a ON a.oid=c.conrelid JOIN pg_class b ON b.oid=c.confrelid WHERE c.contype='f' AND c.convalidated AND c.connamespace='public'::regnamespace AND b.relnamespace='public'::regnamespace`)).rows;
        const actions: Record<string, string> = { "no action": "a", restrict: "r", cascade: "c", "set null": "n", "set default": "d" };
        for (const table of Object.values(snapshot.tables)) {
            for (const column of Object.values(table.columns)) {
                const found = columns.find(row => row.table_name === table.name && row.column_name === column.name);
                if (!found || found.udt_name !== (types[column.type] ?? column.type) || column.notNull && found.is_nullable !== "NO") throw new Error(`Incompatible column: ${table.name}.${column.name}`);
            }
            const primary = Object.values(table.columns).filter(column => column.primaryKey).map(column => column.name);
            if (primary.length && !primaryKeys.some(key => key.table_name === table.name && JSON.stringify(key.columns) === JSON.stringify(primary))) throw new Error(`Incompatible primary key: ${table.name}`);
            for (const [name, expected] of Object.entries(table.indexes)) {
                const actual = indexes.find(index => index.name === name && index.table_name === table.name);
                const expectedColumns = expected.columns.map(column => {
                    if (column.isExpression || !column.asc || column.nulls !== "last") throw new Error(`Unsupported baseline index: ${name}`);
                    return column.expression;
                });
                if (!actual || !actual.indisvalid || actual.partial || actual.order_options.split(" ").some((option: string) => option !== "0") || actual.indisunique !== expected.isUnique || actual.amname !== expected.method ||
                    JSON.stringify(actual.columns.map((column: string) => column.replaceAll('"', ''))) !== JSON.stringify(expectedColumns)) throw new Error(`Incompatible initial index: ${name}`);
            }
            for (const [name, expected] of Object.entries(table.foreignKeys)) {
                if (!constraints.some(actual => actual.tableFrom === expected.tableFrom && actual.tableTo === expected.tableTo &&
                    JSON.stringify(actual.columnsFrom) === JSON.stringify(expected.columnsFrom) && JSON.stringify(actual.columnsTo) === JSON.stringify(expected.columnsTo) &&
                    actual.confdeltype === actions[expected.onDelete] && actual.confupdtype === actions[expected.onUpdate])) throw new Error(`Missing initial foreign key: ${name}`);
            }
        }
        for (const enumeration of Object.values(snapshot.enums)) for (const value of enumeration.values) {
            if (!enums.some(row => row.typname === enumeration.name && row.enumlabel === value)) throw new Error(`Missing enum value: ${enumeration.name}.${value}`);
        }
        const migrations = (await target.query("SELECT name,batch FROM payload_migrations ORDER BY id")).rows;
        if (apply && migrations.some(row => row.name !== "dev" && row.name !== initial)) throw new Error("Target already has later migrations; do not rebaseline it");
        const tables = (await source.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name")).rows;
        const manifest: { table: string; count: number; digest: string }[] = [];
        for (const { table_name: table } of tables) {
            if (table === "payload_migrations") continue;
            const names = (await source.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position", [table])).rows.map(row => quote(row.column_name));
            // Sort the row fingerprints, rather than IDs, so arrays and relationship
            // tables without a conventional primary key are checked too.
            const sql = `SELECT count(*)::int AS count, md5(coalesce(string_agg(h, '' ORDER BY h),'')) AS digest FROM (SELECT md5(row_to_json(r)::text) h FROM (SELECT ${names.join(",")} FROM public.${quote(table)}) r) hashes`;
            const before = (await source.query(sql)).rows[0], after = (await target.query(sql)).rows[0];
            if (before.count !== after.count || before.digest !== after.digest) throw new Error(`Source/copy mismatch: ${table}. Use a quiescent source or backup branch.`);
            manifest.push({ table, ...before });
        }
        const fingerprint = createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
        if (apply) {
            await target.query("SELECT pg_advisory_xact_lock(73489211)");
            // Preserve the historical dev marker as a batch-0 provenance row. Payload
            // prompts for destructive dev rollback only when batch=-1 remains.
            await target.query("UPDATE payload_migrations SET batch=0 WHERE name='dev' AND batch=-1");
            if (!migrations.some(row => row.name === initial)) await target.query("INSERT INTO payload_migrations(name,batch,created_at,updated_at) VALUES($1,1,now(),now())", [initial]);
        }
        await target.query("COMMIT");
        await source.query("ROLLBACK");
        return { applied: apply, initial, fingerprint, manifest };
    } finally {
        await target.end();
        await source.end();
    }
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/baseline-legacy-wiki.ts")) {
    const source = process.env.MIGRATION_SOURCE_DATABASE_URL, target = process.env.MIGRATION_TARGET_DATABASE_URL;
    if (!source || !target) throw new Error("Set MIGRATION_SOURCE_DATABASE_URL and MIGRATION_TARGET_DATABASE_URL explicitly");
    try { console.log(JSON.stringify(await baseline(source, target, process.argv.includes("--apply"), process.env.MIGRATION_CONFIRM_TARGET), null, 2)); }
    catch (error) { console.error(error instanceof Error ? error.message : "Baseline failed"); process.exitCode = 1; }
}
