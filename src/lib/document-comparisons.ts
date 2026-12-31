/** A pending first wording has its own revision even while its document is still at revision zero. */
export type PendingComparison = { id: string; decisionKey: string; revision: number; wordingRevision: number; state: string };
export type ComparedRecord = { recordId: string; revision: number; proposalId?: string; proposalRevision?: number; explanation?: string };
export type DocumentComparison = {
    recordId: string; title: string | null; savedRevision: number | null; currentRevision: number | null;
    status: "active" | "archived" | "inactive" | "unavailable"; required: boolean; pending?: PendingComparison;
    matchedWords?: string[];
};

export function comparisonReference(comparison: { recordId: string; revision: number; pending?: PendingComparison }): ComparedRecord {
    return { recordId: comparison.recordId, revision: comparison.revision,
        ...(comparison.pending ? { proposalId: comparison.pending.id, proposalRevision: comparison.pending.revision } : {}) };
}

export function comparisonMatches(comparison: DocumentComparison, reference: ComparedRecord): boolean {
    return comparison.status === "active" && reference.revision === comparison.currentRevision
        && (comparison.currentRevision !== 0 || !!comparison.pending && reference.proposalId === comparison.pending.id
            && reference.proposalRevision !== undefined && reference.proposalRevision >= comparison.pending.wordingRevision && reference.proposalRevision <= comparison.pending.revision);
}

export function comparisonLink(comparison: DocumentComparison): string {
    return comparison.pending ? `/decisions?id=${comparison.pending.id}`
        : `/knowledge?id=${comparison.recordId}${comparison.currentRevision ? `&revision=${comparison.currentRevision}` : ""}`;
}
