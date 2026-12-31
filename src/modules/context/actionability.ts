type Vote = { user_id: string; decision: string; revision: number; policy_revision: number; base_revision: number };
type Decision = { state: string; revision: number; policy_revision: number; base_revision: number; approvers: string[]; votes: Vote[] };

/** Reads supply votes in created_at, id order. Only the latest vote of each current decider counts. */
export function currentObjections<T extends Vote>(proposal: Omit<Decision, "votes"> & { votes: T[] }): T[] {
    return proposal.approvers.flatMap(user => {
        const vote = proposal.votes.filter(v => v.user_id === user && v.revision === proposal.revision
            && v.policy_revision === proposal.policy_revision && v.base_revision === proposal.base_revision).at(-1);
        return vote?.decision === "object" ? [vote] : [];
    });
}

export function needsDecision(proposal: Decision, user: string): boolean {
    if (proposal.state !== "open" || !proposal.approvers.includes(user) || currentObjections(proposal).length) return false;
    return !proposal.votes.some(v => v.user_id === user && v.revision === proposal.revision
        && v.policy_revision === proposal.policy_revision && v.base_revision === proposal.base_revision);
}

/** Shared by paginated review reads and complete totals. p is the proposal alias in both queries. */
export const currentObjectionSQL = `EXISTS (SELECT 1 FROM (
    SELECT DISTINCT ON (v.user_id) v.user_id,v.decision FROM pact.votes v
    WHERE v.proposal_id=p.id AND v.revision=p.revision AND v.policy_revision=p.policy_revision
        AND v.base_revision=p.base_revision AND p.approvers ? v.user_id
    ORDER BY v.user_id,v.created_at DESC,v.id DESC
) effective_vote WHERE effective_vote.decision='object')`;

export const awaitingDecisionSQL = (user: string) => `(p.state='open' AND p.approvers ? ${user}::text
    AND NOT (${currentObjectionSQL}) AND NOT EXISTS (SELECT 1 FROM pact.votes v
        WHERE v.proposal_id=p.id AND v.user_id=${user} AND v.revision=p.revision
        AND v.policy_revision=p.policy_revision AND v.base_revision=p.base_revision))`;
