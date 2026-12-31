"use client";
import { useState } from "react";
import { api } from "./api";
import { Button } from "@/components/ui/button";
import { ChangeDiff, type DiffView } from "./ChangeDiff";
import { buildDiff } from "@/lib/text-diff";
import type { DocumentPreflight } from "@/modules/context/preflight";
import { comparisonLink, comparisonMatches, comparisonReference, type ComparedRecord, type DocumentComparison } from "@/lib/document-comparisons";
import type { ComparisonRead } from "@/modules/context/comparison";
import { MarkdownDoc } from "@/components/MarkdownDoc";

export function useDocumentPreflight(input: unknown, initial?: DocumentPreflight) {
    const key = JSON.stringify(input);
    const [review, setReview] = useState<{ key: string; result: DocumentPreflight } | null>(() => initial ? { key, result: initial } : null);
    const [busy, setBusy] = useState(false), [error, setError] = useState("");
    const receive = (result: DocumentPreflight) => setReview({ key, result });
    const check = async () => {
        setBusy(true); setError("");
        try { const result = await api<DocumentPreflight>("context.preflight", input); receive(result); return result; }
        catch (error) { setError(error instanceof Error ? error.message : "Could not check the edits"); return null; }
        finally { setBusy(false); }
    };
    return { result: review?.result ?? null, current: review?.key === key, busy, error, check, receive };
}

export function DocumentFindings({ findings }: { findings: DocumentPreflight["findings"] }) {
    return <ul>{findings.map(finding => <li key={finding.key} data-finding-key={finding.key}>
        {finding.message} {finding.comparison?.status === "active" && <a href={comparisonLink(finding.comparison)} target="_blank" rel="noreferrer">{finding.comparison.pending ? "Open pending decision" : "Read current document"}</a>}
        {finding.comparison?.status === "archived" && <a href={comparisonLink(finding.comparison)} target="_blank" rel="noreferrer">Read archived document</a>}
    </li>)}</ul>;
}

type CompareAction = (recordId: string, revision: number, checked: boolean, reference?: ComparedRecord) => void;

/** Readable wording precedes a separate, explicit confirmation. Opening a link never confirms a comparison. */
export function DocumentComparisons({ preflight, comparedRecords = [], savedRecords, onCompare, attentionOnly = false, onNeedsChanges, onRecheck, purpose = "decision" }: {
    preflight: Pick<DocumentPreflight, "comparisons">; comparedRecords?: ComparedRecord[]; savedRecords?: ComparedRecord[];
    onCompare?: CompareAction; attentionOnly?: boolean; onNeedsChanges?: () => void; onRecheck?: () => void;
    purpose?: "decision" | "title";
}) {
    if (!preflight.comparisons.length) return null;
    const needsAttention = (comparison: DocumentComparison) => {
        const original = (savedRecords ?? comparedRecords).filter(ref => ref.recordId === comparison.recordId);
        return comparison.required && !original.length || original.some(ref => !comparisonMatches(comparison, ref));
    };
    const primary = attentionOnly ? preflight.comparisons.filter(needsAttention) : preflight.comparisons;
    const others = attentionOnly ? preflight.comparisons.filter(comparison => !needsAttention(comparison)) : [];
    const rows = (items: DocumentComparison[]) => <ul>{items.map(comparison => <ComparisonRow
        key={`${comparison.recordId}:${comparison.currentRevision}:${comparison.pending?.id}:${comparison.pending?.revision}`}
        comparison={comparison} refs={comparedRecords.filter(ref => ref.recordId === comparison.recordId)}
        saved={(savedRecords ?? comparedRecords).filter(ref => ref.recordId === comparison.recordId)}
        onCompare={onCompare} onNeedsChanges={onNeedsChanges} onRecheck={onRecheck} purpose={purpose} />)}</ul>;
    return <div className="document-comparisons">
        <p>{purpose === "title" ? "Read the related documents and confirm that the corrected title still identifies a separate subject. Title checks preserve existing approvals." : "Review the wording, then decide whether this proposal still covers a separate subject. This check prepares the decision for human approval."}</p>
        <p>Related documents are suggested by overlapping title words. A title match does not establish a conflict.</p>
        {rows(primary)}
        {others.length > 0 && <details className="review-detail"><summary>Already current and additional references ({others.length})</summary>{rows(others)}</details>}
    </div>;
}

