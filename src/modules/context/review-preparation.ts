import { z } from "zod";
import { comparisonMatches } from "@/lib/document-comparisons";
import { preparedReferences } from "@/lib/decision-review";
import { comparedRecord } from "./comparison";
import type { DocumentPreflight } from "./preflight";
import type { Transaction } from "../db";

export const reviewBriefInput = z.object({ proposalId: z.string().uuid() }).strict();
export const reviewReportInput = z.object({
    proposalId: z.string().uuid(), expectedRevision: z.number().int().positive(),
    summary: z.string().trim().min(1).max(5000), recommendation: z.string().trim().min(1).max(5000),
    humanChoices: z.array(z.string().trim().min(1).max(2000)).max(20),
    comparisons: z.array(z.object({
        reference: comparedRecord,
        outcome: z.enum(["separate", "overlap", "conflict", "remove", "unavailable"]),
        explanation: z.string().trim().min(1).max(2000),
    }).strict()).max(40),
    idempotencyKey: z.string().min(1).max(200),
}).strict();
export type ReviewReportInput = z.infer<typeof reviewReportInput>;
export type ReviewReport = Omit<ReviewReportInput, "idempotencyKey" | "comparisons"> & {
    id: string; actor: string; createdAt: string; current: boolean; ready: boolean; used: boolean; staleReasons: string[];
    comparisons: (ReviewReportInput["comparisons"][number] & { title: string | null })[];
};

/** Preparation lives in the existing immutable activity history, apart from policy and human votes. */
export async function readPreparedReview(tx: Transaction, proposal: { id: string; revision: number }, preflight?: DocumentPreflight): Promise<ReviewReport | null> {
    const row = (await tx.query("SELECT id,actor,created_at,data FROM pact.context_activity WHERE proposal_id=$1 AND operation='context.review_report' ORDER BY created_at DESC,id DESC LIMIT 1", [proposal.id])).rows[0];
    if (!row) return null;
    const data = row.data as Omit<ReviewReport, "id" | "actor" | "createdAt" | "current" | "ready" | "used" | "staleReasons">;
    const used = !!(await tx.query("SELECT 1 FROM pact.context_activity WHERE proposal_id=$1 AND operation='context.revise' AND data->>'reviewReportId'=$2 AND (data->'after'->>'revision')::int=$3", [proposal.id, row.id, proposal.revision])).rowCount;
    const staleReasons: string[] = [];
    if (data.expectedRevision !== proposal.revision && !used) staleReasons.push("The proposal changed after this brief was prepared.");
    if (!preflight) staleReasons.push("This is a historical brief. Reopen the decision before preparing another review.");
    if (preflight) {
        for (const comparison of preflight.comparisons) {
            const item = data.comparisons.find(item => item.reference.recordId === comparison.recordId);
            if (!item) { staleReasons.push(`The brief does not cover ${comparison.title ?? "an unavailable reference"}.`); continue; }
            if (item.outcome === "remove" && comparison.required) { staleReasons.push(`${comparison.title ?? "A document"} now requires a comparison and cannot be removed.`); continue; }
            if (item.outcome === "remove" && !comparison.required) continue;
            if (item.outcome === "unavailable" && (comparison.status === "unavailable" || comparison.currentRevision === 0 && !comparison.pending)) continue;
            if (!comparisonMatches(comparison, item.reference)) staleReasons.push(`The wording of ${comparison.title ?? "a referenced document"} changed or became unavailable.`);
        }
        for (const item of data.comparisons) {
            if (item.outcome !== "remove" && !preflight.comparisons.some(comparison => comparison.recordId === item.reference.recordId))
                staleReasons.push(`${item.title ?? "A referenced document"} is no longer in this review. Ask the agent to update the brief.`);
        }
    }
    const current = !staleReasons.length;
    const ready = current && data.humanChoices.length === 0 && data.comparisons.every(item => ["separate", "remove"].includes(item.outcome))
        && preparedReferences(data).length <= 20 && !preflight?.findings.some(finding => finding.blocking && !finding.comparison);
    return { ...data, id: row.id, actor: row.actor, createdAt: new Date(row.created_at).toISOString(), current, ready, used, staleReasons };
}
