import { z } from "zod";
import { applyDocumentChanges, documentChanges, inspectAmendment, subjectTitle, type ChangeFinding, type DocumentChange } from "@/lib/document-changes";
import { changeSummary } from "@/lib/text-diff";
import { inspectDocumentMetadata } from "@/lib/document-metadata";
import { fail, type Transaction } from "../db";
import { comparisonMatches, type DocumentComparison } from "@/lib/document-comparisons";
import { splitArchitecture } from "@/lib/architecture-block";
import { parseArchitecture } from "./architecture-map";
import { comparedRecord, comparisonMasters, type ComparisonMaster } from "./comparison";
export type { DocumentComparison } from "@/lib/document-comparisons";

export const documentContentFields = {
    body: z.string().min(1).max(500000).refine(value => !!value.trim(), "Body is required").optional(),
    changes: documentChanges.optional(),
    newDocumentReason: z.string().trim().min(1).max(2000).optional(),
    comparedRecords: z.array(comparedRecord).max(20).optional(),
    removalReason: z.string().trim().min(1).max(2000).optional(),
};
export const preflightInput = z.object({
    documentMode: z.enum(["amend", "new"]),
    recordId: z.string().uuid().optional(),
    baseRevision: z.number().int().nonnegative(),
    title: z.string().trim().min(1).max(500).optional(),
    ...documentContentFields,
}).strict();
type Content = z.infer<typeof preflightInput>;
export type DocumentJustification = Pick<Content, "newDocumentReason" | "comparedRecords" | "removalReason">;
type Master = { recordId: string; title: string; slug: string; revision: number; pending?: NonNullable<ComparisonMaster["pending"]> };
export type DocumentFinding = ChangeFinding & { key: string; comparison?: DocumentComparison; location?: "title" | "body"; line?: number; excerpt?: string };
export type DocumentPreflight = {
    allowed: boolean; target: Master | null; baseRevision: number; body: string;
    findings: DocumentFinding[]; relatedMasters: Master[]; comparisons: DocumentComparison[];
    diff: ReturnType<typeof changeSummary>;
};

export function documentJustification(content: DocumentJustification): DocumentJustification {
    return { ...(content.newDocumentReason ? { newDocumentReason: content.newDocumentReason } : {}),
        ...(content.comparedRecords ? { comparedRecords: content.comparedRecords } : {}),
        ...(content.removalReason ? { removalReason: content.removalReason } : {}) };
}

/** Restoring an archived master must not revive a second active copy of the same subject. */
export async function requireAvailableSubject(tx: Transaction, title: string, recordId: string): Promise<void> {
    const records = await comparisonMasters(tx, { exclude: recordId, activeOnly: true });
    const same = records.filter(record => subjectTitle(record.title) === subjectTitle(title)).map(record => ({ id: record.recordId, title: record.title, revision: record.revision }));
    if (same.length) fail("VALIDATION_ERROR", "An active master already owns this subject. Amend it instead of creating a second master.", { masters: same });
}

/** Reopening closed first wording must serialize with title changes and new masters. */
export async function requireSubjectActivation(tx: Transaction, recordId: string): Promise<void> {
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('pact.document-subjects'))");
    const record = (await tx.query("SELECT title,revision,archived_at FROM pact.records WHERE id=$1", [recordId])).rows[0];
    if (!record || record.revision || record.archived_at) return;
    await requireAvailableSubject(tx, record.title, recordId);
}


export type SubjectPreflight = Pick<DocumentPreflight, "allowed" | "findings" | "relatedMasters" | "comparisons">;

