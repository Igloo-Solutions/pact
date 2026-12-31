import { createHash } from "node:crypto";
import pg from "pg";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export function legacyId(collection: string, id: string | number) {
    const hex = digest(`pact:legacy-wiki:${collection}:${id}`);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
type Row = Record<string, unknown>;
export function publishedSnapshots(current: Row, versions: Row[]): Row[] {
    const snapshots: Row[] = versions.filter(row => row.version__status === "published").map(row => ({
        ...Object.fromEntries(Object.entries(row).filter(([key]) => key.startsWith("version_")).map(([key, value]) => [key.slice(8), value])),
        legacyVersionId: row.id,
        legacyVersionCapturedAt: row.created_at,
    }));
    if (current._status === "published") snapshots.push({ ...current, legacyVersionId: null });
    // Retain historical publications even if a current document is a draft. They
    // remain evidence, never an approval of the current draft.
    return snapshots.filter(row => typeof row.body_markdown === "string" && row.body_markdown.length > 0);
}

export async function importLegacyContext(connectionString: string, apply: boolean, confirm?: string) {
    const url = new URL(connectionString);
    if (apply && confirm !== url.hostname + url.pathname) throw new Error("Set MIGRATION_CONFIRM_TARGET to the exact target hostname/database");
    const db = new pg.Client({ connectionString });
    await db.connect();
    try {
        await db.query(apply ? "BEGIN ISOLATION LEVEL SERIALIZABLE" : "BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY");
        if (apply) await db.query("SELECT pg_advisory_xact_lock(73489212)");
        const corpus: { collection: string; rows: Row[]; versions: Row[] }[] = [];
        for (const collection of ["sources", "records", "wiki_pages"]) {
            corpus.push({ collection, rows: (await db.query(`SELECT * FROM public.${collection} ORDER BY id`)).rows,
                versions: (await db.query(`SELECT * FROM public._${collection}_v ORDER BY created_at,id`)).rows });
        }
        const fingerprint = digest(JSON.stringify(corpus));
        const existing = (await db.query("SELECT request_hash,result FROM pact.receipts WHERE actor='migration:legacy-wiki' AND operation='migration.import_legacy' AND key='v1'")).rows[0];
        if (existing) {
            if (existing.request_hash !== fingerprint) throw new Error("Legacy input changed after import; an explicit delta migration is required");
            await db.query("ROLLBACK");
            return { ...existing.result, replay: true };
        }
        const sources: { id: string; revision: number; title: string; body: string; provenance: Row; contentHash: string; createdAt: unknown }[] = [];
        const records: { id: string; slug: string; title: string; revisions: typeof sources }[] = [];
        for (const { collection, rows, versions } of corpus) for (const row of rows) {
            const snapshots = publishedSnapshots(row, versions.filter(version => String(version.parent_id) === String(row.id)));
            if (row._status === "published" && !row.body_markdown) throw new Error(`Published ${collection} ${row.id} has no Markdown; convert explicitly before importing`);
            const sourceId = legacyId(collection, String(row.id));
            const revisions = snapshots.map((snapshot, index) => ({
                id: sourceId, revision: index + 1, title: String(snapshot.title), body: String(snapshot.body_markdown),
                provenance: { originPath: snapshot.origin_path ?? snapshot.original_path ?? `/docs/${collection === "wiki_pages" ? "pages" : collection}/${snapshot.slug}`,
                    type: "legacy-wiki", conversionMethod: "Verbatim published Markdown imported from retained Payload records",
                    legacy: { collection, id: row.id, versionId: snapshot.legacyVersionId, slug: snapshot.slug,
                        authority: snapshot.authority ?? null, contentStatus: snapshot.content_status ?? null,
                        sourceOfRecord: snapshot.source_of_record ?? null, sourceCommit: snapshot.source_commit ?? null,
                        originalContentHash: snapshot.content_hash ?? null, promotedContentHash: snapshot.promoted_content_hash ?? null,
                        versionCapturedAt: snapshot.legacyVersionCapturedAt ?? null } },
                contentHash: digest(String(snapshot.body_markdown)), createdAt: snapshot.updated_at ?? snapshot.created_at ?? snapshot.legacyVersionCapturedAt,
            }));
            sources.push(...revisions);
            if (collection !== "sources" && row._status === "published" && row.content_status !== "archived" && revisions.length) {
                records.push({ id: legacyId(`record-${collection}`, String(row.id)), slug: `legacy-${collection.replaceAll("_", "-")}-${row.slug}`,
                    title: String(row.title), revisions });
            }
        }
        const result = { applied: apply, fingerprint, sources: new Set(sources.map(source => source.id)).size, sourceRevisions: sources.length,
            records: records.length, recordRevisions: records.reduce((count, record) => count + record.revisions.length, 0),
            classification: "legacy", approvalReceiptsCreated: 0, originalPayloadData: "retained unchanged, including drafts and all versions" };
        if (apply) {
            for (const source of sources) await db.query("INSERT INTO pact.sources(id,revision,title,body,provenance,content_hash,actor,created_at) VALUES($1,$2,$3,$4,$5,$6,'migration:legacy-wiki',$7)",
                [source.id, source.revision, source.title, source.body, JSON.stringify(source.provenance), source.contentHash, source.createdAt]);
            for (const record of records) {
                await db.query("INSERT INTO pact.records(id,slug,title,revision) VALUES($1,$2,$3,$4)", [record.id, record.slug, record.title, record.revisions.length]);
                for (const source of record.revisions) await db.query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification,receipt_id,created_at) VALUES($1,$2,$3,$4,'legacy',NULL,$5)",
                    [record.id, source.revision, source.body, JSON.stringify([{ sourceId: source.id, revision: source.revision }]), source.createdAt]);
            }
            await db.query("INSERT INTO pact.receipts(actor,operation,key,request_hash,result) VALUES('migration:legacy-wiki','migration.import_legacy','v1',$1,$2)", [fingerprint, JSON.stringify(result)]);
            await db.query("COMMIT");
        } else await db.query("ROLLBACK");
        return result;
    } finally { await db.end(); }
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/import-legacy-context.ts")) {
    if (!process.env.MIGRATION_TARGET_DATABASE_URL) throw new Error("Set MIGRATION_TARGET_DATABASE_URL explicitly");
    try { console.log(JSON.stringify(await importLegacyContext(process.env.MIGRATION_TARGET_DATABASE_URL, process.argv.includes("--apply"), process.env.MIGRATION_CONFIRM_TARGET), null, 2)); }
    catch (error) { console.error(error instanceof Error ? error.message : "Import failed"); process.exitCode = 1; }
}
