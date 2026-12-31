import type { ComparedRecord } from "./document-comparisons";
import type { ReviewReportInput } from "@/modules/context/review-preparation";

export function preparedReferences(report: Pick<ReviewReportInput, "comparisons">): ComparedRecord[] {
    return report.comparisons.filter(item => item.outcome === "separate")
        .map(item => ({ ...item.reference, explanation: item.explanation }));
}

/** Instructions written into a preparation task on a board. Board readers may lack documentation access, so they name
 *  no decision: the agent finds it through the task's decision link, which only a documentation reader can open. */
export function boardReviewInstructions(origin: string): string {
    return `Prepare a review brief for the decision linked to this task.
Workspace: ${origin}
You need wiki:read and the documentation section to read it. Verify your authorized PACT connection belongs to this workspace before reading project data.

1. Read agents.changes, then tasks.get for this task. Its decisions list names the decision; read context.review_brief with that proposalId. Read the complete proposal, its source evidence and every related document. Pending drafts are proposals, not approved policy.
2. Explain the proposed policy in plain language and recommend keeping a separate document, amending one, merging duplicates or resolving a specific contradiction. Identify any choices a person must make.
3. Prepare corrections through context.revise only within your grants and the review policy. If you cannot revise, describe the exact correction in your recommendation.
4. Save the result with context.review_report, with expectedRevision from the fresh brief and a new idempotencyKey.
5. Comment on this task that the brief is saved, without quoting the decision, so people who cannot read documents are not shown it.

Use this local harness. PACT does not start an agent or make a hosted model API call.`;
}
/** Instructions for an already running local agent. Copying them does not start a runner. */
export function decisionReviewInstructions(origin: string, proposal: { id: string; revision: number; title: string; decision_key?: string }): string {
    return `Prepare a review brief for ${proposal.decision_key ?? "this decision"}: ${proposal.title}.
Workspace: ${origin}
Decision: ${origin}/decisions?id=${proposal.id}
Requested against revision ${proposal.revision}. Verify your authorized PACT connection belongs to this workspace before reading project data.

1. Read agents.changes, then context.review_brief with {"proposalId":"${proposal.id}"}. Read the complete proposal, its source evidence, and every related document. Pending drafts are proposals, not approved policy. Search further when the supplied shortlist misses relevant context; title overlap alone proves no conflict.
2. Explain the proposed policy in plain language. Recommend keeping a separate document, amending an existing document, merging duplicate material, or resolving a specific contradiction. Cite the relevant wording and identify any human policy choices. Do not ask the human to repeat document-by-document checks.
3. Prepare corrections through context.revise only within your grants and the existing facilitator and human review policy. Preserve provenance and history. If you cannot revise, describe the exact correction in the recommendation for the facilitator. After any edits, fetch a fresh brief.
4. Save the result with context.review_report. Send proposalId, expectedRevision from the fresh brief, summary, recommendation, humanChoices, comparisons, and a new idempotencyKey. Each comparison needs the exact reference returned in the brief, an outcome of separate, overlap, conflict, remove, or unavailable, and a substantive explanation. Include every listed document. Use remove only for an obsolete additional reference; never remove a required check. Record unresolved overlap or contradiction honestly rather than confirming a separate subject to clear a warning.
5. Return the decision link and any choices the human must make. The brief appears on the decision page. A facilitator can use a current brief with separate subjects and no outstanding choices to renew comparison evidence in one action, then the named humans review the proposal. Preparation never casts a vote or publishes policy. Discuss the recommendation and choices with the human in this agent session. If they then instruct you to approve or object, a key explicitly granted wiki:approve can use context.vote for its named sponsor against the current proposal, policy and baseline revisions. Recheck after any correction; another person's vote needs their own session or delegated credential.

Use this local harness. PACT does not start an agent or make a hosted model API call.`;
}
