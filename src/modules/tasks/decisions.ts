import { z } from "zod";
import { fail, type Transaction } from "../db";
import { actorId, type Actor } from "../identity";
import { publicOrigin } from "@/lib/env";

/** A task waits on a decision. The link is a row, so both sides can be read and filtered: a decision lists the
 *  work it holds up, and a task says what it is blocked by. `blocking` is the difference between "this cannot
 *  move until that is agreed" and "read that before finishing this" — a linked task may still be workable. */
export const decisionRef=z.object({decision:z.string().trim().min(1).max(200),blocking:z.boolean().default(true)}).strict();
export const decisionRefs=z.array(decisionRef).max(50);
export type DecisionRef=z.infer<typeof decisionRef>;
export type TaskDecision={proposalId:string;decisionKey:string;blocking:boolean;title:string;recordId:string;kind:string;state:string;open:boolean;nextAction:string;approvers:string[];objections:DecisionObjection[]};
/** A named decider objecting to the wording as it stands. The decision is still open, but the next move is its
 *  owner's, not the deciders': a task waiting on it is waiting on a revision, and says so. */
export type DecisionObjection={userId:string;reason:string;at:string};
/** A decision stops holding work when it is agreed and applied, or closed without applying. */
export const OPEN_STATES=["draft","open","deferred"];
// A decision key carries the project's prefix, so match the DECI-n tail rather than the whole string.
// A bare DECI-7 still resolves, which keeps links written before the prefix existed working.
const KEY=/^[A-Z0-9]*DECI-(\d+)$/i;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What a caller wrote for a decision: its key, its ID, or the address of the page they were reading. */
export async function resolveDecision(tx:Transaction,written:string):Promise<{id:string;decision_key:string}> {
    const text=written.trim();
    const fromUrl=/[?&]id=([0-9a-f-]{36})/i.exec(text)?.[1] ?? /\/decisions\/([0-9a-f-]{36})/i.exec(text)?.[1];
    const candidate=fromUrl ?? (text.startsWith("change:") ? text.slice(7) : text);
    const row=KEY.test(candidate)
        ? (await tx.query("SELECT id,decision_key FROM pact.proposals WHERE upper(decision_key)=upper($1) OR decision_number=$2",[candidate,Number(KEY.exec(candidate)![1])])).rows[0]
        : UUID.test(candidate) ? (await tx.query("SELECT id,decision_key FROM pact.proposals WHERE id=$1",[candidate])).rows[0] : undefined;
    if(!row)fail("VALIDATION_ERROR",`No decision matches ${written}. Name it by its key, the one ending DECI-7, or by its ID.`);
    return row;
}
/** The decisions linked to a set of tasks, in one query rather than one per task. */
export async function decisionsFor(tx:Transaction,taskIds:string[]):Promise<Map<string,TaskDecision[]>> {
    const byTask=new Map<string,TaskDecision[]>();
    if(!taskIds.length)return byTask;
    const rows=(await tx.query(`SELECT d.task_id,d.blocking,p.id AS "proposalId",p.decision_key AS "decisionKey",p.record_id AS "recordId",p.kind,p.state,p.next_action AS "nextAction",p.approvers,r.title,
        CASE WHEN p.state='open' THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('userId',v.user_id,'reason',v.reason,'at',v.created_at) ORDER BY v.created_at)
            FROM (SELECT DISTINCT ON(user_id) * FROM pact.votes v WHERE v.proposal_id=p.id AND v.revision=p.revision AND v.policy_revision=p.policy_revision AND v.base_revision=p.base_revision ORDER BY user_id,created_at DESC,id DESC) v
            WHERE v.decision='object'),'[]'::jsonb) ELSE '[]'::jsonb END AS objections
        FROM pact.task_decisions d JOIN pact.proposals p ON p.id=d.proposal_id JOIN pact.records r ON r.id=p.record_id
        WHERE d.task_id=ANY($1::uuid[]) ORDER BY p.decision_number`,[taskIds])).rows;
    for(const {task_id,...row} of rows)byTask.set(task_id,[...byTask.get(task_id)??[],{...row,open:OPEN_STATES.includes(row.state)}]);
    return byTask;
}
export async function decisionsForTask(tx:Transaction,taskId:string):Promise<TaskDecision[]> {
    return (await decisionsFor(tx,[taskId])).get(taskId)??[];
}
/** The change: entries an older caller still writes into externalLinks. They keep working: the server reads them
 *  as decision links and keeps writing them back, so nothing that reads externalLinks today breaks. */
export function refsFromLinks(links:{externalId?:string}[]|undefined):DecisionRef[] {
    const seen=new Set<string>();
    return (links??[]).flatMap(link=>{
        const id=link.externalId?.startsWith("change:")?link.externalId.slice(7):undefined;
        if(!id||seen.has(id))return [];
        seen.add(id);return [{decision:id,blocking:true}];
    });
}
/** Replace a task's decision links with exactly this set, and report what moved so the change is auditable. */
export async function syncDecisions(tx:Transaction,actor:Actor,taskId:string,refs:DecisionRef[]) {
    const wanted=new Map<string,boolean>();
    for(const ref of refs) {
        const decision=await resolveDecision(tx,ref.decision);
        wanted.set(decision.id,ref.blocking);
    }
    const before=(await tx.query("SELECT proposal_id,blocking FROM pact.task_decisions WHERE task_id=$1",[taskId])).rows as {proposal_id:string;blocking:boolean}[];
    const removed=before.filter(row=>!wanted.has(row.proposal_id)).map(row=>row.proposal_id);
    if(removed.length)await tx.query("DELETE FROM pact.task_decisions WHERE task_id=$1 AND proposal_id=ANY($2::uuid[])",[taskId,removed]);
    const added=[],changed=[];
    for(const [proposalId,blocking] of wanted) {
        const existing=before.find(row=>row.proposal_id===proposalId);
        if(!existing){await tx.query("INSERT INTO pact.task_decisions(task_id,proposal_id,blocking,created_by) VALUES($1,$2,$3,$4)",[taskId,proposalId,blocking,actorId(actor)]);added.push(proposalId);}
        else if(existing.blocking!==blocking){await tx.query("UPDATE pact.task_decisions SET blocking=$3 WHERE task_id=$1 AND proposal_id=$2",[taskId,proposalId,blocking]);changed.push(proposalId);}
    }
    return {added,removed,changed,touched:added.length+removed.length+changed.length>0};
}
/** The externalLinks a task carries once its decision links are what they are. The stored change: entries follow
 *  the rows, so the two never disagree and an older reader still finds the link where it has always been. */
export function linksWithDecisions<Link extends {provider:"other"|"github"|"figma";url:string;externalId?:string;driving?:boolean}>(links:Link[]|undefined,decisions:{proposalId:string}[]):Link[] {
    const existing=new Map((links??[]).filter(link=>link.externalId?.startsWith("change:")).map(link=>[link.externalId!.slice(7),link]));
    const kept=(links??[]).filter(link=>!link.externalId?.startsWith("change:"));
    // A link already written keeps the address it was written with. Only a new one is addressed from this
    // instance's configured origin, so a misconfigured origin can never rewrite a working link into a wrong one.
    return [...kept,...decisions.map(d=>existing.get(d.proposalId)??({provider:"other",url:`${publicOrigin()}/decisions?id=${d.proposalId}`,externalId:`change:${d.proposalId}`} as Link))];
}
