import { parse } from "csv-parse/sync";
import { z } from "zod";
import { transaction,fail,hash,receipt,id } from "../db";
import { actorId,type Actor } from "../identity";
import { getBoard,validateTask,createTaskTx,event } from "./service";
import { taskPatch,newTask,url } from "./contracts";
const mappingSchema=z.object({idColumn:z.string(),titleColumn:z.string(),statusColumn:z.string().optional(),assigneeColumn:z.string().optional(),dueColumn:z.string().optional(),parentColumn:z.string().optional(),priorityColumn:z.string().optional(),infoColumn:z.string().optional(),createdColumn:z.string().optional(),statuses:z.record(z.string(),z.string()).prefault({}),priorities:z.record(z.string(),z.string()).prefault({}),users:z.record(z.string(),z.string()).prefault({})}).strict();
const updatesMappingSchema=z.object({itemIdColumn:z.string().default("Item ID"),authorColumn:z.string().default("User"),createdAtColumn:z.string().default("Created At"),bodyColumn:z.string().default("Update Content"),postIdColumn:z.string().default("Post ID"),parentPostIdColumn:z.string().optional(),assetsColumn:z.string().optional()}).strict();
export const mondayImportInput=z.object({boardId:z.string().uuid(),sourceBoardId:z.string().regex(/^\d+$/),csv:z.string().max(1000000),updatesCsv:z.string().max(1000000).optional(),updatesMapping:updatesMappingSchema.prefault({}),archiveUrl:url,mapping:mappingSchema,reviewedHash:z.string().optional(),idempotencyKey:z.string().optional()}).strict();
type Update={legacyId:string;postId:string;parentPostId:string|null;author:string;createdAt:string;body:string;assets:string|null};
const splitOwners=(value:string)=>value.split(",").map(v=>v.trim()).filter(Boolean);
/** Comment text that keeps the original author, time and post identity readable without inventing a PACT identity for them. */
export function updateCommentBody(update:Update){
    const parts=[`${update.author} wrote in Monday on ${update.createdAt}`+(update.parentPostId?` (reply to post ${update.parentPostId})`:"")+`:`,"",update.body.trim()||"(empty update)"];
    if(update.assets)parts.push("",`Attachments remain in the Monday archive (asset IDs ${update.assets}).`);
    return parts.join("\n");
}
export async function mondayImport(actor:Actor,input:unknown){
    const args=mondayImportInput.parse(input);
    const raw:Record<string,string>[]=parse(args.csv,{columns:true,skip_empty_lines:true,bom:true,max_record_size:100000});
    if(raw.length>10000)fail("VALIDATION_ERROR","Import at most 10,000 rows per reviewed batch");
    const rawUpdates:Record<string,string>[]=args.updatesCsv?parse(args.updatesCsv,{columns:true,skip_empty_lines:true,bom:true,max_record_size:100000}):[];
    if(rawUpdates.length>10000)fail("VALIDATION_ERROR","Import at most 10,000 updates per reviewed batch");
    return transaction(async tx=>{
        const board=await getBoard(tx,actor,args.boardId,!!args.reviewedHash,true);
        const rows:{legacyId:string;data:z.infer<typeof taskPatch>;parentId:string|null;owners:string[];coOwnerIds:string[];createdOn:string|null;issues:string[];exists:boolean}[]=[];
        const seen=new Set<string>();
        for(const row of raw){
            const m=args.mapping,legacyId=row[m.idColumn]?.trim();const issues:string[]=[];
            if(!legacyId||!/^\d+$/.test(legacyId)||seen.has(legacyId))issues.push("Missing, invalid or duplicate Monday item ID");
            seen.add(legacyId);
            // Monday allows several owners; PACT has one assignee. The first mapped owner is assigned, the rest follow the task.
            const owners=m.assigneeColumn?splitOwners(row[m.assigneeColumn]??""):[];
            for(const owner of owners)if(!m.users[owner])issues.push(`Unmapped user: ${owner}. ${owners[0]===owner?"Task remains unassigned.":"Co-owner is recorded by name only."}`);
            const mappedOwners=owners.map(o=>m.users[o]).filter(Boolean);
            const status=m.statusColumn?row[m.statusColumn]?.trim():"";
            if(status&&!m.statuses[status])issues.push(`Unmapped status: ${status}`);
            const priority=m.priorityColumn?row[m.priorityColumn]?.trim():"";
            if(priority&&!m.priorities[priority])issues.push(`Unmapped priority: ${priority}`);
            const info=m.infoColumn?row[m.infoColumn]?.trim():"";
            const infoLinks=/^https?:\/\/\S+$/i.test(info)&&url.safeParse(info).success?[{provider:"other" as const,url:info}]:[];
            if(info&&!infoLinks.length)issues.push("Info column is not an HTTP link; retained in legacy metadata only");
            const candidate={...newTask(),title:row[m.titleColumn]?.trim(),statusId:status?m.statuses[status]:"todo",priorityId:priority?m.priorities[priority]??"normal":"normal",assigneeId:mappedOwners[0]??null,dueDate:m.dueColumn?row[m.dueColumn]?.trim()||null:null,description:info&&!infoLinks.length?info:"",externalLinks:[...infoLinks,{provider:"other" as const,url:args.archiveUrl}]};
            const parsed=taskPatch.safeParse(candidate);
            if(!parsed.success)issues.push(...parsed.error.issues.map(i=>`${i.path.join(".")}: ${i.message}`));
            if(parsed.success)try{await validateTask(tx,board,parsed.data);}catch(e){issues.push(e instanceof Error?e.message:"Invalid task");}
            const exists=!!(await tx.query("SELECT 1 FROM pact.tasks WHERE legacy_source=$1 AND legacy_id=$2",[`monday:${args.sourceBoardId}`,legacyId??""])).rowCount;
            rows.push({legacyId:legacyId??"",data:parsed.success?parsed.data:{},parentId:m.parentColumn?row[m.parentColumn]||null:null,owners,coOwnerIds:mappedOwners.slice(1),createdOn:m.createdColumn?row[m.createdColumn]?.trim()||null:null,issues,exists});
        }
        const um=args.updatesMapping;const updates:Update[]=[];const updateIssues:{legacyId:string;message:string}[]=[];const postIds=new Set<string>();
        for(const row of rawUpdates){
            const legacyId=row[um.itemIdColumn]?.trim()??"",postId=row[um.postIdColumn]?.trim()??"";
            if(!/^\d+$/.test(legacyId)||!/^\d+$/.test(postId)||postIds.has(postId)){updateIssues.push({legacyId,message:`Update ${postId||"(no post ID)"} has a missing, invalid or duplicate item/post ID`});continue;}
            postIds.add(postId);
            if(!seen.has(legacyId))updateIssues.push({legacyId,message:`Update ${postId} belongs to an item that is not in this export`});
            updates.push({legacyId,postId,parentPostId:um.parentPostIdColumn?row[um.parentPostIdColumn]?.trim()||null:null,author:row[um.authorColumn]?.trim()||"Unknown author",createdAt:row[um.createdAtColumn]?.trim()||"an unknown date",body:row[um.bodyColumn]??"",assets:um.assetsColumn?row[um.assetsColumn]?.trim()||null:null});
        }
        const existingComments=(await tx.query("SELECT count(*)::int AS n FROM pact.comments c JOIN pact.tasks t ON t.id=c.task_id WHERE t.legacy_source=$1 AND c.legacy_id=ANY($2::text[])",[`monday:${args.sourceBoardId}`,updates.map(u=>`update:${u.postId}`)])).rows[0].n;
        const reportHash=hash({boardId:board.id,schemaVersion:board.schema_version,sourceBoardId:args.sourceBoardId,csv:args.csv,updatesCsv:args.updatesCsv??null,updatesMapping:um,mapping:args.mapping,archiveUrl:args.archiveUrl});
        const m=args.mapping;const mapped=new Set([m.idColumn,m.titleColumn,m.statusColumn,m.assigneeColumn,m.dueColumn,m.parentColumn,m.priorityColumn,m.infoColumn,m.createdColumn]);
        const report={hash:reportHash,schemaVersion:board.schema_version,total:rows.length,existing:rows.filter(r=>r.exists).length,issues:[...rows.flatMap(r=>r.issues.map(message=>({legacyId:r.legacyId,message}))),...updateIssues],unsupportedColumns:Object.keys(raw[0]??{}).filter(c=>!mapped.has(c)),rows:rows.map(({legacyId,parentId,owners,issues,exists})=>({legacyId,parentId,owners,issues,exists})),updates:{total:updates.length,matched:updates.filter(u=>seen.has(u.legacyId)).length,existing:existingComments},archiveUrl:args.archiveUrl};
        if(!args.reviewedHash)return {dryRun:true,report};
        if(args.reviewedHash!==reportHash)fail("VERSION_CONFLICT","CSV, mapping or schema changed; review a fresh dry run");
        if(report.issues.some(i=>!/^Unmapped user:|^Update \d+ belongs to an item|^Info column/.test(i.message)))fail("VALIDATION_ERROR","Resolve import errors before applying",report);
        if(!args.idempotencyKey)fail("VALIDATION_ERROR","Idempotency key required for import");
        return receipt(tx,actorId(actor),"monday.import",args.idempotencyKey,{...args,csv:hash(args.csv),updatesCsv:args.updatesCsv?hash(args.updatesCsv):null},async()=>{
            const mapping=[];const taskIds=new Map<string,string>();
            for(const row of rows){
                const existing=(await tx.query("SELECT id FROM pact.tasks WHERE legacy_source=$1 AND legacy_id=$2",[`monday:${args.sourceBoardId}`,row.legacyId])).rows[0];
                if(existing){taskIds.set(row.legacyId,existing.id);mapping.push({legacyId:row.legacyId,taskId:existing.id,skipped:true});continue;}
                const task=await createTaskTx(tx,actor,board,row.data);
                await tx.query("UPDATE pact.tasks SET legacy_source=$1,legacy_id=$2,data=data||$3::jsonb WHERE id=$4",[`monday:${args.sourceBoardId}`,row.legacyId,JSON.stringify({legacy:{boardId:args.sourceBoardId,itemId:row.legacyId,parentId:row.parentId,owners:row.owners,createdOn:row.createdOn,archiveUrl:args.archiveUrl,importIssues:row.issues,importHash:reportHash}}),task.id]);
                for(const coOwner of row.coOwnerIds)await tx.query("INSERT INTO pact.subscriptions(task_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[task.id,coOwner]);
                if(row.owners.length>1)await tx.query("INSERT INTO pact.comments(id,task_id,actor,body,legacy_id) VALUES($1,$2,$3,$4,'owners')",[id(),task.id,actorId(actor),`Imported from Monday with several owners: ${row.owners.join(", ")}. ${row.data.assigneeId?"The first mapped owner is assigned; mapped co-owners follow this task.":"No owner could be mapped, so the task is unassigned."}`]);
                taskIds.set(row.legacyId,task.id);mapping.push({legacyId:row.legacyId,taskId:task.id,skipped:false});
            }
            let importedUpdates=0;const perTask=new Map<string,number>();
            for(const update of updates){
                const taskId=taskIds.get(update.legacyId);if(!taskId)continue;
                const inserted=await tx.query("INSERT INTO pact.comments(id,task_id,actor,body,legacy_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id",[id(),taskId,actorId(actor),updateCommentBody(update),`update:${update.postId}`]);
                if(inserted.rowCount){importedUpdates++;perTask.set(taskId,(perTask.get(taskId)??0)+1);}
            }
            for(const [taskId,count] of perTask)await event(tx,actor,board.id,taskId,"tasks.import-updates",{count,sourceBoardId:args.sourceBoardId,archiveUrl:args.archiveUrl});
            return {dryRun:false,report,mapping,importedUpdates};
        });
    });
}
