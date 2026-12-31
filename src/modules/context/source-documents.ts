import type { Transaction } from "../db";

/** Resolve all source relationships in one query, including retained revisions and pending work. */
export async function sourceDocuments(tx: Transaction, ids: string[]) {
    const grouped = new Map<string, { recordId: string; slug: string; title: string; revision: number; category: string | null; archived: boolean }[]>();
    if (!ids.length) return grouped;
    const rows = (await tx.query(`WITH links AS (
        SELECT v.record_id, ref->>'sourceId' AS source_id
        FROM pact.record_revisions v CROSS JOIN LATERAL jsonb_array_elements(v.sources) ref
        WHERE ref->>'sourceId'=ANY($1::text[])
        UNION
        SELECT p.record_id, ref->>'sourceId' AS source_id
        FROM pact.proposals p CROSS JOIN LATERAL jsonb_array_elements(p.sources) ref
        WHERE p.state IN ('draft','open','deferred') AND ref->>'sourceId'=ANY($1::text[])
    ) SELECT l.source_id,r.id AS "recordId",r.slug,r.title,r.revision,r.category,
        r.archived_at IS NOT NULL AS archived FROM links l JOIN pact.records r ON r.id=l.record_id
        ORDER BY r.title,r.id`, [ids])).rows;
    for (const { source_id, ...record } of rows) {
        const entries = grouped.get(source_id) ?? [];
        entries.push(record as { recordId: string; slug: string; title: string; revision: number; category: string | null; archived: boolean });
        grouped.set(source_id, entries);
    }
    return grouped;
}
