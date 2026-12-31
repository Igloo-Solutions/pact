/** What a review decision recorded on a task event says. PACT stores who decided and what carried the decision as IDs,
 *  so a renamed member or agent reads correctly everywhere the decision is shown. */
export type ReviewRecord = {
    outcome: "approved" | "changes_requested";
    /** The member whose decision this is. For a key this is its sponsor, never anyone else. */
    byUserId: string;
    /** The key and agent that carried the member's decision, or null when the member pressed the button. */
    relayedBy: { keyId: string; agentId: string | null } | null;
    /** Who the review was with, when the deciding member stepped in for them. */
    inPlaceOf?: string | null;
    inPlaceOfOffer?: string[];
    returnedTo?: string | null;
    commentId?: string | null;
};
/** "Approved by Ada, in place of Grace, relayed by agent @ada-agent". `name` turns a member or agent ID into a label. */
export function reviewStatement(review: ReviewRecord, name: (id: string) => string): string {
    const what = review.outcome === "approved" ? "Approved" : "Changes requested";
    const instead = review.inPlaceOfOffer?.length ? ", in place of " + new Intl.ListFormat("en").format(review.inPlaceOfOffer.map(name)) : review.inPlaceOf ? `, in place of ${name(review.inPlaceOf)}` : "";
    const relay = review.relayedBy ? `, relayed by ${review.relayedBy.agentId ? `agent ${name(review.relayedBy.agentId)}` : "an agent key"}` : "";
    return `${what} by ${name(review.byUserId)}${instead}${relay}`;
}
