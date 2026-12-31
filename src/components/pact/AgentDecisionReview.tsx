"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { MarkdownDoc } from "@/components/MarkdownDoc";
import { decisionReviewInstructions, preparedReferences } from "@/lib/decision-review";
import { actorName, type People, type Proposal } from "./people";
import { api, operationKey } from "./api";
import { PrepareDecisionReview } from "./PrepareDecisionReview";
import type { ComparedRecord } from "@/lib/document-comparisons";

const outcomes = { separate: "Keep separate", overlap: "Revise or combine", conflict: "Resolve contradiction", remove: "Drop obsolete reference", unavailable: "Missing evidence" };

export function AgentDecisionReview({ proposal: p, people, canRevise, reload, onNeedsChanges }: {
    proposal: Proposal; people: People; canRevise: boolean; reload: () => Promise<void>; onNeedsChanges: (references: ComparedRecord[]) => void;
}) {
    const [handoff, setHandoff] = useState(""), [message, setMessage] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
    const report = p.prepared_review;
    const blocked = p.preflight?.allowed === false;
    const pending = ["draft", "open"].includes(p.state);
    const copy = async () => {
        const instructions = decisionReviewInstructions(window.location.origin, p);
        setHandoff(instructions); setMessage("");
        try { await navigator.clipboard.writeText(instructions); setMessage("Request copied. Paste it into your local agent session. Discuss the saved brief and your decision with the agent."); }
        catch { setMessage("Select and copy the request below, then paste it into your local agent session."); }
    };
    const useReport = async () => {
        if (!report?.ready || report.used) return;
        setBusy(true); setError("");
        try {
            await api("context.revise", { proposalId: p.id, expectedRevision: p.revision, reviewReportId: report.id, baseRevision: p.base_revision,
                ...(p.base_revision ? { changes: p.document_changes } : { body: p.body }), ...p.document_justification,
                comparedRecords: preparedReferences(report), sources: p.sources ?? [], applicability: p.applicability, owner: p.owner,
                nextAction: p.next_action, reviewOn: p.review_on, reason: "Use the prepared review brief to renew document comparison evidence.", idempotencyKey: operationKey() });
            await reload();
        } catch (error) { setError(error instanceof Error ? error.message : "Could not save the prepared review. Refresh the decision and try again."); }
        finally { setBusy(false); }
    };
    return <section className="agent-decision-review" aria-label="Agent review brief">
        <h3>{report ? "Review brief" : "Ask your agent to prepare this review"}</h3>
        {!report && <p>Have your agent read the proposal and related documents, summarize what matters, and recommend how to reconcile any overlap. Discuss its recommendation and the choices that need your judgment in your agent session or here. A key with decision approval enabled can record your approval or objection through MCP.</p>}
        {report && <div className="agent-review-report">
            <p className="agent-review-attribution">Prepared by {actorName(people, report.actor)}. {report.used && report.current ? "Preparation saved. Review the proposed wording below and record your decision." : report.current ? "Based on the current proposal and related wording." : "Needs an updated brief."}</p>
            {!report.current && <div role="status"><ul>{report.staleReasons.map(reason => <li key={reason}>{reason}</li>)}</ul></div>}
            <MarkdownDoc markdown={report.summary}/>
            <h4>Recommended next step</h4>
            <MarkdownDoc markdown={report.recommendation}/>
            {report.humanChoices.length > 0 && <div className="agent-review-choices"><h4>Choices for you</h4><ul>{report.humanChoices.map((choice, index) => <li key={index}>{choice}</li>)}</ul></div>}
            {report.current && !report.ready && !report.humanChoices.length && <p role="status">The brief identifies corrections or missing evidence. Have the agent prepare those corrections before approval.</p>}
            <details className="review-detail"><summary>Document findings and evidence</summary>
                <ul className="agent-review-findings">{report.comparisons.map(item => <li key={item.reference.recordId}>
                    <h4>{item.title ?? "Unavailable reference"}</h4><p>{outcomes[item.outcome]}</p><p>{item.explanation}</p>
                    {item.title && <a href={item.reference.proposalId ? `/decisions?id=${item.reference.proposalId}` : `/knowledge?id=${item.reference.recordId}&revision=${item.reference.revision}`} target="_blank" rel="noreferrer">Read referenced wording</a>}
                </li>)}</ul>
            </details>
            {canRevise && report.current && <div className="board-toolbar">
                {report.ready && !report.used && blocked && <Button disabled={busy} onClick={() => void useReport()}>Use prepared review</Button>}
                {!report.ready && <Button variant="outline" onClick={() => onNeedsChanges(preparedReferences(report))}>Edit proposed wording</Button>}
            </div>}
            {canRevise && report.ready && !report.used && blocked && <p>Using this brief saves all prepared document comparisons together. Everyone named reviews the resulting decision revision. This does not approve or publish the policy.</p>}
        </div>}
        {pending && <>
            <div className="board-toolbar"><Button variant={report ? "outline" : "default"} onClick={() => void copy()}>{report ? "Ask agent to update brief" : "Copy agent instructions"}</Button>
                <Button variant="ghost" onClick={() => void reload()}>Refresh brief</Button></div>
            <p className="agent-review-help">Paste the request into your local harness, or assign the work below. The agent saves its brief back to this decision.</p>
            {message && <p role="status">{message}</p>}
            {handoff && <details className="review-detail" open><summary>Request for your agent</summary><label>Agent instructions<textarea readOnly rows={8} value={handoff} onFocus={event => event.currentTarget.select()}/></label></details>}
            <PrepareDecisionReview proposal={p} people={people} reload={reload} canRequest={canRevise}/>
        </>}
        {error && <p role="alert">{error}</p>}
    </section>;
}
