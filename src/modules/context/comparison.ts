import { z } from "zod";
import type { DocumentComparison, PendingComparison } from "@/lib/document-comparisons";
import { fail, type Transaction } from "../db";

export const comparedRecord = z.object({ recordId: z.string().uuid(), revision: z.number().int().nonnegative(),
    proposalId: z.string().uuid().optional(), proposalRevision: z.number().int().positive().optional(),
    explanation: z.string().trim().min(1).max(2000).optional() }).strict()
    .refine(ref => !!ref.proposalId === !!ref.proposalRevision, "A pending comparison requires both its decision ID and revision")
    .refine(ref => !ref.proposalId || ref.revision === 0, "Only an unpublished document uses a pending decision comparison");
export const comparisonReadInput = z.object({ recordId: z.string().uuid(), saved: comparedRecord.optional() }).strict()
    .refine(input => !input.saved || input.saved.recordId === input.recordId, "The saved comparison must belong to this document");

export type ComparisonMaster = { recordId: string; title: string; slug: string; revision: number; archived_at: string | null; pending: PendingComparison | null; inactive: boolean };

/** Metadata and the exact pending wording are selected consistently for browser and agent comparison checks. */
export async function comparisonMasters(tx: Transaction, { exclude, ids, activeOnly = false }: { exclude?: string; ids?: string[]; activeOnly?: boolean } = {}) {
    return (await tx.query(`SELECT * FROM (SELECT r.id AS "recordId",r.title,r.slug,r.revision,r.archived_at,
        (r.revision=0 AND p.id IS NULL
            AND NOT EXISTS (SELECT 1 FROM pact.record_revisions v WHERE v.record_id=r.id)
            AND EXISTS (SELECT 1 FROM pact.proposals pr WHERE pr.record_id=r.id)
            AND NOT EXISTS (SELECT 1 FROM pact.proposals pr WHERE pr.record_id=r.id AND pr.state NOT IN ('duplicate','dismissed','rejected'))) AS inactive,
        CASE WHEN p.id IS NOT NULL THEN jsonb_build_object('id',p.id,'decisionKey',p.decision_key,'revision',p.revision,'wordingRevision',p.wording_revision,'state',p.state) ELSE NULL END AS pending
        FROM pact.records r LEFT JOIN LATERAL (SELECT pr.id,pr.decision_key,pr.revision,pr.state,
            COALESCE((SELECT COALESCE((a.data->'after'->>'revision')::int,(a.data->>'revision')::int,(a.data->'replaced'->>'revision')::int+1,1) FROM pact.context_activity a
                WHERE a.proposal_id=pr.id AND (a.data->'after'->>'body' IS DISTINCT FROM a.data->'before'->>'body'
                    OR a.data->>'body' IS NOT NULL AND a.operation IN ('context.propose','context.update')
                    OR a.operation='context.update' AND a.data->'after' IS NULL)
                ORDER BY a.created_at DESC,a.id DESC LIMIT 1),pr.revision) AS wording_revision
            FROM pact.proposals pr WHERE r.revision=0 AND pr.record_id=r.id AND pr.base_revision=0 AND pr.state IN ('draft','open','deferred')
            ORDER BY pr.created_at DESC,pr.id LIMIT 1) p ON true
        WHERE ($1::uuid IS NULL OR r.id<>$1) AND ($2::uuid[] IS NULL OR r.id=ANY($2))) masters
        WHERE (NOT $3 OR (archived_at IS NULL AND NOT inactive))
        ORDER BY title,"recordId"`, [exclude ?? null, ids ?? null, activeOnly])).rows as ComparisonMaster[];
}

export type ComparisonRead = { comparison: DocumentComparison; currentBody: string | null; previousBody: string | null; previousUnavailable: boolean };
export async function readComparison(tx: Transaction, input: z.infer<typeof comparisonReadInput>): Promise<ComparisonRead> {
    const [master] = await comparisonMasters(tx, { ids: [input.recordId] });
    if (!master) fail("NOT_FOUND", "This document is unavailable. Recheck the decision to review or remove its saved reference.");
    const { saved } = input;
    const comparison: DocumentComparison = { recordId: master.recordId, title: master.title, currentRevision: master.revision,
        savedRevision: saved?.revision ?? null, status: master.archived_at ? "archived" : master.inactive ? "inactive" : "active", required: false,
        ...(master.pending ? { pending: master.pending } : {}) };
    // The query uses the selected identity AND revision. A concurrent change must not turn an old selection into a new confirmation.
    const currentBody = master.revision ? (await tx.query("SELECT body FROM pact.record_revisions WHERE record_id=$1 AND revision=$2", [master.recordId, master.revision])).rows[0]?.body ?? null
        : master.pending ? (await tx.query("SELECT body FROM pact.proposals WHERE id=$1 AND record_id=$2 AND revision=$3 AND state IN ('draft','open','deferred')", [master.pending.id, master.recordId, master.pending.revision])).rows[0]?.body ?? null : null;
    let previousBody: string | null = null;
    if (saved?.revision) previousBody = (await tx.query("SELECT body FROM pact.record_revisions WHERE record_id=$1 AND revision=$2", [master.recordId, saved.revision])).rows[0]?.body ?? null;
    else if (saved?.proposalId) {
        previousBody = (await tx.query(`SELECT body FROM (
            SELECT COALESCE(a.data->'after'->>'body',a.data->>'body') AS body,a.created_at FROM pact.context_activity a JOIN pact.proposals p ON p.id=a.proposal_id
                WHERE p.record_id=$1 AND p.id=$2 AND COALESCE(a.data->'after'->>'revision',a.data->>'revision')=$3
            UNION ALL SELECT a.data->'before'->>'body',a.created_at FROM pact.context_activity a JOIN pact.proposals p ON p.id=a.proposal_id
                WHERE p.record_id=$1 AND p.id=$2 AND a.data->'before'->>'revision'=$3
            ) versions WHERE body IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [master.recordId, saved.proposalId, String(saved.proposalRevision)])).rows[0]?.body ?? null;
    }
    return { comparison, currentBody, previousBody, previousUnavailable: !!saved && previousBody === null };
}
