import { z } from "zod";
import { type Transaction, transaction, id, receipt, fail, database } from "../db";
import { authorize, actorId, recipientId, type Actor } from "../identity";
import { getBoard, event, listTasks, validateQuery, type Task } from "./service";
import { query } from "./contracts";
import { canReadTaskContext, isDecisionLink, namesDecision, redactTaskContext } from "../visibility";
import { projectLegacyTitles } from "../agent-access";
import { parseMentions } from "./mentions";
import { mentionAudience, resolveHandles } from "../handles";
import { boundedSetting } from "../runtime-config";

export const commentInput=z.object({boardId:z.string().uuid(),taskId:z.string().uuid(),commentId:z.string().uuid().optional(),expectedVersion:z.number().int().positive().optional(),body:z.string().trim().min(1).max(10000),deleted:z.boolean().default(false),reason:z.string().max(5000).optional(),idempotencyKey:z.string()}).strict();
export async function comment(actor:Actor,input:unknown) {
    const args=commentInput.parse(input);
    return transaction(async tx=>{
        await getBoard(tx,actor,args.boardId,true);
        if(!(await tx.query("SELECT 1 FROM pact.tasks WHERE id=$1 AND board_id=$2",[args.taskId,args.boardId])).rowCount)fail("NOT_FOUND","Task not found");
        return receipt(tx,actorId(actor),"tasks.comment",args.idempotencyKey,args,async()=>{
            let result;
            let previous;
            const handles=args.deleted?[]:parseMentions(args.body);
            const resolved=(await resolveHandles(tx,handles)).filter(r=>!r.disabled);
            const mentions=resolved.map(r=>r.recipient);
            const unresolvedMentions=handles.filter(h=>!resolved.some(r=>r.handle===h));
            if(args.commentId) {
                previous=(await tx.query("SELECT * FROM pact.comments WHERE id=$1 AND task_id=$2 FOR UPDATE",[args.commentId,args.taskId])).rows[0];
                if(!previous)fail("NOT_FOUND","Comment not found");
                if(previous.actor!==actorId(actor) && (actor.keyId || actor.role!=="admin"))fail("FORBIDDEN","Only the author or administrator can edit this comment");
                if(previous.actor!==actorId(actor)&&!args.reason?.trim())fail("VALIDATION_ERROR","Moderation requires a reason");
                if(previous.version!==args.expectedVersion)fail("VERSION_CONFLICT","Comment changed",{current:previous});
                result=(await tx.query("UPDATE pact.comments SET body=$1,deleted=$2,mentions=$4,version=version+1,updated_at=now() WHERE id=$3 RETURNING *",[args.deleted?"[removed]":args.body,args.deleted,args.commentId,JSON.stringify(mentions)])).rows[0];
            } else result=(await tx.query("INSERT INTO pact.comments(id,task_id,actor,body,mentions) VALUES($1,$2,$3,$4,$5) RETURNING *",[id(),args.taskId,actorId(actor),args.body,JSON.stringify(mentions)])).rows[0];
            // Only newly added mentions notify on an edit.
            await event(tx,actor,args.boardId,args.taskId,"tasks.comment",{before:previous??null,after:result,reason:args.reason??null,...await mentionAudience(tx,mentions,previous)});
            return {...result,unresolvedMentions};
        });
    });
}
export const saveViewInput=z.object({boardId:z.string().uuid(),viewId:z.string().uuid().optional(),expectedVersion:z.number().int().positive().optional(),name:z.string().trim().min(1).max(100),definition:z.object({query:query,columns:z.array(z.object({id:z.string(),width:z.number().int().min(80).max(800),hidden:z.boolean()}).strict()).max(60)}).strict(),idempotencyKey:z.string()}).strict();
export async function saveView(actor:Actor,input:unknown) {
    const args=saveViewInput.parse(input);
    return transaction(async tx=>{
        const board=await getBoard(tx,actor,args.boardId,true);validateQuery(board,args.definition.query);
        return receipt(tx,actorId(actor),"views.save",args.idempotencyKey,args,async()=>{
            let result;
            if(args.viewId) {
                // A view filtered by a named decision shows such a reader "unavailable" in place of the decision. Saving it
                // back would either fail or silently drop the filter for everyone, so that reader cannot change it.
                const existing=(await tx.query("SELECT definition FROM pact.views WHERE id=$1 AND board_id=$2",[args.viewId,board.id])).rows[0];
                if(existing&&!canReadTaskContext(actor)&&namesDecision(existing.definition))fail("FORBIDDEN","This view filters by a decision you cannot read. Ask someone with documentation access to change it, or save a new view.");
                result=(await tx.query("UPDATE pact.views SET name=$1,definition=$2,version=version+1 WHERE id=$3 AND board_id=$4 AND version=$5 RETURNING *",[args.name,JSON.stringify(args.definition),args.viewId,board.id,args.expectedVersion])).rows[0];
                if(!result)fail("VERSION_CONFLICT","View changed or is unavailable");
            } else result=(await tx.query("INSERT INTO pact.views(id,board_id,name,definition,actor) VALUES($1,$2,$3,$4,$5) RETURNING *",[id(),board.id,args.name,JSON.stringify(args.definition),actorId(actor)])).rows[0];
            await event(tx,actor,board.id,null,"views.save",result);return result;
        });
    });
}
export const listViewsInput=z.object({boardId:z.string().uuid()}).strict();
export async function listViews(actor:Actor,input:unknown) {
    const args=listViewsInput.parse(input);
    return transaction(async tx=>{await getBoard(tx,actor,args.boardId);return (await tx.query("SELECT * FROM pact.views WHERE board_id=$1 ORDER BY name,id",[args.boardId])).rows;});
}
/** Human members. Agents are listed separately through agents.list; they are valid assignees but never approvers. */
/** Who is on this project. The picture is an address, not its bytes: a caller resolving one handle used
 *  to pay for every member's photograph inline, which cost thousands of tokens for an answer worth tens.
 *  Fetch the address with the same credential to read the image. */
