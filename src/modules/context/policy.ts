import { fail, type Transaction } from "../db";

type Policy = { id: string; policy_revision: number; kind: string; approvers: string[] };

/** An array of people is not authority. Match the current policy to the server-written
 * administrator event that established it, including decisions created before this guard. */
export async function requireReviewPolicy(tx: Transaction, proposal: Policy) {
    const { approvers, kind } = proposal;
    if (!approvers.length || new Set(approvers).size !== approvers.length || kind === "conflict" && approvers.length < 2) {
        fail("FORBIDDEN", "An administrator must confirm the required human deciders before agreement");
    }
    const result = await tx.query(`SELECT 1 FROM pact.context_activity
        WHERE proposal_id=$1 AND (
            (operation='context.propose' AND data->>'state'='open'
                AND data->>'policy_revision'=$2 AND data->>'kind'=$3 AND data->'approvers'=$4::jsonb)
            OR (operation='context.triage'
                AND data->'after'->>'policy_revision'=$2 AND data->'after'->>'kind'=$3 AND data->'after'->'approvers'=$4::jsonb)
            OR (operation='context.revise' AND data->'after'->>'policy_revision' IS DISTINCT FROM data->'before'->>'policy_revision'
                AND data->'after'->>'policy_revision'=$2 AND data->'after'->>'kind'=$3 AND data->'after'->'approvers'=$4::jsonb)
            OR (operation='context.update'
                AND data->'authorizedPolicy'->>'revision'=$2 AND data->'authorizedPolicy'->>'kind'=$3
                AND data->'authorizedPolicy'->'approvers'=$4::jsonb)
        ) LIMIT 1`, [proposal.id, String(proposal.policy_revision), kind, JSON.stringify(approvers)]);
    if (!result.rowCount) fail("FORBIDDEN", "An administrator must confirm who decides through triage before this decision can open, receive votes or apply");
}
