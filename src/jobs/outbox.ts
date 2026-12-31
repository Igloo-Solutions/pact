import { transaction, id, type Transaction } from "../modules/db";
import { offerLabel, terminal } from "../modules/tasks/availability";
import { reviewLine } from "../modules/tasks/review";
import type { ReviewRecord } from "../lib/review-statement";
import { actorRecipient, assigneeRecipient } from "../modules/identity";
import { emailCategory, notificationCategory, queueEmail } from "../modules/notifications/preferences";
import { redactTaskContext } from "../modules/visibility";
import { agentReadsBoard, agentReadsDocuments } from "../modules/agent-access";

/** How many times one entry is tried before it is set aside as failed for an operator to look at. */
export const OUTBOX_ATTEMPTS=8;
/** Wait before the next try: 30 seconds, doubling each time, at most an hour. */
export function outboxBackoffSeconds(attempts:number){return Math.min(3600,30*2**Math.max(0,attempts-1));}
type OutboxEntry={id:string;attempts:number;deferrals?:number;payload:{taskId?:string;boardId?:string|null;operation:string}};

/**
 * Fan each committed task event out to its audience: the current and previous assignee (member or agent),
 * subscribers and anyone @mentioned. Self-notifications are suppressed except when all blockers clear.
 * Directly mentioned recipients are subscribed so they follow the rest of the thread. Agents with a webhook
 * also get a signed delivery record for the webhook job. People also get an email when this
 * installation sends email and they want that kind; see notifications/preferences.ts.
 *
 * Each entry runs inside its own savepoint, so one that throws undoes only its own deliveries and the rest of the
 * batch still commits. The failed entry stays pending with a later available_at, so it is retried without holding
 * up the entries queued behind it, and is set aside as failed once its attempts run out.
 */
/** The reasons a milestone notice carries, one per request: each capped on its own, at most fifty, so neither a long
 *  batch nor one long reason crowds out the rest. */
