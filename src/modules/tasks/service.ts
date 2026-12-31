import { canReadTaskContext, isDecisionLink, storeCurrentWording } from "../visibility";
import { actorReadsDocuments } from "../agent-access";
import { decisionRefs, decisionsFor, decisionsForTask, linksWithDecisions, refsFromLinks, resolveDecision, syncDecisions, type DecisionRef, type TaskDecision } from "./decisions";
import { taskQuerySQL } from "./query-sql";
import { blockerRefs, blockersForPage, linkedTasks, syncBlockers, type Blocking, type BlockerRef } from "./blockers";
import { taskHints } from "./hints";
import { effectiveMilestoneSQL, delegation } from "../milestones/service";
import { settlePlacement, recordPlacement, settleArchive, recordArchive, scopeRequestInput, type ScopeRequestInput } from "../milestones/placement";
import { BOARD_GUIDE_LIMIT } from "./board-guide";
import { acknowledged, findDuplicates, notDuplicateReasons, openCandidates, unexplained } from "./duplicates";
import { reconcileTaskStatus, releaseTasksBlockedBy } from "./unblock";
import { applyOffer, memberRefs, callerRefs, canTake, liveOffer, liveOfferSQL, resolveRefs } from "./availability";
import { reviewState } from "./review";
import { encodeCursor, decodeCursor } from "../cursor";
import { readTaskHistory, historyKind } from "./history";
import { listAttachments, uploadContract } from "./attachments";
import { publicOrigin } from "../../lib/env";
import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import { transaction, fail, id, receipt, hash, stable, type Transaction } from "../db";
import { authorize, activeUser, activeAssignee, actorId, keyBoardIds, type Actor } from "../identity";
import { startingOptions } from "./starting-options";
import { resolveAssignee, resolveTaskReference } from "./references";
import { taskPatch, newTask, defaults, definition, date, url, query, taskPrefix, type Definition, type TaskData, type TaskQuery, type Field } from "./contracts";

export type Board = { id:string; key:string; name:string; timezone:string; task_prefix:string; schema_version:number; definition:Definition; archived:boolean; guide?:string; guide_updated_at?:string|null };
export type Task = { availability?:{canTake:boolean;live?:boolean}; id:string; task_key:string; board_id:string; version:number; data:TaskData; archived:boolean; created_at:string; updated_at:string; subtasks?:{total:number;done:number}; parent_key?:string|null; context?:boolean; development?:{total:number;merged:number;unverified:number}; hints?:string[]; decisions?:TaskDecision[]; milestone?:{id:string;key:string;title:string;status:string;locked:boolean;inherited:boolean}|null; blocking?:Blocking; blockedBy?:(BlockerRef&{open:boolean})[] };
export type TaskSummary = { id:string; task_key:string; title:string; statusId:string; assigneeId:string|null; priorityId:string|null; dueDate:string|null; version:number; archived:boolean };
export async function getBoard(tx: Transaction, actor:Actor, boardId:string, write=false, admin=false,lockForRead=false):Promise<Board> {
    await authorize(tx,actor,write,boardId,admin);
    z.string().uuid().parse(boardId);
    const board = (await tx.query(`SELECT * FROM pact.boards WHERE id=$1${write||lockForRead ? " FOR UPDATE" : ""}`, [boardId])).rows[0];
    if (!board) fail("NOT_FOUND","Board not found");
    if (write && board.archived) fail("VALIDATION_ERROR","Restore the board before editing");
    return board;
}
/**
 * Append an activity event and its outbox entry. Board events take a per-board transaction lock before
 * insert so `seq` order equals commit order and the change feed can be resumed from a cursor without gaps.
 */