/** Shared subject safeguards for first wording and display-title corrections. */
export async function assessDocumentSubject(tx: Transaction, content: Pick<Content, "title" | "body" | "comparedRecords"> & { title: string }, excludeRecordId?: string): Promise<SubjectPreflight> {
    const findings: (ChangeFinding & { comparison?: DocumentComparison; key?: string })[] = [];
    const flag = (code: string, message: string) => findings.push({ code, message, blocking: true });
    const comparisons: DocumentComparison[] = [];
    const body = content.body ?? "";
    // Include unpublished records: baseline zero is not evidence that the subject is new.
    const records = await comparisonMasters(tx, { exclude: excludeRecordId, activeOnly: true });
    const subject = subjectTitle(content.title);
    const same = records.filter(record => subjectTitle(record.title) === subject);
    const words = subject.split(" ").filter(word => word.length >= 4);
    const overlaps = records.filter(record => words.some(word => subjectTitle(record.title).split(" ").includes(word)));
    const relatedMasters: Master[] = [...same, ...overlaps.filter(record => !same.includes(record))].slice(0, 20)
        .map(record => ({ recordId: record.recordId, title: record.title, slug: record.slug, revision: record.revision, ...(record.pending ? { pending: record.pending } : {}) }));
    if (same.length) flag("duplicate-subject", `An existing master already owns this subject: ${same.map(record => `${record.title} at revision ${record.revision}`).join(", ")}. Amend that master.`);
    const memo = /\b(?:patch|amendment|addendum|memo)\b/i.test(content.title) || /^\s*#{0,6}\s*(?:patch memo|amendment memo)\b/im.test(body);
    if (memo && relatedMasters.length) flag("sibling-amendment", "This looks like a separate amendment document for an existing subject. Send line edits to its master instead.");
    const compared = content.comparedRecords ?? [];
    const absentIds = [...new Set(compared.map(ref => ref.recordId).filter(recordId => !records.some(record => record.recordId === recordId)))];
    const absent = absentIds.length ? await comparisonMasters(tx, { ids: absentIds, exclude: excludeRecordId }) : [];
    for (const recordId of new Set([...relatedMasters.map(master => master.recordId), ...compared.map(ref => ref.recordId)])) {
        const record = records.find(record => record.recordId === recordId) ?? absent.find(record => record.recordId === recordId);
        const saved = compared.filter(ref => ref.recordId === recordId);
        const status = !record ? "unavailable" : record.archived_at ? "archived" : record.inactive ? "inactive" : "active";
        // One finding per document, including older callers that saved a reference more than once.
        const comparison: DocumentComparison = { recordId, title: record?.title ?? null,
            savedRevision: saved[0]?.revision ?? null, currentRevision: record?.revision ?? null,
            status, required: relatedMasters.some(master => master.recordId === recordId), ...(record?.pending ? { pending: record.pending } : {}),
            ...(relatedMasters.some(master => master.recordId === recordId) ? { matchedWords: words.filter(word => subjectTitle(record!.title).split(" ").includes(word)) } : {}) };
        const invalid = saved.find(ref => !comparisonMatches(comparison, ref));
        comparison.savedRevision = invalid?.revision ?? comparison.savedRevision;
        comparisons.push(comparison);
        const name = record ? `"${record.title}"` : `Unavailable document ${recordId}`;
        if (status === "inactive") {
            findings.push({ code: "inactive-comparison", key: `inactive-comparison:${recordId}`, blocking: false, comparison,
                message: `${name} has no published or pending wording and only duplicate, dismissed or rejected decisions. It no longer requires a subject comparison; its history remains available.` });
            continue;
        }
        if (invalid) {
            const message = !record ? `${name} cannot be read. Its saved comparison is revision ${invalid.revision}. Remove this obsolete reference and compare any currently required masters.`
                : record.archived_at ? `${name} is archived. Its saved comparison is revision ${invalid.revision}; its last revision is ${record.revision}. Remove this obsolete reference and compare any currently required masters.`
                : !record.revision ? record.pending
                    ? `${name} has pending wording in ${record.pending.decisionKey} at decision revision ${record.pending.revision}. Review that wording and renew the comparison; document revision 0 alone does not identify it.`
                    : `${name} has no published or pending wording to compare. Ask its facilitator or an administrator to restore readable wording before review.`
                : `${name} was compared at revision ${invalid.revision} and is now at revision ${record.revision}. Review what changed and confirm whether this decision still covers a separate subject.`;
            findings.push({ code: "stale-comparison", key: `stale-comparison:${recordId}`, message, blocking: true, comparison });
        } else if (comparison.required && !saved.length) {
            findings.push({ code: "compare-related-masters", key: `compare-related-masters:${recordId}`, blocking: true, comparison,
                message: comparison.pending ? `Review "${comparison.title}" in pending decision ${comparison.pending.decisionKey} at decision revision ${comparison.pending.revision} and compare its subject with this proposal.`
                    : `Review "${comparison.title}" at revision ${comparison.currentRevision} and compare its subject with this proposal.` });
        }
    }
    return { allowed: !findings.some(finding => finding.blocking), relatedMasters, comparisons,
        findings: findings.map(finding => ({ ...finding, key: finding.key ?? finding.code })) };
}

/** A map nobody can read takes the Architecture page and context.architecture down for everyone, and a decision made from a
 *  line diff can miss it. This is advice, so a correction to the rest of the document is never held up. */
async function inspectArchitecture(tx: Transaction, body: string, recordId?: string): Promise<ChangeFinding[]> {
    const chosen = !!recordId && !!(await tx.query("SELECT 1 FROM pact.instance_settings WHERE architecture_record_id=$1", [recordId])).rowCount;
    if (!body || !chosen && !splitArchitecture(body).some(part => "architecture" in part)) return [];
    const { problems } = parseArchitecture(body);
    return problems ? [{ code: "architecture-map", blocking: false, message: `The architecture map in this wording cannot be read. ${chosen ? "If it is applied, the Architecture page shows an error in place of the map" : "It cannot be chosen as the project's map"} until this is corrected: ${problems.join(" ")}` }] : [];
}