export async function readMembers(tx:Pick<Transaction,"query">) {
    return (await tx.query("SELECT id::text AS id,email,handle,display_name AS \"displayName\",avatar IS NOT NULL AS \"hasAvatar\",disabled,'person'::text AS kind FROM users ORDER BY id")).rows
            .map(({hasAvatar,...row})=>({...row,avatar:hasAvatar?`/api/users/${row.id}/avatar`:null}));
}
export async function members(actor:Actor) {
    return transaction(async tx=>{await authorize(tx,actor);return readMembers(tx);});
}
export { notifications } from "../notifications/service";
export const subscribeInput=z.object({boardId:z.string().uuid(),taskId:z.string().uuid(),subscribed:z.boolean()}).strict();
export async function subscribe(actor:Actor,input:unknown) {
    const args=subscribeInput.parse(input);
    return transaction(async tx=>{
        await getBoard(tx,actor,args.boardId);
        if(actor.keyId&&!actor.agentId)fail("FORBIDDEN","Subscriptions require a human session or a key with an agent identity");
        const recipient=recipientId(actor);
        if(!(await tx.query("SELECT 1 FROM pact.tasks WHERE id=$1 AND board_id=$2",[args.taskId,args.boardId])).rowCount)fail("NOT_FOUND","Task not found");
        if(args.subscribed)await tx.query("INSERT INTO pact.subscriptions(task_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[args.taskId,recipient]);
        else await tx.query("DELETE FROM pact.subscriptions WHERE task_id=$1 AND user_id=$2",[args.taskId,recipient]);
        return {subscribed:args.subscribed};
    });
}
export function csvCell(value:unknown) {
    let text=value==null?"":typeof value==="object"?JSON.stringify(value):String(value);
    if(/^[\s]*[=+\-@\t\r]/.test(text))text="'"+text;
    return '"'+text.replaceAll('"','""')+'"';
}
export const exportTasksInput=z.object({boardId:z.string().uuid(),format:z.enum(["json","csv"]),query:query.prefault({}),history:z.boolean().default(false)}).strict();
export async function exportTasks(actor:Actor,input:unknown) {
    const args=exportTasksInput.parse(input);
    const taskLimit=boundedSetting(process.env.PACT_EXPORT_TASK_LIMIT,2000,10000);
    const byteLimit=boundedSetting(process.env.PACT_EXPORT_BYTES_LIMIT,20*1024**2,128*1024**2,1024);
    const tooLarge=()=>fail("VALIDATION_ERROR","Export exceeds the configured limit. Narrow the filters, or use tasks.list and tasks.history pagination for a complete extraction.");
    const tasks:Task[]=[];let cursor: string | undefined;
    let taskBytes=0;
    // The size limit is judged on what this caller will receive, so a reader without documentation access gets the same
    // answer whatever private decision text the tasks carry.
    const sees=canReadTaskContext(actor),shown=(value:unknown)=>sees?value:redactTaskContext(value);
    do { const page=await listTasks(actor,{boardId:args.boardId,query:{...args.query,limit:200,cursor}});const visible=(sees?page.data:await projectLegacyTitles(database(),redactTaskContext(page.data))) as Task[];taskBytes+=Buffer.byteLength(JSON.stringify(visible));if(page.total>taskLimit||tasks.length+page.data.length>taskLimit||taskBytes>byteLimit)tooLarge();tasks.push(...visible);cursor=page.nextCursor??undefined; } while(cursor);
    return transaction(async tx=>{
        // Size admission and history reads share a snapshot, so concurrent inserts
        // cannot grow the result between the guard and materialization.
        await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        const board=await getBoard(tx,actor,args.boardId);
        if(!canReadTaskContext(actor))for(const task of tasks){Object.assign(task,{contextUnavailable:!!(task.data.contextLinks?.length||task.data.evidenceLinks?.length)});task.data.contextLinks=[];task.data.evidenceLinks=[];task.data.externalLinks=(task.data.externalLinks??[]).filter(link=>!isDecisionLink(link));}
        // Text the old decision forms wrote is projected row by row, before the CSV is written, so a match can only ever
        // replace its own field.
        if(!sees)tasks.splice(0,tasks.length,...await projectLegacyTitles(tx,tasks) as Task[]);
        const columns=["id","key","version","title","type","statusId","priorityId","assigneeId","parentId","createdBy","startDate","dueDate","reviewOn","description","customValues","contextLinks","externalLinks"];
        if(args.format==="csv"){
            const content=[columns.map(csvCell).join(","),...tasks.map(t=>columns.map(c=>csvCell(c==="id"?t.id:c==="key"?t.task_key:c==="version"?t.version:t.data[c as keyof typeof t.data])).join(","))].join("\r\n");
            if(Buffer.byteLength(content)>byteLimit)tooLarge();
            return {format:"csv",content};
        }
        const taskIds=tasks.map(t=>t.id);
        let events:unknown[]|undefined,comments:unknown[]|undefined;
        if(args.history){
            // Stored comment size bounds what is loaded into memory; what counts against the limit is the comments as this
            // caller sees them.
            const commentSize=(await tx.query("SELECT COALESCE(sum(octet_length(row_to_json(c)::text)),0)::text bytes FROM pact.comments c WHERE task_id=ANY($1::uuid[])",[taskIds])).rows[0];
            if(BigInt(commentSize.bytes)>2n*BigInt(byteLimit))tooLarge();
            const stored=(await tx.query("SELECT * FROM pact.comments WHERE task_id=ANY($1::uuid[]) ORDER BY created_at,id",[taskIds])).rows;
            comments=(sees?stored:await projectLegacyTitles(tx,redactTaskContext(stored))) as unknown[];
            let used=BigInt(Buffer.byteLength(JSON.stringify(comments)))+BigInt(taskBytes);
            if(used>BigInt(byteLimit))tooLarge();
            // Events can carry decision details, so they are counted as this caller will see them, stopping as soon as the
            // limit is passed. Each page is bounded in the database by stored size (at most 2 MiB, and at least one row), so
            // a few very large events never load more than that into memory at once.
            events=[];let after:{at:string;id:string}|undefined;
            const pageBytes=2*1024**2;
            for(;;){
                const page=(await tx.query(`SELECT * FROM (SELECT e.*,to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS page_at,
                        sum(octet_length(e.data::text)) OVER (ORDER BY e.created_at,e.id) AS running,row_number() OVER (ORDER BY e.created_at,e.id) AS n
                    FROM (SELECT * FROM pact.events WHERE task_id=ANY($1::uuid[])${after?" AND (created_at,id)>($3::timestamptz,$4::uuid)":""} ORDER BY created_at,id LIMIT 1000) e) x
                    WHERE x.n=1 OR x.running<=$2 ORDER BY x.created_at,x.id LIMIT 1000`,after?[taskIds,pageBytes,after.at,after.id]:[taskIds,pageBytes])).rows;
                if(!page.length)break;
                // Each page is projected in one call, then counted row by row.
                const rows=page.map(({page_at,running,n,...row})=>{void page_at;void running;void n;return row;});
                const projected=(sees?rows:await projectLegacyTitles(tx,redactTaskContext(rows))) as Record<string,unknown>[];
                for(const visible of projected){used+=BigInt(Buffer.byteLength(JSON.stringify(visible)));if(used>BigInt(byteLimit))tooLarge();events.push(visible);}
                const last=page[page.length-1];after={at:last.page_at,id:last.id};
            }
        }
        const result={format:"json",schema:board,tasks,comments,events,consistency:"Live export; freeze writes for migration reconciliation"};
        // Tasks, comments and events above are already as this caller sees them.
        if(Buffer.byteLength(JSON.stringify(shown(result)))>byteLimit)tooLarge();
        return result;
    });
}