export async function event(tx:Transaction, actor:Actor, boardId:string|null, taskId:string|null, operation:string, data:unknown) {
    const eventId=id();
    if(boardId)await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('pact.events:'||$1,0))",[boardId]);
    await tx.query("INSERT INTO pact.events(id,board_id,task_id,actor,operation,data) VALUES($1,$2,$3,$4,$5,$6)",[eventId,boardId,taskId,actorId(actor),operation,JSON.stringify(data)]);
    await tx.query("INSERT INTO pact.outbox(id,payload) VALUES($1,$2)",[eventId,JSON.stringify({boardId,taskId,operation})]);
    return eventId;
}
async function customValue(tx:Transaction, field:Field, value:unknown) {
    if (value == null) { if(field.required && !field.retired) fail("VALIDATION_ERROR",`${field.label} is required`); return; }
    const options=field.options.filter(o=>!o.retired).map(o=>o.id);
    switch(field.type) {
        case "text": z.string().max(1000).parse(value); break;
        case "long-text": z.string().max(10000).parse(value); break;
        case "number": z.number().finite().parse(value); break;
        case "checkbox": z.boolean().parse(value); break;
        case "date": date.parse(value); break;
        case "url": url.parse(value); break;
        case "person": await activeUser(tx,z.string().parse(value)); break;
        case "single-select": if(!options.includes(z.string().parse(value))) fail("VALIDATION_ERROR",`Invalid ${field.label} option`); break;
        case "multi-select": { const values=z.array(z.string()).max(100).parse(value); if(values.some(v=>!options.includes(v)) || new Set(values).size!==values.length) fail("VALIDATION_ERROR",`Invalid ${field.label} options`); break; }
    }
}
/** A subtask names its parent. One level only: a subtask has no subtasks of its own, so a breakdown stays a list and never a tree to walk. */
async function validateParent(tx:Transaction, board:Board, parentId:string, selfId?:string) {
    if(parentId.toLowerCase()===selfId?.toLowerCase()) fail("VALIDATION_ERROR","A task cannot be its own parent");
    const parent=(await tx.query("SELECT data->>'parentId' AS parent_id,archived FROM pact.tasks WHERE id=$1 AND board_id=$2",[parentId,board.id])).rows[0];
    if(!parent) fail("VALIDATION_ERROR","Parent task not found on this board");
    if(parent.archived) fail("VALIDATION_ERROR","That task is archived. Restore it before adding subtasks");
    if(parent.parent_id) fail("VALIDATION_ERROR","That task is a subtask already. Choose its parent instead; subtasks go one level deep");
    if(selfId && (await tx.query("SELECT 1 FROM pact.tasks WHERE lower(data->>'parentId')=lower($1) LIMIT 1",[selfId])).rowCount) fail("VALIDATION_ERROR","This task has subtasks, so it cannot become a subtask. Move its subtasks first");
}
export async function validateTask(tx:Transaction, board:Board, data:TaskData, previous?:TaskData, selfId?:string) {
    if(!data.title?.trim()) fail("VALIDATION_ERROR","Title is required");
    // IDs are stored in their canonical lowercase form, so every lookup by text finds the parent.
    if(data.parentId) data.parentId=data.parentId.toLowerCase();
    if(data.parentId && data.parentId!==previous?.parentId) await validateParent(tx,board,data.parentId,selfId);
    for(const [key,options,list] of [["statusId",board.definition.statuses,"statuses"],["type",board.definition.types,"types"],["priorityId",board.definition.priorities,"priorities"]] as const) {
        if (options.some(o=>o.id===data[key] && (!o.retired || previous?.[key]===data[key]))) continue;
        // Name the valid ids, so an agent that guessed can correct the call without another read.
        const valid=options.filter(o=>!o.retired).map(o=>o.id);
        fail("VALIDATION_ERROR",`Invalid ${key}${data[key]==null?"":` ${JSON.stringify(data[key])}`}. This board's ${list} are: ${valid.join(", ")} (boards.list definition.${list})`,{field:key,value:data[key]??null,valid});
    }
    if(data.startDate && data.dueDate && data.dueDate<data.startDate) fail("VALIDATION_ERROR","Due date must not precede start date");
    // A handle names the same person on every instance, where member numbers differ; it is stored as the ID it names.
    if(data.assigneeId && data.assigneeId!==previous?.assigneeId) data.assigneeId=await resolveAssignee(tx,data.assigneeId);
    if(data.assigneeId && data.assigneeId!==previous?.assigneeId) await activeAssignee(tx,data.assigneeId);
    if(data.availableTo!==undefined)data.availableTo=await resolveRefs(tx,data.availableTo??[],previous?.availableTo??[]);
    const values=data.customValues ?? {};
    for(const key of Object.keys(values)) {
        const field=board.definition.fields.find(f=>f.id===key);
        if(!field || (field.retired && stable(values[key])!==stable(previous?.customValues?.[key]))) fail("VALIDATION_ERROR",`Unknown or retired field: ${key}`);
    }
    for(const field of board.definition.fields) {
        if(field.retired) continue;
        if (!(field.id in values) && field.default!==undefined) values[field.id]=field.default;
        if(field.type==="person" && values[field.id]===previous?.customValues?.[field.id]) continue;
        const unchanged=previous && stable(values[field.id])===stable(previous.customValues?.[field.id]);
        await customValue(tx,unchanged?{...field,options:field.options.map(option=>({...option,retired:false}))}:field,values[field.id]);
    }
    data.customValues=values;
    for(const pin of data.contextLinks ?? []) {
        if(!(await tx.query("SELECT 1 FROM pact.record_revisions WHERE record_id=$1 AND revision=$2 AND classification='approved'",[pin.recordId,pin.revision])).rowCount) fail("VALIDATION_ERROR","Context pin must reference an approved revision");
    }
    for(const source of data.evidenceLinks ?? []) {
        if(!(await tx.query("SELECT 1 FROM pact.sources WHERE id=$1 AND revision=$2",[source.sourceId,source.revision])).rowCount) fail("VALIDATION_ERROR","Evidence revision not found");
    }
    if((data.externalLinks ?? []).filter(link=>link.driving).length>1) fail("VALIDATION_ERROR","Choose one driving PR");
}
const envelope=z.object({ boardId:z.string().uuid(), schemaVersion:z.number().int().positive(), idempotencyKey:z.string().min(1).max(200) });
/** The published shape of each operation, so an MCP client is told the parameter names, types and
 *  which are required before it sends, rather than learning them from a rejection. One definition is
 *  both what the handler parses and what tools/list advertises, so the two cannot drift apart. */
export const createTaskInput=envelope.extend({patch:taskPatch,decisions:decisionRefs.optional(),blockedBy:blockerRefs.optional(),notDuplicate:notDuplicateReasons.optional(),scopeRequest:scopeRequestInput.optional()}).strict();
export const updateTaskInput=envelope.extend({ taskId:z.string().uuid(), expectedVersion:z.number().int().positive(), patch:taskPatch, decisions:decisionRefs.optional(), blockedBy:blockerRefs.optional(), archived:z.boolean().optional(), scopeRequest:scopeRequestInput.optional() }).strict();
export const createBoardInput=z.object({key:z.string().regex(/^[A-Z][A-Z0-9]{1,15}$/),name:z.string().trim().min(1).max(200),timezone:z.string().max(100),taskPrefix:taskPrefix.optional(),idempotencyKey:z.string()}).strict();
export const configureBoardInput=z.object({boardId:z.string().uuid(),expectedSchemaVersion:z.number().int().positive(),name:z.string().trim().min(1).max(200).optional(),guide:z.string().max(BOARD_GUIDE_LIMIT).optional(),definition:definition.optional(),archived:z.boolean().optional(),taskPrefix:taskPrefix.optional(),timezone:z.string().trim().min(1).max(100).optional(),idempotencyKey:z.string()}).strict();
/** nested lists top-level rows: a subtask whose parent also matches comes back in nestedSubtasks, never as a row of its own. */
export const listTasksInput=z.object({boardId:z.string().uuid(),query:query.prefault({}),nested:z.boolean().default(false),forMember:z.string().min(1).max(200).optional(),summary:z.boolean().default(false)}).strict();
export const getTaskInput=z.object({boardId:z.string().uuid(),taskId:z.string().uuid(),historyLimit:z.number().int().min(1).max(100).default(50)}).strict();
/** Which decisions a save means this task waits on. An explicit list wins. Otherwise a caller that rewrote
 *  externalLinks is still speaking the old language, so its change: entries are read as the list. A caller that
 *  touched neither leaves the links alone. */
function intendedDecisions(decisions:DecisionRef[]|undefined,patchLinks:{externalId?:string}[]|undefined):DecisionRef[]|undefined {
    if(decisions)return decisions;
    return patchLinks?refsFromLinks(patchLinks):undefined;
}
/** Decision links are knowledge. A caller without documentation access never sees them, so it cannot be the one to
 *  set them, and an externalLinks list it sends cannot be read as "these and no other decisions". */
