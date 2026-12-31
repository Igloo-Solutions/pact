"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { DocumentPreflight } from "@/modules/context/preflight";
import { api, operationKey, SaveError } from "./api";
import { DocumentComparisons, DocumentFindings, useDocumentPreflight } from "./DocumentPreflight";
import type { Proposal } from "./people";
import { comparisonMatches, type ComparedRecord } from "@/lib/document-comparisons";

/** Comparison corrections use the existing revision and human review contract without editing wording. */
export function RenewComparisons({ proposal: p, reload, onDone, onNeedsChanges }: { proposal: Proposal; reload: () => Promise<void>; onDone: () => void; onNeedsChanges: (references: ComparedRecord[]) => void }) {
    const [comparedRecords, setComparedRecords] = useState(p.document_justification?.comparedRecords ?? []);
    const [busy, setBusy] = useState(false), [error, setError] = useState("");
    const [decisionChanged, setDecisionChanged] = useState(false);
    const content = { baseRevision: p.base_revision, body: p.body, ...p.document_justification, comparedRecords };
    const review = useDocumentPreflight({ ...content, documentMode: "new", recordId: p.record_id, title: p.title }, p.preflight);
    const ready = review.result?.comparisons.every(comparison => {
        const refs = comparedRecords.filter(ref => ref.recordId === comparison.recordId);
        return (!comparison.required || refs.length > 0) && refs.every(ref => comparisonMatches(comparison, ref));
    }) && !review.result.findings.some(finding => finding.blocking && !finding.comparison);
    const save = async () => {
        setBusy(true); setError("");
        try {
            const checked = await review.check();
            if (!checked) return;
            if (!checked.allowed) { setError("Documents need another review. Review the documents identified below, confirm their current wording, or stop using obsolete additional references, then try again."); return; }
            await api("context.revise", { proposalId: p.id, expectedRevision: p.revision, ...content,
                sources: p.sources ?? [], owner: p.owner, nextAction: p.next_action, reviewOn: p.review_on,
                reason: "Renew document comparisons and remove obsolete references before human review.", idempotencyKey: operationKey() });
            await reload(); onDone();
        } catch (error) {
            const preflight = error instanceof SaveError ? (error.details as { preflight?: DocumentPreflight } | undefined)?.preflight : undefined;
            if (preflight) review.receive(preflight);
            if (error instanceof SaveError && error.code === "VERSION_CONFLICT" && !preflight) setDecisionChanged(true);
            setError(error instanceof SaveError && error.code === "VERSION_CONFLICT"
                ? preflight ? "A document changed while saving. Review its new wording below and confirm the comparison again." : "This decision changed while you were reviewing. Refresh the decision and review its documents again."
                : error instanceof Error ? error.message : "Could not renew comparisons");
        } finally { setBusy(false); }
    };
    const remaining = review.result?.comparisons.filter(comparison => {
        const refs = comparedRecords.filter(ref => ref.recordId === comparison.recordId);
        return comparison.required && !refs.length || refs.some(ref => !comparisonMatches(comparison, ref));
    }).length ?? 0;
    return <section className="document-preflight comparison-recovery" aria-label="Review related documents">
        <h3>Review related documents</h3>
        <p>Proposed subject: <strong>{p.title}</strong></p>
        {p.document_justification?.newDocumentReason && <details className="review-detail"><summary>Why this proposal is a separate subject</summary><p>{p.document_justification.newDocumentReason}</p></details>}
        <p>Review changes and confirm the subjects remain separate. If the proposed wording needs correction, choose Edit proposed wording.</p>
        <p>Saving this preparation renews human review. Everyone named must approve the corrected decision revision.</p>
        <p role="status">{remaining ? `${remaining} document${remaining === 1 ? "" : "s"} still need${remaining === 1 ? "s" : ""} review or reference removal before saving.`
            : ready ? "All required document checks are complete. Save to return this decision to human review." : "Document checks are complete, but the other proposal issues below need correction before saving."}</p>
        {error && <p role="alert">{error}</p>}
        {decisionChanged && <Button type="button" variant="outline" onClick={() => void reload()}>Refresh decision</Button>}
        {review.error && <p role="alert">{review.error}</p>}
        <fieldset disabled={busy || review.busy}>
            {review.result && <DocumentComparisons preflight={review.result} comparedRecords={comparedRecords} savedRecords={p.document_justification?.comparedRecords ?? []} attentionOnly
                onNeedsChanges={() => onNeedsChanges(comparedRecords)} onRecheck={() => void review.check()}
                onCompare={(recordId, revision, checked, reference) => setComparedRecords(previous => [...previous.filter(ref => ref.recordId !== recordId), ...(checked ? [reference ?? { recordId, revision }] : [])])} />}
            {review.result && review.result.findings.some(finding => !finding.comparison) && <div role="status"><DocumentFindings findings={review.result.findings.filter(finding => !finding.comparison)}/></div>}
            <div className="board-toolbar">
                <Button type="button" variant="outline" onClick={() => void review.check()}>Recheck documents</Button>
                <Button type="button" disabled={!ready || decisionChanged} onClick={() => void save()}>Save document review</Button>
                <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
            </div>
        </fieldset>
    </section>;
}