function ComparisonRow({ comparison, refs, saved, onCompare, onNeedsChanges, onRecheck, purpose }: {
    comparison: DocumentComparison; refs: ComparedRecord[]; saved: ComparedRecord[];
    onCompare?: CompareAction; onNeedsChanges?: () => void; onRecheck?: () => void;
    purpose: "decision" | "title";
}) {
    const [reading, setReading] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
    const [read, setRead] = useState<ComparisonRead | null>(null), [explanation, setExplanation] = useState(refs[0]?.explanation ?? "");
    const [view, setView] = useState<DiffView>("redline");
    const name = comparison.title ?? "Unavailable document";
    const current = comparison.currentRevision;
    const confirmed = refs.length > 0 && refs.every(ref => comparisonMatches(comparison, ref));
    const original = saved.find(ref => !comparisonMatches(comparison, ref)) ?? saved[0];
    const removed = !!original && !refs.length && !comparison.required;
    const canRead = comparison.status !== "unavailable" && (!!current || !!comparison.pending);
    const load = async () => {
        setReading(true); setBusy(true); setError(""); setRead(null);
        try {
            const result = await api<ComparisonRead>("context.comparison", { recordId: comparison.recordId, ...(original ? { saved: original } : {}) });
            if (result.comparison.currentRevision !== current || result.comparison.status !== comparison.status
                || result.comparison.pending?.id !== comparison.pending?.id || result.comparison.pending?.revision !== comparison.pending?.revision) {
                setError("This document changed again. Recheck documents, then review the latest wording."); return;
            }
            if (result.currentBody === null) { setError("The wording is currently unavailable. Recheck documents or ask the facilitator to restore it."); return; }
            setRead(result);
        } catch (error) { setError(error instanceof Error ? error.message : "Could not load this document. Try reviewing it again."); }
        finally { setBusy(false); }
    };
    return <li className="comparison-document" data-comparison-id={comparison.recordId}>
        <h4>{name}</h4>
        <p>{comparison.required ? "Required subject check" : "Additional reference"}{comparison.matchedWords?.length ? `. Title words in common: ${comparison.matchedWords.join(", ")}.` : "."}</p>
        <p>{original ? `Saved comparison revision ${original.revision}. ` : "No saved comparison. "}
            {comparison.status === "unavailable" ? "The document is unavailable." : comparison.status === "archived" ? `Archived at revision ${current}.`
                : comparison.status === "inactive" ? "Only closed decisions remain, with no published or pending wording. This subject does not require a comparison."
                : comparison.pending ? `Pending decision ${comparison.pending.decisionKey}, revision ${comparison.pending.revision}. This is proposed wording, awaiting human approval.`
                : current ? `Current revision ${current}.` : "No published or pending wording is available. Ask an administrator to restore it."}</p>
        {original?.proposalRevision && <p>Previously reviewed decision revision {original.proposalRevision}.</p>}
        {confirmed && <p role="status">Comparison is current. {refs[0]?.explanation ?? "Separate subject confirmed."}</p>}
        {removed && <p role="status">Reference marked for removal. The document and its history remain unchanged.</p>}
        {!confirmed && !removed && !reading && onCompare && comparison.status === "active" && <p>Choose Review document to read the wording here. Confirmation appears after the text loads.</p>}
        <div className="board-toolbar">
            {canRead && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void load()}>{busy ? "Loading document…" : reading ? "Review document again" : "Review document"}</Button>}
            {canRead && <a href={comparisonLink(comparison)} target="_blank" rel="noreferrer">{comparison.pending ? "Open pending decision" : comparison.status === "archived" ? "Read archived document" : "Read current document"}</a>}
        </div>
        {error && <div role="alert"><p>{error}</p>{onRecheck && <Button type="button" variant="outline" size="sm" onClick={onRecheck}>Recheck documents</Button>}</div>}
        {reading && read && <div className="comparison-reading">
            <p>{read.previousBody !== null ? `Changes since the saved comparison${original?.proposalRevision ? ` of decision revision ${original.proposalRevision}` : ` at revision ${original?.revision}`}.`
                : read.previousUnavailable ? "The earlier comparison text is unavailable. Review the complete current wording below." : "Review the complete wording below."}</p>
            {read.previousBody !== null ? <ChangeDiff diff={buildDiff(read.previousBody, read.currentBody!)} after={read.currentBody!} view={view} onView={setView}
                label="Document wording for subject comparison" beforeLabel="Previously compared wording" afterLabel="Current wording" />
                : <section aria-label="Document wording for subject comparison"><MarkdownDoc markdown={read.currentBody!}/></section>}
            {onCompare && comparison.status === "active" && <>
                <p>{purpose === "title" ? "Does the corrected title identify a different subject from this document? Confirm only after reading. Reconcile overlapping or conflicting wording before renaming." : "Does this decision address a different subject from this document? Confirm only after reading. If its wording overlaps or contradicts this document, revise the decision first."}</p>
                <label>Comparison result, optional<textarea rows={2} maxLength={2000} value={explanation} onChange={event => setExplanation(event.target.value)} placeholder="Explain why the subjects remain separate, or what changed." /></label>
                <div className="board-toolbar">
                    <Button type="button" size="sm" onClick={() => { onCompare(comparison.recordId, current!, true, { ...comparisonReference({ recordId: comparison.recordId, revision: current!, pending: comparison.pending }), ...(explanation.trim() ? { explanation: explanation.trim() } : {}) }); setReading(false); }}>Confirm separate subject</Button>
                    {onNeedsChanges && <Button type="button" variant="outline" size="sm" onClick={onNeedsChanges}>Edit proposed wording</Button>}
                    <Button type="button" variant="ghost" size="sm" onClick={() => setReading(false)}>Close document</Button>
                </div>
            </>}
        </div>}
        {onCompare && !comparison.required && refs.length > 0 && <div className="comparison-removal">
            <p>{comparison.status === "active" ? `Keep this additional reference if it supports the ${purpose === "title" ? "title correction" : "proposal"}, or stop using it if it is no longer relevant.` : "This reference cannot support a current comparison. Remove the reference and review any required replacements."} Removing a reference does not delete its document.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => onCompare(comparison.recordId, original?.revision ?? 0, false)} aria-label={`Stop using reference to ${name}`}>Stop using this reference</Button>
        </div>}
        {onCompare && removed && <Button type="button" variant="ghost" size="sm" onClick={() => onCompare(comparison.recordId, original.revision, true, original)}>Undo reference removal</Button>}
        {confirmed && onCompare && <Button type="button" variant="ghost" size="sm" onClick={() => onCompare(comparison.recordId, current!, false)}>Review this comparison again</Button>}
        {!comparison.title && <details><summary>Saved technical reference</summary><p>Document {comparison.recordId}</p></details>}
    </li>;
}