function refuseHiddenDecisionWrites(seesDecisions:boolean,decisions:DecisionRef[]|undefined,patchLinks:{externalId?:string}[]|undefined) {
    if(seesDecisions)return;
    if(decisions!==undefined||patchLinks?.some(isDecisionLink))fail("FORBIDDEN","Linking a task to a decision requires a documentation grant. Ask someone who can read the decision to link it.");
}
/** Write the links, then put the task's externalLinks back in step with them, so the stored change: entries and
 *  the rows always say the same thing. Returns the decisions as they now stand. */
async function applyDecisions(tx:Transaction,actor:Actor,task:Task,refs:DecisionRef[]|undefined) {
    if(refs===undefined)return decisionsForTask(tx,task.id);
    await syncDecisions(tx,actor,task.id,refs);
    const decisions=await decisionsForTask(tx,task.id);
    const links=linksWithDecisions(task.data.externalLinks,decisions);
    if(stable(links)!==stable(task.data.externalLinks??[])) {
        task.data={...task.data,externalLinks:links};
        await tx.query("UPDATE pact.tasks SET data=$1 WHERE id=$2",[JSON.stringify(task.data),task.id]);
    }
    return decisions;
}
export async function createTaskTx(tx:Transaction, actor:Actor, board:Board, patch:TaskData, decisions?:DecisionRef[], blockedBy?:string[], notDuplicate?:{key:string;id:string;reason:string}[], scopeRequest?:ScopeRequestInput):Promise<Task> {
    const data={...newTask(),...startingOptions(board.definition),...patch};
    storeCurrentWording(data);
    await validateTask(tx,board,data);
    applyOffer(board.definition,data,patch);
    const placement=await settlePlacement(tx,actor,data,undefined,patch.milestoneId!==undefined,scopeRequest);
    data.createdBy=actorId(actor); data.updatedBy=actorId(actor);
    if(board.definition.statuses.find(o=>o.id===data.statusId)?.category==="done") data.completedAt=new Date().toISOString();
    const task=(await tx.query("INSERT INTO pact.tasks(id,board_id,data) VALUES($1,$2,$3) RETURNING *",[id(),board.id,JSON.stringify(data)])).rows[0];
    const linked=await applyDecisions(tx,actor,task,intendedDecisions(decisions,patch.externalLinks));
    // What the new task waits on is part of what was created, so the create event carries it.
    const blockers=blockedBy?.length?await syncBlockers(tx,actor,board.id,task,blockedBy):undefined;
    const blockersRemoved=await reconcileTaskStatus(tx,board.definition,task.id,task.data);
    if(task.data.dependencyBlocked!==undefined)Object.assign(task,(await tx.query("UPDATE pact.tasks SET data=$1 WHERE id=$2 RETURNING *",[JSON.stringify(task.data),task.id])).rows[0]);
    await event(tx,actor,board.id,task.id,"tasks.create",{after:task.data,version:1,...(notDuplicate?.length?{notDuplicate}:{}),...(blockersRemoved?{blockersRemoved:true}:{}),...(blockers?.touched?{blockedBy:{before:blockers.before,after:blockers.after}}:{})});
    await recordPlacement(tx,actor,task,placement);
    return {...task,...(linked.length?{decisions:linked}:{}),...(placement.hints.length?{hints:placement.hints}:{})};
}
/** An agent that files open top-level work while milestones exist is asked to say where it belongs. Advice only. */
async function milestoneHint(tx:Transaction,actor:Actor,board:Board,task:Task):Promise<string[]> {
    if(!actor.keyId||task.data.parentId||task.data.milestoneId)return [];
    if(["done","canceled"].includes(board.definition.statuses.find(s=>s.id===task.data.statusId)?.category??""))return [];
    const open=(await tx.query("SELECT key FROM pact.milestones WHERE status IN ('planned','active') AND locked_at IS NULL ORDER BY position LIMIT 6")).rows.map(r=>r.key);
    if(!open.length)return [];
    return [`This task has no milestone. Read the "Belongs if" and "Not in it" rules with milestones.list (${open.join(", ")}) and suggest one with milestones.suggest, or say it fits none. When your sponsor named the milestone, place it yourself with milestones.place or patch.milestoneId.`];
}
/** The fixed titles the decision tracking and preparation forms write. Only these are told apart by their linked
 *  decision; any other title follows the usual duplicate check. */
