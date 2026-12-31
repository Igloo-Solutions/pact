import { event } from "../tasks/service";
import type { Transaction } from "../db";
import type { Actor } from "../identity";

/** Knowledge changing is an event, the same way work changing is.
 *
 *  Until now only task changes were enqueued, so nothing could learn that a document had published a
 *  new revision or that a decision had applied. A consumer pinning a revision had to poll to find out,
 *  and a public page once sat three days behind approved canon because nothing told it.
 *
 *  These ride the same outbox, the same signed delivery table and the same retry behaviour as task
 *  deliveries. The audience is deliberate: a record event goes to every enabled agent that holds a
 *  live key able to read records, and the consumer filters to the documents it cares about. Records
 *  are project-wide and carry no board, so there is no narrower grant to intersect with; the payload
 *  names the document and its revision and never carries body text. */

export type RecordPublished = {
    recordId: string; slug: string; title: string; revision: number;
    classification: string; receiptId: string | null; contentHash: string | null;
};
export type DecisionApplied = {
    decisionKey: string; proposalId: string; recordId: string; appliedRevision: number; applicationId: string;
};

export async function recordPublished(tx: Transaction, actor: Actor, data: RecordPublished) {
    await event(tx, actor, null, null, "record.published", data);
}

export async function decisionApplied(tx: Transaction, actor: Actor, data: DecisionApplied) {
    await event(tx, actor, null, null, "decision.applied", data);
}

/** A decision that needs someone, addressed to them.
 *
 *  Knowledge events above go to agents' webhooks. These go to people's inboxes: a draft reaches the
 *  administrators who name its deciders, a decision put up for agreement reaches each decider who has
 *  still to agree, and an objection reaches the person who has to revise the
 *  wording. A decision has no board, so the event carries no task and names its recipients itself; the
 *  outbox writes one notification each and never notifies the actor about their own act. */
export async function decisionNotice(tx: Transaction, actor: Actor, proposal: { id: string; decision_key: string; record_id: string },
    operation: "decision.drafted" | "decision.objected" | "decision.review", recipients: string[], extra: Record<string, unknown> = {}) {
    const notify = [...new Set(recipients.filter(Boolean))];
    if (!notify.length) return;
    const title = (await tx.query("SELECT title FROM pact.records WHERE id=$1", [proposal.record_id])).rows[0]?.title ?? proposal.decision_key;
    await event(tx, actor, null, null, operation, { proposalId: proposal.id, decisionKey: proposal.decision_key, title, notify, ...extra });
}

/** The people who can name a draft's deciders: active administrators. */
export async function administrators(tx: Transaction): Promise<string[]> {
    return (await tx.query("SELECT id::text AS id FROM users WHERE role='admin' AND NOT COALESCE(disabled,false) ORDER BY id")).rows.map(row => row.id as string);
}