/** All writers and application paths use this same assessment against the current master. */
export async function assessDocument(tx: Transaction, content: Content, excludeRecordId?: string): Promise<DocumentPreflight> {
    const findings: (ChangeFinding & { comparison?: DocumentComparison; key?: string })[] = [];
    const flag = (code: string, message: string) => findings.push({ code, message, blocking: true });
    let target: Master | null = null, baseline: string | null = null, body = content.body ?? "";
    let relatedMasters: Master[] = [];
    const comparisons: DocumentComparison[] = [];
    if (content.documentMode === "amend") {
        if (!content.recordId) flag("master-required", "Choose the existing master document by recordId.");
        else {
            const record = (await tx.query(`SELECT r.id AS "recordId",r.title,r.slug,r.revision,r.archived_at,v.body
                FROM pact.records r LEFT JOIN pact.record_revisions v ON v.record_id=r.id AND v.revision=r.revision WHERE r.id=$1`, [content.recordId])).rows[0];
            if (!record) flag("master-not-found", "The master document was not found.");
            else {
                target = { recordId: record.recordId, title: record.title, slug: record.slug, revision: record.revision };
                baseline = record.body ?? "";
                if (record.archived_at) flag("archived-master", "This master is archived. Amend its replacement or restore it first.");
                if (!record.revision) flag("unpublished-master", "This document has no published baseline. Revise its pending first wording instead.");
                if (record.revision !== content.baseRevision) flag("stale-baseline", `The master is now at revision ${record.revision}. Read it and rebase the edits before review.`);
            }
        }
        if (content.body !== undefined) flag("replacement-body", "An amendment takes changes, not a replacement body. Send checked line edits against the named master and baseline.");
        if (!content.changes) flag("changes-required", "Send changes with startLine, removed and added lines from the exact baseline.");
        if (baseline !== null && content.changes && !findings.some(f => ["stale-baseline", "unpublished-master"].includes(f.code))) {
            try { body = applyDocumentChanges(baseline, content.changes); }
            catch (error) { flag("invalid-line-edits", error instanceof Error ? error.message : "Invalid line edits"); }
            if (body === baseline) flag("no-change", "These edits leave the master unchanged.");
            if (!findings.some(f => f.code === "invalid-line-edits")) findings.push(...inspectAmendment(baseline, body, content.removalReason));
        }
    } else {
        if (content.baseRevision !== 0) flag("new-baseline", "A new document starts at baseline revision 0.");
        if (!content.title) flag("title-required", "Name the distinct subject of the new document.");
        if (!content.body) flag("body-required", "Supply the first complete wording of the new document.");
        if (content.changes) flag("new-line-edits", "Line edits amend an existing master. Choose that master instead of a new document.");
        if (!content.newDocumentReason) flag("distinct-subject-required", "Explain in newDocumentReason why this is a distinct subject that no existing master should own.");
        if (content.title) {
            const subject = await assessDocumentSubject(tx, { ...content, title: content.title }, excludeRecordId);
            findings.push(...subject.findings);
            relatedMasters = subject.relatedMasters;
            comparisons.push(...subject.comparisons);
        }
    }
    findings.push(...await inspectArchitecture(tx, body, target?.recordId));
    findings.push(...inspectDocumentMetadata(content.documentMode === "amend" ? target?.title ?? content.title : content.title, body));
    return { allowed: !findings.some(finding => finding.blocking), target, baseRevision: content.baseRevision, body,
        findings: findings.map(finding => ({ ...finding, key: finding.key ?? finding.code })), relatedMasters, comparisons, diff: changeSummary(baseline, body) };
}

export function requireDocumentPreflight(preflight: SubjectPreflight): void {
    if (!preflight.allowed) fail(preflight.findings.some(finding => ["stale-baseline", "stale-comparison"].includes(finding.code)) ? "VERSION_CONFLICT" : "VALIDATION_ERROR",
        preflight.findings.filter(finding => finding.blocking).map(finding => finding.message).join(" "), { preflight });
}

export type CheckedProposal = {
    record_id: string; base_revision: number; body: string;
    document_changes?: DocumentChange[] | null; document_justification?: DocumentJustification;
};
export async function assessStoredProposal(tx: Transaction, proposal: CheckedProposal): Promise<DocumentPreflight> {
    const record = (await tx.query("SELECT title,revision FROM pact.records WHERE id=$1", [proposal.record_id])).rows[0];
    const justification = proposal.document_justification ?? {};
    const result = await assessDocument(tx, {
        documentMode: proposal.base_revision ? "amend" : "new", recordId: proposal.record_id,
        title: record?.title, baseRevision: proposal.base_revision,
        ...(proposal.base_revision ? { changes: proposal.document_changes ?? undefined } : { body: proposal.body }), ...justification,
    }, proposal.record_id);
    if (!proposal.base_revision && record?.revision !== 0) result.findings.push({ code: "stale-baseline", key: "stale-baseline", blocking: true, message: "The master now has a published revision. Rebase this decision as line edits to that revision." });
    if (proposal.base_revision && result.allowed && result.body !== proposal.body) result.findings.push({ code: "result-mismatch", key: "result-mismatch", blocking: true, message: "The stored wording differs from its line edits. Revise this decision and renew human review." });
    result.allowed = !result.findings.some(finding => finding.blocking);
    return result;
}