const GENERIC_DECISION_TITLES=["Get the linked decision agreed","Prepare decision review"];
export async function createTask(actor:Actor,input:unknown) {
    const args=createTaskInput.parse(input);
    // The receipt is keyed on the request as sent; the stored text is the normalized one.
    const requested=structuredClone(args);
    storeCurrentWording(args.patch);
    if(!canReadTaskContext(actor)&&(args.patch.contextLinks?.length||args.patch.evidenceLinks?.length))fail("FORBIDDEN","Documentation grant required for context pins");
    return transaction(async tx=> {
        const board=await getBoard(tx,actor,args.boardId,true);
        // Read live inside the write, so a grant removed after the request arrived is honoured here too.
        refuseHiddenDecisionWrites(await actorReadsDocuments(tx,actor),args.decisions,args.patch.externalLinks);
        return receipt(tx,actorId(actor),"tasks.create",args.idempotencyKey,requested,async()=>{
            if(board.schema_version!==args.schemaVersion) fail("SCHEMA_CONFLICT","Reload board schema",{schemaVersion:board.schema_version});
            // Before anything is written, compare the title with the board's open tasks. A close title match holds the
            // save until the caller says, per matched task, why this is different work; a match on the wording only warns.
            // The check lives here so a script, an agent calling tasks.create directly and the browser all meet it.
            // Email intake and schedules create through createTaskTx and are not held.
            const closed=board.definition.statuses.filter(s=>s.category==="done"||s.category==="canceled").map(s=>s.id);
            const {held,similar}=args.patch.title?findDuplicates({title:args.patch.title,description:args.patch.description},await openCandidates(tx,board.id,closed,args.patch.parentId)):{held:[],similar:[]};
            // A task created for a decision repeats the generic tracking wording on purpose. It duplicates only an open task
            // linked to the same decision; one tracking another decision is different work.
            if(args.decisions?.length&&held.length&&GENERIC_DECISION_TITLES.includes(args.patch.title??"")){
                const own=new Set<string>();for(const ref of args.decisions)own.add((await resolveDecision(tx,ref.decision)).id);
                const linked=(await tx.query("SELECT task_id::text AS task_id,proposal_id::text AS proposal_id FROM pact.task_decisions WHERE task_id=ANY($1::uuid[])",[held.map(h=>h.id)])).rows as {task_id:string;proposal_id:string}[];
                const sameDecision=(taskId:string)=>linked.some(l=>l.task_id===taskId&&own.has(l.proposal_id));
                const tracking=(taskId:string)=>linked.some(l=>l.task_id===taskId);
                held.splice(0,held.length,...held.filter(h=>sameDecision(h.id)||!tracking(h.id)).map(h=>({...h,sameDecision:sameDecision(h.id)})));
            }
            const missing=unexplained(held,args.notDuplicate);
            if(missing.length){
                const named=missing.slice(0,5).map(m=>`${m.key} "${m.title}"`).join(", ");
                const example=JSON.stringify(Object.fromEntries(missing.slice(0,3).map(m=>[m.key,"why this is different work"])));
                fail("POSSIBLE_DUPLICATE",`This title closely matches open ${missing.length===1?"task":"tasks"} ${named}${missing.length>5?` and ${missing.length-5} more`:""}. If it is the same work, update or comment on that task instead. If it is different work, send the same create again with notDuplicate ${example}, giving a reason for each.`,{matches:missing,similar});
            }
            const task=await createTaskTx(tx,actor,board,args.patch,args.decisions,args.blockedBy,held.length?acknowledged(held,args.notDuplicate):undefined,args.scopeRequest);
            const hints=[...task.hints??[],...taskHints(task.data),...await milestoneHint(tx,actor,board,task)];
            return {...task,...(hints.length?{hints}:{}),...(similar.length?{similar}:{})};
        });
    });
}
export async function updateTask(actor:Actor,input:unknown) {
    const args=updateTaskInput.parse(input);
    if(!canReadTaskContext(actor)&&(args.patch.contextLinks?.length||args.patch.evidenceLinks?.length))fail("FORBIDDEN","Documentation grant required for context pins");
    return transaction(async tx=>{
        const board=await getBoard(tx,actor,args.boardId,true);
        // Read live inside the write: a key whose access was removed after its request arrived must not set decision
        // links, nor have its links edit treated as the task's full decision set.
        const seesDecisions=await actorReadsDocuments(tx,actor);
        refuseHiddenDecisionWrites(seesDecisions,args.decisions,args.patch.externalLinks);
        return receipt(tx,actorId(actor),"tasks.update",args.idempotencyKey,args,async()=>{
            if(board.schema_version!==args.schemaVersion) fail("SCHEMA_CONFLICT","Reload board schema",{schemaVersion:board.schema_version});
            const task:Task=(await tx.query("SELECT * FROM pact.tasks WHERE id=$1 AND board_id=$2 FOR UPDATE",[args.taskId,board.id])).rows[0];
            if(!task) fail("NOT_FOUND","Task not found");
            if(task.version!==args.expectedVersion) fail("VERSION_CONFLICT","Task changed; reload before reapplying",{current:task});
            const data={...task.data,...args.patch,customValues:{...task.data.customValues,...args.patch.customValues}};
            storeCurrentWording(data);
            // A caller that cannot see decision links rewrites only the links it can see; the decision links it never
            // read stay where they are, rather than being dropped because they were missing from its list.
            if(!seesDecisions&&args.patch.externalLinks)data.externalLinks=[...args.patch.externalLinks,...(task.data.externalLinks??[]).filter(isDecisionLink)];
            await validateTask(tx,board,data,task.data,task.id);
            const placement=await settlePlacement(tx,actor,data,task.data,args.patch.milestoneId!==undefined,args.scopeRequest);
            // Decision links are rows, so they move before the version check: a task whose only change is what it
            // waits on still earns a new version and an event, and its change: entries follow the rows.
            const intended=seesDecisions?intendedDecisions(args.decisions,args.patch.externalLinks):undefined;
            const previousDecisions=intended===undefined?[]:await decisionsForTask(tx,task.id);
            const moved=intended===undefined?{touched:false}:await syncDecisions(tx,actor,task.id,intended);
            const decisions=await decisionsForTask(tx,task.id);
            // Blocking tasks are rows too and move the same way: a save that only changes what the task waits on
            // still earns a new version and an event naming the set before and after.
            const blockers=args.blockedBy===undefined?undefined:await syncBlockers(tx,actor,board.id,task,args.blockedBy);
            if(intended!==undefined)data.externalLinks=linksWithDecisions(data.externalLinks,decisions);
            // Judged against the milestone the task is in after this edit, so a restore that also moves the task is checked where it lands.
            const archiving=await settleArchive(tx,actor,{id:task.id,archived:task.archived,data},args.archived ?? task.archived);
            placement.hints.push(...archiving.hints);
            const archived=archiving.archived;
            const blockersRemoved=!archived&&await reconcileTaskStatus(tx,board.definition,task.id,data,task.data,
                !!blockers?.before.length||previousDecisions.some(d=>d.blocking));
            applyOffer(board.definition,data,args.patch,task.data);
            if(stable(data)===stable(task.data) && archived===task.archived && !moved.touched && !blockers?.touched) {
                // Nothing on the task changed, but a held placement may still have asked for a scope request.
                await recordPlacement(tx,actor,task,placement);
                return {...task,...(decisions.length?{decisions}:{}),...(placement.hints.length?{hints:placement.hints}:{})};
            }
            if(data.statusId!==task.data.statusId) data.completedAt=board.definition.statuses.find(o=>o.id===data.statusId)?.category==="done" ? new Date().toISOString() : null;
            if(archived!==task.archived) data.archivedBy=archived ? actorId(actor) : null;
            data.updatedBy=actorId(actor);
            const result=(await tx.query("UPDATE pact.tasks SET data=$1,archived=$2,version=version+1,updated_at=now() WHERE id=$3 RETURNING *",[JSON.stringify(data),archived,task.id])).rows[0];
            if(decisions.length)result.decisions=decisions;
            await event(tx,actor,board.id,task.id,"tasks.update",{before:task.data,after:data,archived,version:result.version,...(blockersRemoved?{blockersRemoved:true}:{}),...(moved.touched?{decisions:moved}:{}),...(blockers?.touched?{blockedBy:{before:blockers.before,after:blockers.after}}:{}),...((placement.from!==placement.to||archived!==task.archived)?delegation(actor):{})});
            if(data.statusId!==task.data.statusId||archived!==task.archived)await releaseTasksBlockedBy(tx,actor,board,task.id);
            await recordPlacement(tx,actor,result,placement);
            if(archiving.record)await recordArchive(tx,actor,result,archiving.record);
            // Advice only when the wording changed, so a status click never lectures.
            const wording=args.patch.title===undefined&&args.patch.description===undefined&&(args.patch.checklist?.length??0)<=(task.data.checklist?.length??0)?[]
                :taskHints(data,!!(await tx.query("SELECT 1 FROM pact.tasks WHERE data->>'parentId'=$1 LIMIT 1",[task.id])).rowCount);
            const hints=[...placement.hints,...wording];
            return hints.length?{...result,hints}:result;
        });
    });
}
export const bulkUpdateInput=z.object({items:z.array(z.unknown()).min(1).max(100)}).strict();
export async function bulkUpdate(actor:Actor,input:unknown) {
    const args=bulkUpdateInput.parse(input);
    const results=[];
    // Each item names its own task by ID or key, and one that cannot be resolved fails alone.
    for(const item of args.items) { try { results.push({ok:true,result:await updateTask(actor,await resolveTaskReference(actor,item))}); } catch(error) { results.push({ok:false,error:error instanceof Error ? {code:"code" in error ? error.code : "VALIDATION_ERROR",message:error.message,details:"details" in error ? error.details : undefined} : {code:"DEPENDENCY_UNAVAILABLE"}}); } }
    return results;
}
export async function readBoards(tx:Pick<Transaction,"query">,actor:Actor) {
    const allowed=actor.keyId?await keyBoardIds(tx,actor.keyId):null;
    return (await tx.query<Board>("SELECT * FROM pact.boards WHERE $1::text[] IS NULL OR id::text=ANY($1) ORDER BY name,id",[allowed])).rows;
}
export async function boards(actor:Actor) {
    return transaction(async tx=>{
        await authorize(tx,actor);
        return readBoards(tx,actor);
    });
}
export async function createBoard(actor:Actor,input:unknown) {
    const args=createBoardInput.parse(input);
    try { Temporal.Now.zonedDateTimeISO(args.timezone); } catch { fail("VALIDATION_ERROR","Invalid IANA timezone"); }
    return transaction(async tx=>{
        await authorize(tx,actor,true,undefined,true,"tasks","boards:manage");
        return receipt(tx,actorId(actor),"boards.create",args.idempotencyKey,args,async()=>{
            const board=(await tx.query("INSERT INTO pact.boards(id,key,name,timezone,definition,task_prefix) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",[id(),args.key,args.name,args.timezone,JSON.stringify(defaults),args.taskPrefix??args.key])).rows[0];
            // The key that made a board can use it. A key granted every board already reaches it.
            if(actor.keyId)await tx.query("UPDATE api_keys SET board_ids=COALESCE(board_ids,'[]'::jsonb)||jsonb_build_array($2::text),updated_at=now() WHERE key_id=$1 AND NOT all_boards",[actor.keyId,board.id]);
            await event(tx,actor,board.id,null,"boards.create",{name:args.name}); return board;
        });
    });
}
export async function configureBoard(actor:Actor,input:unknown) {
    const args=configureBoardInput.parse(input);
    if(args.timezone!==undefined) {
        try {
            // Temporal also accepts fixed offsets; board settings require a named zone.
            if(/^[+-]/.test(args.timezone))throw new RangeError("Named timezone required");
            Temporal.Now.zonedDateTimeISO(args.timezone);
        } catch { fail("VALIDATION_ERROR","Invalid IANA timezone"); }
    }
    return transaction(async tx=>{
        await authorize(tx,actor,true,args.boardId,true,"tasks","boards:manage");
        const board:Board=(await tx.query("SELECT * FROM pact.boards WHERE id=$1 FOR UPDATE",[args.boardId])).rows[0];
        if(!board) fail("NOT_FOUND","Board not found");
        return receipt(tx,actorId(actor),"boards.configure",args.idempotencyKey,args,async()=>{
            if(board.schema_version!==args.expectedSchemaVersion) fail("SCHEMA_CONFLICT","Board schema changed");
            const next=args.definition ?? board.definition;
            for(const set of [next.fields,next.statuses,next.types,next.priorities,...next.fields.map(f=>f.options)]) if(new Set(set.map(v=>v.id)).size!==set.length) fail("VALIDATION_ERROR","Duplicate field or option ID");
            // Stored tasks, views, schedules and email routes name statuses, types and priorities by ID, so like fields they retire rather than disappear.
            // A task that names none starts with the first active one (startingOptions), so each list keeps one.
            for(const [list,label] of [["statuses","status"],["types","type"],["priorities","priority"]] as const) {
                for(const option of board.definition[list]) if(!next[list].some(o=>o.id===option.id)) fail("VALIDATION_ERROR",`Retire the ${label} ${option.label} instead of removing it`);
                if(!next[list].some(o=>!o.retired)) fail("VALIDATION_ERROR",`Keep at least one active ${label}`);
            }
            for(const old of board.definition.fields) {
                const current=next.fields.find(f=>f.id===old.id);
                if(!current || current.type!==old.type) fail("VALIDATION_ERROR","Retire fields instead of removing or changing their type");
                for(const option of old.options) if(!current.options.some(o=>o.id===option.id)) fail("VALIDATION_ERROR","Retire options instead of removing them");
            }
            // Validate every existing row before committing a schema change. Required defaults backfill atomically.
            const tasks:Task[]=(await tx.query("SELECT * FROM pact.tasks WHERE board_id=$1 FOR UPDATE",[board.id])).rows;
            const nextBoard={...board,definition:next};
            for(const task of tasks) {
                const data=structuredClone(task.data);
                await validateTask(tx,nextBoard,data,task.data);
                if(stable(data)!==stable(task.data)) {
                    await tx.query("UPDATE pact.tasks SET data=$1,version=version+1,updated_at=now() WHERE id=$2",[JSON.stringify(data),task.id]);
                    await event(tx,actor,board.id,task.id,"tasks.schema-backfill",{before:task.data,after:data});
                }
            }
            // The guide is prose for whoever works the board, not part of the task schema: a save that changes only the
            // guide keeps schema_version, so agents mid-write are not sent back to reload the board.
            const guide=args.guide===undefined?board.guide??"":args.guide.replace(/\r\n/g,"\n").trim();
            const guideChanged=guide!==(board.guide??"");
            const schemaChanged=args.definition!==undefined||args.archived!==undefined||args.taskPrefix!==undefined||args.timezone!==undefined||args.name!==undefined||!guideChanged;
            const result=(await tx.query(`UPDATE pact.boards SET definition=$1,archived=$2,task_prefix=$3,timezone=$5,name=$6,guide=$7${guideChanged?",guide_updated_at=now()":""}${schemaChanged?",schema_version=schema_version+1":""} WHERE id=$4 RETURNING *`,[JSON.stringify(next),args.archived ?? board.archived,args.taskPrefix ?? board.task_prefix,board.id,args.timezone ?? board.timezone,args.name ?? board.name,guide])).rows[0];
            // A board's prefix is part of every key it issues, so changing it rewrites those keys in place.
            if(args.taskPrefix && args.taskPrefix!==board.task_prefix) await tx.query("SELECT pact.rekey()");
            if(args.archived) await tx.query("UPDATE pact.schedules SET paused=true,version=version+1 WHERE board_id=$1",[board.id]);
            await event(tx,actor,board.id,null,"boards.configure",{before:board,after:result}); return result;
        });
    });
}

