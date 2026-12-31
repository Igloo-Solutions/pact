import pg from "pg";
import { createHash } from "node:crypto";
import { writeFile, readFile } from "node:fs/promises";

/** Row counts and order-independent content digests for every base table in the given schemas. Used before
 *  and after a migration or cutover to prove data was carried over unchanged, without exporting any content.
 *
 *   node scripts/fingerprint-tables.mjs --out before.json            (DATABASE_URL, schemas public,pact)
 *   node scripts/fingerprint-tables.mjs --compare before.json         (exit 1 on any difference)
 *   node scripts/fingerprint-tables.mjs --schemas public --out x.json
 *
 *  Migration bookkeeping tables (payload_migrations, pact.schema_migrations) are listed but excluded from
 *  comparison failures because a migration is expected to change them. */
const args = process.argv.slice(2);
const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const schemas = (option("--schemas") ?? "public,pact").split(",").map(value => value.trim()).filter(Boolean);
const outPath = option("--out"), comparePath = option("--compare");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const bookkeeping = new Set(["public.payload_migrations", "pact.schema_migrations", "pact.rate_limits", "pact.stream_leases", "pact.attempts"]);
const quote = value => '"' + value.replaceAll('"', '""') + '"';

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const tables = (await client.query("SELECT table_schema,table_name FROM information_schema.tables WHERE table_schema=ANY($1) AND table_type='BASE TABLE' ORDER BY table_schema,table_name", [schemas])).rows;
    const manifest = {};
    for (const { table_schema: schema, table_name: table } of tables) {
        const columns = (await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position", [schema, table])).rows.map(row => quote(row.column_name));
        const sql = `SELECT count(*)::int AS count, md5(coalesce(string_agg(h, '' ORDER BY h),'')) AS digest FROM (SELECT md5(row_to_json(r)::text) h FROM (SELECT ${columns.join(",")} FROM ${quote(schema)}.${quote(table)}) r) hashes`;
        const row = (await client.query(sql)).rows[0];
        manifest[`${schema}.${table}`] = { count: row.count, digest: row.digest, columns: columns.length };
    }
    await client.query("ROLLBACK");
    const fingerprint = createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
    const result = { capturedAt: new Date().toISOString(), database: new URL(process.env.DATABASE_URL).pathname.slice(1), schemas, fingerprint, tables: manifest };
    if (outPath) await writeFile(outPath, JSON.stringify(result, null, 2));
    if (comparePath) {
        const before = JSON.parse(await readFile(comparePath, "utf8"));
        const differences = [];
        for (const name of new Set([...Object.keys(before.tables), ...Object.keys(manifest)])) {
            const a = before.tables[name], b = manifest[name];
            if (!a) { differences.push({ table: name, change: "added", count: b.count }); continue; }
            if (!b) { differences.push({ table: name, change: "removed", count: a.count }); continue; }
            if (a.count !== b.count || a.digest !== b.digest || a.columns !== b.columns) differences.push({ table: name, change: "changed", before: { count: a.count, columns: a.columns }, after: { count: b.count, columns: b.columns }, bookkeeping: bookkeeping.has(name) });
        }
        const failing = differences.filter(entry => !(entry.change === "changed" && entry.bookkeeping) && !(entry.change === "added" && entry.count === 0));
        console.log(JSON.stringify({ compared: Object.keys(before.tables).length, differences, unchanged: differences.length === 0, acceptable: failing.length === 0 }, null, 2));
        if (failing.length) process.exitCode = 1;
    } else {
        console.log(JSON.stringify({ fingerprint, tables: Object.keys(manifest).length, rows: Object.values(manifest).reduce((sum, entry) => sum + entry.count, 0), out: outPath ?? null }));
    }
} finally {
    await client.end();
}