export function DocumentPreflightReview({ review, baseline, comparedRecords, onCompare, removalReason, onRemovalReason }: {
    review: ReturnType<typeof useDocumentPreflight>; baseline: string | null;
    comparedRecords?: ComparedRecord[];
    onCompare?: CompareAction;
    removalReason?: string; onRemovalReason?: (reason: string) => void;
}) {
    const [view, setView] = useState<DiffView>("unified");
    return <section className="document-preflight" aria-label="Review proposed document changes" data-outline-exclude>
        <Button type="button" variant="outline" disabled={review.busy} onClick={() => void review.check()}>Review line changes</Button>
        <p role="alert">{review.error}</p>
        {review.result && <>
            {review.result.target && <p>Master: <a href={`/knowledge?id=${review.result.target.recordId}&revision=${review.result.baseRevision}`}>{review.result.target.title}</a> · baseline revision {review.result.baseRevision}</p>}
            <DocumentComparisons preflight={review.result} comparedRecords={comparedRecords} onCompare={onCompare} onRecheck={() => void review.check()} />
            {review.result.findings.length > 0 && <div role="status"><DocumentFindings findings={review.result.findings}/></div>}
            {onRemovalReason && review.result.findings.some(finding => finding.code === "large-removal") && <label>Why these removals are needed<textarea rows={3} value={removalReason ?? ""} onChange={event => onRemovalReason(event.target.value)} /></label>}
            {!review.current && <p role="status">The edits or their explanation changed. Review the line changes again before sending.</p>}
            {review.current && !review.result.findings.some(finding => ["invalid-line-edits", "stale-baseline", "master-not-found", "master-required", "replacement-body"].includes(finding.code)) && <>
                <ChangeDiff diff={buildDiff(baseline, review.result.body)} after={review.result.body} view={view} onView={setView} />
                <details className="review-detail"><summary>Complete resulting document</summary><MarkdownDoc markdown={review.result.body}/></details>
            </>}
        </>}
    </section>;
}