function value(task:Task,field:string):unknown { return field==="milestone" ? task.milestone?.key ?? null : field==="decisions" ? (task.decisions??[]).map(d=>d.decisionKey) : field==="id" ? task.id : field==="key" ? Number(/(\d+)$/.exec(task.task_key)?.[1]) : field==="createdAt" ? new Date(task.created_at).toISOString() : field==="updatedAt" ? new Date(task.updated_at).toISOString() : field.startsWith("custom:") ? task.data.customValues?.[field.slice(7)] : task.data[field as keyof TaskData]; }
/** createdBy is the audit actor that made the task (user:<id>, agent:<id> or key:<keyId>:<userId>). It is read-only: no patch can set it. */
const coreFields=["id","title","type","statusId","priorityId","assigneeId","parentId","createdBy","startDate","dueDate","reviewOn"];
/** Row timestamps and the task key. They order results and narrow them, so a caller can read back a known set of
 *  tasks (key eq or in) or what changed since a moment (createdAt or updatedAt before or after); they never group. */
export const timestampFields=["createdAt","updatedAt"];
const rowFields=["key",...timestampFields];
const rowFilterOps:Record<string,string[]>={key:["eq","in"],createdAt:["before","after"],updatedAt:["before","after"]};
/** blocksPriority orders tasks by the most urgent open task each one holds up. It is a ranking, not a value to match. */
const sortOnlyFields=["blocksPriority"];
/** A timestamp filter takes a date (midnight UTC) or a date and time with its offset. */
export function filterInstant(value:unknown):string {
    const text=typeof value==="string"?value.trim():"";
    const instant=/^\d{4}-\d{2}-\d{2}$/.test(text)?`${text}T00:00:00Z`:text;
    if(!/^\d{4}-\d{2}-\d{2}T/.test(instant)||Number.isNaN(Date.parse(instant))) fail("VALIDATION_ERROR",`Timestamp filters take a date such as 2026-11-05 or a date and time such as 2026-11-05T16:00:00Z, not ${JSON.stringify(value??null)}`);
    return new Date(instant).toISOString();
}
/** A key filter names tasks by key or ID, up to 200 of them, so one export can carry a whole batch. */
export function filterKeys(value:unknown,op:string):string[] {
    const refs=op==="in"?value:[value];
    if(!Array.isArray(refs)||refs.length>200||refs.some(ref=>typeof ref!=="string"||!ref.trim())) fail("VALIDATION_ERROR","key filter needs a task key, or with in an array of at most 200 task keys or IDs");
    return (refs as string[]).map(ref=>ref.trim());
}
/** Decisions and blocking tasks are rows joined to the task, not a value inside it, so they narrow a list but cannot
 *  group one. blocks also orders a list, by how many open tasks each task holds up. */