type NoticeReason={requestId:string;milestoneId:string|null;label:string;reason:string};
const MAX_REASONS=50;
export function noticeReasons(value:unknown):NoticeReason[] {
    if(!Array.isArray(value))return [];
    return value.filter((r):r is Record<string,unknown>=>!!r&&typeof r==="object"&&typeof (r as {reason?:unknown}).reason==="string").slice(0,MAX_REASONS)
        .map(r=>({requestId:String(r.requestId??""),milestoneId:typeof r.milestoneId==="string"?r.milestoneId:null,label:String(r.label??"").slice(0,120),reason:String(r.reason).slice(0,500)}));
}
/** Folding two notices keeps both sets of reasons: the earlier one's list (or its single reason), then the new one's. */
export function foldReasons(previous:Record<string,unknown>,next:Record<string,unknown>):NoticeReason[] {
    const as=(d:Record<string,unknown>)=>{const list=noticeReasons(d.reasons);return list.length?list:typeof d.why==="string"&&d.why?[{requestId:"",milestoneId:typeof d.milestoneId==="string"?d.milestoneId:null,label:String(d.taskKey??d.milestoneKey??""),reason:d.why}]:[];};
    return [...as(previous),...as(next)].slice(-MAX_REASONS);
}
export async function processOutbox(limit=100) {
    if(process.env.PACT_JOBS_ENABLED!=="true")return {disabled:true};
    return transaction(async tx=>{
        // A row set aside in outbox_deferred is ordered by when it may next run, so once its wait is over it queues behind
        // rows that were waiting first rather than jumping back to the front.
        const entries:OutboxEntry[]=(await tx.query(`SELECT o.*,COALESCE(d.attempts,0) AS deferrals FROM pact.outbox o LEFT JOIN pact.outbox_deferred d ON d.id=o.id
            WHERE o.state='pending' AND o.available_at<=now() AND (d.until IS NULL OR d.until<=now())
            ORDER BY GREATEST(o.available_at,COALESCE(d.until,o.available_at)),o.id LIMIT $1 FOR UPDATE OF o SKIP LOCKED`,[limit])).rows;
        let failed=0;
        for(const entry of entries) {
            await tx.query("SAVEPOINT outbox_entry");
            try {
                await deliver(tx,entry);
                // Marked done inside the savepoint, so a failure here too undoes only this entry.
                await tx.query("UPDATE pact.outbox SET state='done',attempts=attempts+1,last_error=NULL WHERE id=$1",[entry.id]);
                if(entry.deferrals)await tx.query("DELETE FROM pact.outbox_deferred WHERE id=$1",[entry.id]);
                await tx.query("RELEASE SAVEPOINT outbox_entry");
            } catch(error) {
                await tx.query("ROLLBACK TO SAVEPOINT outbox_entry");
                failed++;
                const attempts=Number(entry.attempts)+1, gaveUp=attempts>=OUTBOX_ATTEMPTS;
                // The message can quote stored text, so it stays in the row for an operator and out of the log line.
                let message="Delivery failed";
                try { if(error instanceof Error)message=String(error.message).slice(0,500); } catch { /* keep the fallback */ }
                // Recording the retry can fail too (the same fault, say). That is undone on its own and logged, so the rest of
                // the batch still commits; the entry is simply picked up again on a later pass.
                await tx.query("SAVEPOINT outbox_retry");
                try {
                    await tx.query("UPDATE pact.outbox SET attempts=$2,last_error=$3,state=$4,available_at=now()+make_interval(secs=>$5) WHERE id=$1",
                        [entry.id,attempts,message,gaveUp?"failed":"pending",outboxBackoffSeconds(attempts)]);
                    await tx.query("RELEASE SAVEPOINT outbox_retry");
                } catch {
                    await tx.query("ROLLBACK TO SAVEPOINT outbox_retry");
                    // The row itself cannot be updated, so it is set aside in a separate table instead: the next passes skip
                    // it, and the entries queued behind it are delivered.
                    await tx.query("SAVEPOINT outbox_defer");
                    try {
                        // Attempts are counted here, since the row's own counter cannot be written; after the usual number the
                        // row is set aside indefinitely for an operator.
                        const tries=Number(entry.deferrals??0)+1;
                        await tx.query("INSERT INTO pact.outbox_deferred(id,until,reason,attempts) VALUES($1,CASE WHEN $4::int>=$5::int THEN 'infinity'::timestamptz ELSE now()+make_interval(secs=>$2::int) END,$3,$4::int) ON CONFLICT(id) DO UPDATE SET until=EXCLUDED.until,reason=EXCLUDED.reason,attempts=EXCLUDED.attempts,deferred_at=now()",[entry.id,outboxBackoffSeconds(tries),message,tries,OUTBOX_ATTEMPTS]);
                        await tx.query("RELEASE SAVEPOINT outbox_defer");
                    } catch { await tx.query("ROLLBACK TO SAVEPOINT outbox_defer"); console.error(JSON.stringify({event:"outbox.defer_failed",entryId:entry.id})); }
                    console.error(JSON.stringify({event:"outbox.retry_not_recorded",entryId:entry.id}));
                }
                // Only a string is logged as the operation: a malformed payload must not throw again out here.
                const operation=typeof entry.payload?.operation==="string"?entry.payload.operation.slice(0,100):"unknown";
                console.error(JSON.stringify({event:"outbox.entry_failed",entryId:entry.id,operation,attempts,gaveUp}));
            }
        }
        return {processed:entries.length-failed,failed};
    });
}