export const relationFields=["decisions","blockedBy","blocks","milestone"];
const sortableRelations=["blocks"];
export function validateQuery(board:Board,args:TaskQuery) {
    for(const field of [...args.filters.map(f=>f.field),...(args.group?[args.group]:[])]) if(sortOnlyFields.includes(field)) fail("VALIDATION_ERROR",`${field} can sort results but cannot filter or group them`);
    for(const f of args.filters) if(rowFields.includes(f.field)&&!rowFilterOps[f.field].includes(f.op)) fail("VALIDATION_ERROR",`${f.field} filters support ${rowFilterOps[f.field].join(" and ")}`);
    if(args.group&&rowFields.includes(args.group)) fail("VALIDATION_ERROR",`${args.group} can sort and filter results but cannot group them`);
    for(const field of args.sorts.map(s=>s.field)) if(relationFields.includes(field)&&!sortableRelations.includes(field)) fail("VALIDATION_ERROR",`${field} can filter results but cannot sort or group them`);
    if(args.group&&relationFields.includes(args.group)) fail("VALIDATION_ERROR",`${args.group} can filter results but cannot group them`);
    for(const field of [...args.filters.map(f=>f.field),...args.sorts.map(s=>s.field),...(args.group?[args.group]:[])]) {
        if(coreFields.includes(field) || sortOnlyFields.includes(field) || rowFields.includes(field) || relationFields.includes(field)) continue;
        const custom=board.definition.fields.find(f=>`custom:${f.id}`===field);
        if(!custom || custom.retired) fail("SCHEMA_CONFLICT",`Repair view field: ${field}`);
    }
    if(args.group && !["statusId","type","assigneeId","createdBy"].includes(args.group) && !board.definition.fields.some(f=>`custom:${f.id}`===args.group && f.type==="single-select")) fail("VALIDATION_ERROR","Unsupported grouping field");
}
function compare(a:unknown,b:unknown) { if(a==null) return b==null?0:1; if(b==null)return -1; return typeof a==="number" && typeof b==="number" ? a-b : String(a).localeCompare(String(b),"en"); }
export function selectTasks(tasks:Task[],board:Board,args:TaskQuery,subject:string,now=Temporal.Now.instant(),refs=new Set([subject])) {
    validateQuery(board,args);
    const today=now.toZonedDateTimeISO(board.timezone).toPlainDate(); const monday=today.subtract({days:today.dayOfWeek-1}).toString();const sunday=today.add({days:7-today.dayOfWeek}).toString();
    const filtered=tasks.filter(task=>{
        const d=task.data;const terminal=["done","canceled"].includes(board.definition.statuses.find(o=>o.id===d.statusId)?.category ?? "");
        if(task.archived!==args.archived) return false;
        if(args.search && !`${d.title} ${d.description}`.toLowerCase().includes(args.search.toLowerCase()))return false;
        if((args.view==="my"||args.view==="my-open") && d.assigneeId!==subject || args.view==="my-open" && terminal || args.view==="bugs" && d.type!=="bug" || args.view==="requests" && d.type!=="request" || args.view==="unassigned" && (d.assigneeId!=null||(task.availability?.live??d.availableTo?.length)) || args.view==="available" && !canTake(board.definition,task,refs))return false;
        if(args.view==="week" && (terminal || !d.dueDate || d.dueDate<monday || d.dueDate>sunday))return false;
        if(args.view==="overdue" && (terminal || !d.dueDate || d.dueDate>=today.toString()))return false;
        if(args.view==="review" && (terminal || !d.reviewOn || d.reviewOn>today.toString()))return false;
        return args.filters.every(f=>{
            if(f.field==="key"){const refs=filterKeys(f.value,f.op).map(ref=>ref.toUpperCase());return refs.includes(task.task_key.toUpperCase())||refs.includes(task.id.toUpperCase());}
            if(timestampFields.includes(f.field)){const at=Date.parse(String(value(task,f.field))),bound=Date.parse(filterInstant(f.value));return f.op==="before"?at<bound:at>bound;}
            const v=value(task,f.field);switch(f.op){case "eq":return stable(v)===stable(f.value);case "in":return Array.isArray(f.value)&&f.value.some(x=>Array.isArray(v)?v.includes(x):stable(x)===stable(v));case "empty":return v==null||v===""||Array.isArray(v)&&v.length===0;case "before":return v!=null&&compare(v,f.value)<0;case "after":return v!=null&&compare(v,f.value)>0;case "contains":return String(v??"").toLowerCase().includes(String(f.value??"").toLowerCase());}});
    });
    return filtered.sort((a,b)=>{for(const s of args.sorts){const c=compare(value(a,s.field),value(b,s.field));if(c)return s.direction==="asc"?c:-c;}return compare(value(a,"key"),value(b,"key"))||a.id.localeCompare(b.id);});
}
export async function listTasks(actor:Actor,input:unknown) {
    const args=listTasksInput.parse(input);
    return transaction(async tx=>{
        const board=await getBoard(tx,actor,args.boardId);
        const binding=hash({actor:actorId(actor),forMember:args.forMember,boardId:board.id,schema:board.schema_version,query:{...args.query,cursor:undefined},...(args.nested?{nested:true}:{})});
        let offset=0;
        if(args.query.cursor) {const cursor=z.object({offset:z.number().int().nonnegative(),binding:z.string()}).strict().parse(decodeCursor(args.query.cursor));if(cursor.binding!==binding)fail("VALIDATION_ERROR","Cursor does not match this query");offset=cursor.offset;}
        const refs=await callerRefs(tx,actor);
        const audience=args.forMember===undefined?refs:await memberRefs(tx,args.forMember);
        const sql=taskQuerySQL(board,args.query,args.forMember??actor.agentId??actor.userId!,audience);
        const terminal=board.definition.statuses.filter(s=>["done","canceled"].includes(s.category)).map(s=>s.id);
        const n=sql.params.length;
        const columns=`t.*,${liveOfferSQL("t.data->'availableTo'")} AS live_offer,(SELECT p.task_key FROM pact.tasks p WHERE p.id=(t.data->>'parentId')::uuid AND p.board_id=t.board_id) AS parent_key`;
        // Nested, the page is made of top-level rows and every matching subtask rides along under its parent, so
        // paging and grouping never split a family. A parent the view leaves out still heads the rows of its matching
        // subtasks, marked context: it is shown for orientation and is not itself a match.
        const matches=`WITH m AS (SELECT t.* FROM pact.tasks t WHERE ${sql.where})`;
        const roots=`${matches}, r AS (
            SELECT t.*,false AS context FROM m t WHERE NOT EXISTS (SELECT 1 FROM pact.tasks p WHERE p.id::text=t.data->>'parentId' AND p.board_id=t.board_id)
            UNION ALL
            SELECT t.*,true AS context FROM pact.tasks t WHERE t.board_id=$1 AND t.id::text IN (SELECT c.data->>'parentId' FROM m c) AND NOT EXISTS (SELECT 1 FROM m WHERE m.id=t.id))`;
        // Restrict the aggregate to the selected page, retaining the list's order after the join.
        const withCounts=(page:string)=>`WITH page AS MATERIALIZED (${page}), counts AS (
            SELECT c.data->>'parentId' AS parent,count(*)::int AS subtask_total,
                count(*) FILTER(WHERE c.status_id=ANY($${n+1}::text[]))::int AS subtask_done
            FROM pact.tasks c WHERE NOT c.archived AND c.data->>'parentId' IN (SELECT id::text FROM page)
            GROUP BY c.data->>'parentId'
        ) SELECT t.*,counts.subtask_total,counts.subtask_done FROM page t
            LEFT JOIN counts ON counts.parent=t.id::text ORDER BY ${sql.order}`;
        const pageSql=args.nested
            ?`${roots} SELECT ${columns},count(*) OVER()::int AS result_total,(SELECT count(*) FROM m)::int AS match_total FROM r t`
            :`SELECT ${columns},count(*) OVER()::int AS result_total FROM pact.tasks t WHERE ${sql.where}`;
        const result=await tx.query(withCounts(`${pageSql} ORDER BY ${sql.order} LIMIT $${n+2} OFFSET $${n+3}`),[...sql.params,terminal,args.query.limit,offset]);
        const total=result.rows[0]?.result_total??0,matchTotal=result.rows[0]?.match_total??0;
        const shape=({result_total,match_total,subtask_total,subtask_done,context,live_offer,...task}:Record<string,unknown>)=>({...task,availability:{live:live_offer},...(subtask_total?{subtasks:{total:subtask_total,done:subtask_done}}:{}),...(context?{context:true}:{})}) as Task;
        const data:Task[]=result.rows.map(shape);
        const nestedSubtasks:Task[]=args.nested&&data.some(task=>task.subtasks)
            ?(await tx.query(withCounts(`${matches} SELECT ${columns} FROM m t WHERE t.data->>'parentId'=ANY($${n+2}::text[])`),[...sql.params,terminal,data.filter(task=>task.subtasks).map(task=>task.id)])).rows.map(shape)
            :[];
        const rows=[...data,...nestedSubtasks];
        await attachMilestones(tx,rows);
        const page={data,...(args.nested?{nestedSubtasks,matchTotal}:{}),total,nextCursor:offset+data.length<total?encodeCursor({binding,offset:offset+data.length}):null,consistency:"Live results; concurrent edits can move rows between pages",schemaVersion:board.schema_version};
        // Retain full task identity and text until the operation has applied legacy title redaction.
        if(args.summary)return {...page,summary:true};
        for(const task of rows)task.availability={...task.availability,canTake:canTake(board.definition,task,refs)};
        // What each row waits on, for the whole page in one query. A board that uses no decisions pays nothing.
        const linked=await decisionsFor(tx,rows.map(task=>task.id));
        if(rows.length){
            const development=(await tx.query(`SELECT l.task_id,count(*)::int AS total,
                count(*) FILTER(WHERE p.data->>'state'='merged' AND p.verified_at>now()-interval '15 minutes' AND r.error IS NULL)::int AS merged,
                count(*) FILTER(WHERE p.data ? 'unavailable' OR p.verified_at IS NULL OR p.verified_at<=now()-interval '15 minutes' OR r.error IS NOT NULL)::int AS unverified
                FROM pact.development_links l JOIN pact.repositories r ON r.id=l.repository_id AND r.enabled
                LEFT JOIN pact.pull_requests p ON p.repository_id=r.id AND p.number=l.number
                WHERE l.task_id=ANY($1::uuid[]) GROUP BY l.task_id`,[rows.map(t=>t.id)])).rows;
            const byTask=new Map(development.map(d=>[d.task_id,d]));
            for(const task of rows){const d=byTask.get(task.id);if(d)task.development={total:d.total,merged:d.merged,unverified:d.unverified};}
        }
        for(const task of rows){const decisions=linked.get(task.id);if(decisions)task.decisions=decisions;}
        // What each row waits on and what it holds up. Every row carries blocking, so a caller can rank by it.
        const blockers=await blockersForPage(tx,board.definition,rows.map(task=>task.id));
        for(const task of rows){task.blocking=blockers.blocking.get(task.id)??{open:0,highestPriorityId:null};task.blockedBy=blockers.blockedBy.get(task.id)??[];}
        return page;
    });
}
async function attachMilestones(tx:Transaction,rows:Task[]) {
    if(!rows.length)return;
    const found=(await tx.query(`SELECT t.id AS task_id,m.id,m.key,m.title,m.status,m.locked_at IS NOT NULL AS locked,t.milestone_id IS NULL AS inherited FROM pact.tasks t
        JOIN pact.milestones m ON m.id=${effectiveMilestoneSQL()}
        WHERE t.id=ANY($1::uuid[])`,[rows.map(t=>t.id)])).rows;
    const byTask=new Map(found.map(({task_id,...m})=>[task_id,m]));
    for(const task of rows)task.milestone=byTask.get(task.id)??null;
}
export async function getTask(actor:Actor,input:unknown) {
    const args=getTaskInput.parse(input);
    return transaction(async tx=>{
        const board=await getBoard(tx,actor,args.boardId);
        const task=(await tx.query("SELECT * FROM pact.tasks WHERE id=$1 AND board_id=$2",[args.taskId,args.boardId])).rows[0];if(!task)fail("NOT_FOUND","Task not found");
        const comments=await readTaskHistory(tx,actor,task.id,"comments",args.historyLimit);
        const activity=await readTaskHistory(tx,actor,task.id,"activity",args.historyLimit);
        const contextLinks:NonNullable<TaskData["contextLinks"]>=task.data.contextLinks??[];
        const records=contextLinks.length?(await tx.query("SELECT id,title,revision,EXISTS(SELECT 1 FROM pact.proposals WHERE record_id=r.id AND kind='conflict' AND state='open') AS conflicted FROM pact.records r WHERE id=ANY($1::uuid[])",[contextLinks.map(pin=>pin.recordId)])).rows:[];
        const byId=new Map(records.map(record=>[record.id,record]));
        const pins=contextLinks.map(pin=>{const record=byId.get(pin.recordId);return {...pin,title:record?.title??null,newerRevision:record?.revision>pin.revision?record.revision:null,conflicted:record?.conflicted??false};});
        const summary="id,task_key,title,status_id AS \"statusId\",assignee_id AS \"assigneeId\",data->>'priorityId' AS \"priorityId\",data->>'dueDate' AS \"dueDate\",version,archived";
        const parent:TaskSummary|null=task.data.parentId?(await tx.query(`SELECT ${summary} FROM pact.tasks WHERE id=$1 AND board_id=$2`,[task.data.parentId,args.boardId])).rows[0]??null:null;
        const subtasks:TaskSummary[]=(await tx.query(`SELECT ${summary} FROM pact.tasks WHERE data->>'parentId'=$1 AND board_id=$2 ORDER BY task_number`,[task.id,args.boardId])).rows;
        const decisions=await decisionsForTask(tx,task.id);
        await attachMilestones(tx,[task]);
        const attachments=await listAttachments(tx,task.id);
        const {blockedBy,blocks}=await linkedTasks(tx,board.definition,task.id);
        const review=await reviewState(tx,actor,board,task);
        return {...task,availability:{live:await liveOffer(tx,task.data.availableTo??[]),canTake:canTake(board.definition,task,await callerRefs(tx,actor)),availableTo:review.availableTo},review,comments:comments.data,activity:activity.data,commentsNextCursor:comments.nextCursor,activityNextCursor:activity.nextCursor,pins,parent,subtasks,decisions,blockedBy,blocks,attachments,attach:uploadContract(publicOrigin(),args.boardId,task.id)};
    });
}

export const taskHistoryInput=z.object({boardId:z.string().uuid(),taskId:z.string().uuid(),kind:historyKind,limit:z.number().int().min(1).max(100).default(50),cursor:z.string().max(10000).optional()}).strict();
export async function taskHistory(actor:Actor,input:unknown) {
    const args=taskHistoryInput.parse(input);
    return transaction(async tx=>{
        await getBoard(tx,actor,args.boardId);
        if(!(await tx.query("SELECT 1 FROM pact.tasks WHERE id=$1 AND board_id=$2",[args.taskId,args.boardId])).rowCount)fail("NOT_FOUND","Task not found");
        return readTaskHistory(tx,actor,args.taskId,args.kind,args.limit,args.cursor);
    });
}