async function deliver(tx:Transaction,entry:OutboxEntry) {
    const taskId=entry.payload.taskId;
    if(!taskId&&["record.published","decision.applied"].includes(String(entry.payload.operation))) {
        // Knowledge is project-wide and carries no board, so there is no narrower grant to
        // intersect with. Every enabled agent holding a live key that can read records is told,
        // and the consumer filters to the documents it follows.
        const activity=(await tx.query("SELECT * FROM pact.events WHERE id=$1",[entry.id])).rows[0];
        const agents=(await tx.query(`SELECT DISTINCT a.id,a.handle,a.webhook_url FROM pact.agents a
            JOIN api_keys k ON k.agent_id=a.id::text AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>now())
            JOIN api_keys_scopes s ON s.parent_id=k.id AND s.value='wiki:read'
            WHERE NOT a.disabled AND a.webhook_url IS NOT NULL`)).rows as {id:string;handle:string;webhook_url:string}[];
        const self=activity?actorRecipient(activity.actor):null;
        for(const agent of agents) {
            if(`agent:${agent.id}`===self)continue;
            // Published wording and applied decisions are knowledge; an agent that cannot read documents now is not told.
            if(!(await agentReadsDocuments(tx,agent.id)))continue;
            const data={operation:entry.payload.operation,actor:activity?.actor??null,eventId:entry.id,seq:activity?.seq==null?null:Number(activity.seq),...(activity?.data??{})};
            await tx.query("INSERT INTO pact.webhook_deliveries(id,agent_id,event_id,payload) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",[id(),agent.id,entry.id,JSON.stringify({...data,agent:{id:agent.id,handle:agent.handle}})]);
        }
    }
    if(!taskId&&["decision.drafted","decision.objected","decision.review"].includes(String(entry.payload.operation))) {
        // A decision has no board and no task, so its event names the people it is for.
        const activity=(await tx.query("SELECT * FROM pact.events WHERE id=$1",[entry.id])).rows[0];
        const notify:string[]=Array.isArray(activity?.data?.notify)?activity.data.notify.filter((r:unknown)=>typeof r==="string"):[];
        const self=activity?actorRecipient(activity.actor):null;
        for(const recipient of new Set(notify)) {
            if(recipient===self)continue;
            if(!(await tx.query("SELECT 1 FROM users WHERE id::text=$1 AND NOT COALESCE(disabled,false)",[recipient])).rowCount)continue;
            const data={operation:entry.payload.operation,title:activity.data.title,decisionKey:activity.data.decisionKey,proposalId:activity.data.proposalId,actor:activity.actor,reason:activity.data.reason??"decision",eventId:entry.id,seq:activity.seq==null?null:Number(activity.seq)};
            const written=await tx.query("INSERT INTO pact.notifications(id,event_id,user_id,task_id,data,category) VALUES($1,$2,$3,NULL,$4,'decisions') ON CONFLICT(event_id,user_id) DO NOTHING RETURNING id",[id(),entry.id,recipient,JSON.stringify(data)]);
            if(written.rowCount)await queueEmail(tx,written.rows[0].id,recipient,emailCategory({operation:data.operation,reason:data.reason,recipient}));
        }
    }
    if(!taskId&&String(entry.payload.operation).startsWith("milestone.")) {
        // A milestone event names the people it is for: approvers for a scope request, the owner for suggestions,
        // the triage owner for tasks that fit nothing. A scope request waits on them, so it is filed with decisions.
        const activity=(await tx.query("SELECT * FROM pact.events WHERE id=$1",[entry.id])).rows[0];
        const notify:string[]=Array.isArray(activity?.data?.notify)?activity.data.notify.filter((r:unknown)=>typeof r==="string"):[];
        const self=activity?actorRecipient(activity.actor):null;
        const category=entry.payload.operation==="milestone.request_opened"?"decisions":"updates";
        // Suggestions wait on their owner even when the owner's own key filed them, so only a person's own session is
        // left untold.
        const waits=["milestone.suggested","milestone.triage_needed"].includes(entry.payload.operation)&&!String(activity?.actor).startsWith("user:");
        for(const recipient of new Set(notify)) {
            if(recipient===self&&!waits)continue;
            if(!(await tx.query("SELECT 1 FROM users WHERE id::text=$1 AND NOT COALESCE(disabled,false)",[recipient])).rowCount)continue;
            const count=typeof activity.data.count==="number"?activity.data.count:null;
            const kinds:string[]=Array.isArray(activity.data.kinds)?activity.data.kinds:[];
            const data={operation:entry.payload.operation,title:String(activity.data.title??"Milestone"),milestoneId:activity.data.milestoneId??null,milestoneKey:activity.data.milestoneKey??null,count,kinds,taskKey:activity.data.taskKey,actor:activity.actor,reason:"milestone",...(typeof activity.data.reason==="string"&&activity.data.reason?{why:activity.data.reason.slice(0,500)}:{}),...(noticeReasons(activity.data.reasons).length?{reasons:noticeReasons(activity.data.reasons)}:{}),eventId:entry.id,seq:activity.seq==null?null:Number(activity.seq)};
            let folded=false;
            // A replayed event that already reached this person changes nothing, so it cannot archive the current notice.
            if((await tx.query("SELECT 1 FROM pact.notifications WHERE event_id=$1 AND user_id=$2",[entry.id,recipient])).rowCount)continue;
            if(count!==null) {
                // One folder at a time per person and kind, so two workers cannot each start a fresh notice. The lock is only
                // tried, never waited for: a batch holds it until it commits, and waiting could deadlock two workers. When it is
                // busy this notice is written on its own, which costs at most one extra notice.
                const free=(await tx.query("SELECT pg_try_advisory_xact_lock(hashtextextended('notice-fold:'||$1||':'||$2,0)) AS free",[recipient,data.operation])).rows[0].free;
                // A batch arrives as one notice per milestone, and a bulk save as one per task. Fold them: an unread notice of
                // the same kind for this person from the last ten minutes is archived and its count carried into this new one.
                // Folding never edits a notice the person may already have on screen, so acknowledging that old notice can
                // only ever acknowledge what it said; the new one arrives unread.
                const previous=!free?undefined:(await tx.query("SELECT id,data FROM pact.notifications WHERE user_id=$1 AND task_id IS NULL AND read_at IS NULL AND archived_at IS NULL AND data->>'operation'=$2 AND created_at>now()-interval '10 minutes' ORDER BY created_at DESC LIMIT 1 FOR UPDATE",[recipient,data.operation])).rows[0];
                if(previous) {
                    const same=previous.data.milestoneId===data.milestoneId;
                    // Reasons, such as why requests were turned down, are kept per request across the fold rather than replaced.
                    const carried=foldReasons(previous.data,data);
                    Object.assign(data,{count:Number(previous.data.count??1)+count,kinds:[...new Set([...(previous.data.kinds??[]),...kinds])],...(carried.length?{reasons:carried}:{}),
                        ...(same?{}:{milestoneId:null,milestoneKey:null,title:"Several milestones"})});
                    await tx.query("UPDATE pact.notifications SET archived_at=now(),data=data||jsonb_build_object('foldedInto',$2::text) WHERE id=$1",[previous.id,entry.id]);
                    folded=true;
                }
            }
            const written=await tx.query("INSERT INTO pact.notifications(id,event_id,user_id,task_id,data,category) VALUES($1,$2,$3,NULL,$4,$5) ON CONFLICT(event_id,user_id) DO NOTHING RETURNING id",[id(),entry.id,recipient,JSON.stringify(data),category]);
            // A folded notice was already emailed once in its first form; the follow-up stays in the app.
            if(written.rowCount&&!folded)await queueEmail(tx,written.rows[0].id,recipient,emailCategory({operation:data.operation,reason:data.reason,recipient}));
        }
    }
    if(!taskId&&entry.payload.operation==="inbound_email.attention") {
        // Only an administrator can act on the email intake queue, so the alert goes to the
        // administrators active when it is delivered. It is in-app only; no email is queued.
        const activity=(await tx.query("SELECT * FROM pact.events WHERE id=$1",[entry.id])).rows[0];
        if(activity) {
            const admins=(await tx.query("SELECT id::text AS id FROM users WHERE role='admin' AND NOT COALESCE(disabled,false) ORDER BY id")).rows as {id:string}[];
            const data={operation:entry.payload.operation,title:String(activity.data.title),preview:String(activity.data.preview),messages:Number(activity.data.messages),actor:activity.actor,reason:"inbound_email",eventId:entry.id,seq:activity.seq==null?null:Number(activity.seq)};
            for(const admin of admins)await tx.query("INSERT INTO pact.notifications(id,event_id,user_id,task_id,data,category) VALUES($1,$2,$3,NULL,$4,'intake') ON CONFLICT(event_id,user_id) DO NOTHING",[id(),entry.id,admin.id,JSON.stringify(data)]);
        }
    }
    // Sorting work into milestones from Triage is recorded on each task, but is not news for its assignee and
    // followers: a batch of fifty placements would otherwise be fifty notices each.
    if(taskId&&["milestone.placed","milestone.released","milestone.suggestion_dismissed"].includes(String(entry.payload.operation)))return;
    if(taskId) {
        const task=(await tx.query("SELECT * FROM pact.tasks WHERE id=$1",[taskId])).rows[0];
        const activity=(await tx.query("SELECT * FROM pact.events WHERE id=$1",[entry.id])).rows[0];
        // A pull request linked because it names the task is evidence, not news: a sync can link a hundred at once.
        if(activity?.data?.automatic===true)return;
        const review=activity?.data?.review as ReviewRecord|undefined;
        const subscriptions=(await tx.query("SELECT user_id FROM pact.subscriptions WHERE task_id=$1",[taskId])).rows.map(r=>r.user_id);
        const mentions:string[]=Array.isArray(activity?.data?.mentions)?activity.data.mentions.filter((m:unknown)=>typeof m==="string"):[];
        const audience=new Set<string>([...mentions,...(activity?.data?.teamMentions??[]).flatMap((team:{recipients:string[]})=>team.recipients)]);
        const assignees=[task?.data.assigneeId,activity?.data?.before?.assigneeId].filter((v):v is string=>typeof v==="string"&&v.length>0).map(assigneeRecipient);
        const self=activity?actorRecipient(activity.actor):null;
        // Offers are a one-time audience. Expand live teams only for entries still on this open task.
        const offered=new Set<string>();
        const change=activity?.data,after:string[]=change?.after?.availableTo??[],before:string[]=change?.before?.availableTo??[];
        const reopened=!!change?.before?.assigneeId&&!change.after?.assigneeId;
        const added=after.filter(ref=>task?.data.availableTo?.includes(ref)&&(reopened||!before.includes(ref)));
        let offer="";
        if(added.length&&["tasks.create","tasks.update"].includes(entry.payload.operation)&&!task.archived&&!task.data.assigneeId&&!change.after.assigneeId){
            const board=(await tx.query("SELECT definition FROM pact.boards WHERE id=$1",[task.board_id])).rows[0];
            if(!terminal(board.definition,task.data)){
                const members=await tx.query(`WITH expanded AS (
                    SELECT member_id,ref FROM unnest($1::text[]||$2::text[]) AS refs(ref)
                    CROSS JOIN LATERAL (
                        SELECT ref AS member_id WHERE ref NOT LIKE 'team:%'
                        UNION ALL SELECT m.member_id FROM pact.team_members m JOIN pact.teams t ON t.id=m.team_id
                        WHERE NOT t.archived AND 'team:'||t.id=ref
                    ) members
                ) SELECT DISTINCT member_id FROM expanded e WHERE ref=ANY($1)
                  AND NOT EXISTS (SELECT FROM expanded old WHERE old.member_id=e.member_id AND old.ref=ANY($2))
                  AND NOT EXISTS (SELECT FROM users u WHERE u.id::text=e.member_id AND u.role='reader')`,[added,reopened?[]:before]);
                for(const {member_id} of members.rows) {
                    const recipient=assigneeRecipient(member_id);
                    if(recipient!==self)offered.add(recipient);
                }
                offer=await offerLabel(tx,added);
            }
        }
        // The comment that carries a review's reason reaches only the people it mentions; the decision itself reaches the rest.
        const recipients=new Set([...offered,...(activity?.data?.reviewComment===true?[]:[...subscriptions,...assignees]),...audience].filter(r=>r&&(r!==self||activity?.data?.blockersRemoved===true)));
        for(const recipient of mentions)await tx.query("INSERT INTO pact.subscriptions(task_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[taskId,recipient]);
        for(const recipient of recipients) {
            let agent:{id:string;handle:string;webhook_url:string|null}|undefined;
            if(recipient.startsWith("agent:")) {
                agent=(await tx.query("SELECT id,handle,webhook_url FROM pact.agents WHERE id=$1 AND NOT disabled",[recipient.slice(6)])).rows[0];
                if(!agent)continue;
            } else if(!(await tx.query("SELECT 1 FROM users WHERE id::text=$1 AND NOT COALESCE(disabled,false)",[recipient])).rowCount)continue;
            const reason=offered.has(recipient)?"offered":audience.has(recipient)?"mentioned":assignees.includes(recipient)?"assigned":"subscribed";
            const preview=entry.payload.operation==="tasks.comment"&&typeof activity?.data?.after?.body==="string"?activity.data.after.body.slice(0,320):review&&typeof activity.data.reviewNote==="string"?activity.data.reviewNote.slice(0,320):undefined;
            const data={operation:entry.payload.operation,title:task.data.title,boardId:task.board_id,taskKey:task.task_key,actor:activity?.actor??null,reason,...(reason==="offered"?{offer,release:!!change.release}:{}),eventId:entry.id,seq:activity?.seq==null?null:Number(activity.seq),...(preview?{preview}:{}),...(review?{review:{outcome:review.outcome,statement:await reviewLine(tx,review)}}:{}),...(activity?.data?.blockersRemoved===true?{blockersRemoved:true}:{}),...(typeof activity?.data?.decisionKey==="string"?{decisionKey:activity.data.decisionKey,proposalId:activity.data.proposalId}:{})};
            const category=notificationCategory({operation:data.operation,reason,recipient,data:activity?.data});
            // The stored notification keeps the decision; reading it through a key without documentation access hides
            // it (operations.ts). A webhook payload leaves PACT, so it is cut to what the agent may read before it is written.
            const written=await tx.query("INSERT INTO pact.notifications(id,event_id,user_id,task_id,data,category) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(event_id,user_id) DO NOTHING RETURNING id",[id(),entry.id,recipient,taskId,JSON.stringify(data),category]);
            if(written.rowCount&&!agent)await queueEmail(tx,written.rows[0].id,recipient,emailCategory({operation:data.operation,reason,recipient,data:activity?.data}));
            if(agent?.webhook_url&&await agentReadsBoard(tx,agent.id,task.board_id)) {
                const payload={...data,taskId,agent:{id:agent.id,handle:agent.handle}};
                await tx.query("INSERT INTO pact.webhook_deliveries(id,agent_id,event_id,payload) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",[id(),agent.id,entry.id,JSON.stringify(await agentReadsDocuments(tx,agent.id)?payload:redactTaskContext(payload))]);
            }
        }
    }
}
