import { refreshOnRead, requestSync } from './sync-activity';
import { z } from 'zod';
import { database, transaction, receipt, id, fail } from '../db';
import { authorize, actorId, keyBoardIds, type Actor } from '../identity';
import { getBoard, event, type Task } from '../tasks/service';
import { GITHUB_LINKS_SERVICE } from './pull-links';
import { discoverRepository, githubConfigured, repositoryName, pullUrl } from './github-client';

/** A repository belongs to the project, not to one board. Code is referenced from wherever the work
 *  is: a task on any board links a pull request, a document cites a commit, and the same connection
 *  serves all of them. Connecting one is an administrator action and a project-wide decision.
 *
 *  `boardId` is still accepted everywhere it used to be required, because callers send it, but it no
 *  longer decides which repositories exist. Where it is given it still scopes the tasks shown beside
 *  a pull request, so a caller restricted to certain boards never sees work from the others. */
const boardInput=z.object({boardId:z.string().uuid()});
const optionalBoard=z.object({boardId:z.string().uuid().optional()});
export type Repository={id:string;repository_id:string;installation_id:string;full_name:string;enabled:boolean;version:number;owner_id:string;capabilities:Record<string,string>;synced_at:string|null;error:string|null;history_page:number;history_complete:boolean;recent_complete:boolean};
export function freshness(repo:{enabled:boolean;error:string|null},verifiedAt:string|null){
    if(!repo.enabled)return 'disconnected';
    if(repo.error==='access_lost')return 'access_lost';
    if(repo.error)return 'unavailable';
    if(!verifiedAt)return 'pending';
    return Date.now()-new Date(verifiedAt).getTime()>15*60*1000?'stale':'verified';
}
/** The boards this actor may read, used to keep task titles inside the actor's own grants. */
async function permittedBoards(tx:Parameters<typeof getBoard>[0],actor:Actor):Promise<string[]>{
    const rows=(await tx.query('SELECT id FROM pact.boards')).rows as {id:string}[];
    if(!actor.keyId)return rows.map(r=>r.id);
    const allowed=new Set(await keyBoardIds(tx,actor.keyId));
    return rows.map(r=>r.id).filter(boardId=>allowed.has(boardId));
}
export const listRepositoriesInput=optionalBoard.strict();
export async function listRepositories(actor:Actor,input:unknown){
    const args=listRepositoriesInput.parse(input??{});
    return transaction(async tx=>{
        if(args.boardId)await getBoard(tx,actor,args.boardId); else await authorize(tx,actor);
        const data=(await tx.query(`SELECT r.id,r.full_name,r.enabled,r.version,r.synced_at,r.error,r.history_complete,r.recent_complete,r.history_page
            FROM pact.repositories r WHERE r.enabled ORDER BY r.full_name`)).rows;
        const refreshing=await refreshOnRead(tx,data.map(r=>r.id));
        return {refreshing,configured:githubConfigured(),syncEnabled:process.env.PACT_GITHUB_SYNC_ENABLED==='true',data:data.map(r=>({...r,freshness:freshness(r,r.synced_at)}))};
    });
}
export const connectRepositoryInput=optionalBoard.extend({repository:repositoryName,shareMetadata:z.literal(true),idempotencyKey:z.string().min(1).max(200)}).strict();
export async function connectRepository(actor:Actor,input:unknown){
    const args=connectRepositoryInput.parse(input);
    await transaction(tx=>authorize(tx,actor,true,undefined,true));
    if(process.env.PACT_GITHUB_SYNC_ENABLED!=='true')fail('VALIDATION_ERROR','Enable GitHub synchronization in the private server configuration first');
    const remote=await discoverRepository(args.repository);
    return transaction(async tx=>{
        await authorize(tx,actor,true,undefined,true);
        return receipt(tx,actorId(actor),'repositories.connect',args.idempotencyKey,args,async()=>{
            const row=(await tx.query(`INSERT INTO pact.repositories(id,repository_id,installation_id,full_name,owner_id,capabilities)
                VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(repository_id) DO UPDATE SET
                installation_id=excluded.installation_id,full_name=excluded.full_name,owner_id=excluded.owner_id,capabilities=excluded.capabilities,
                enabled=true,error=null,version=pact.repositories.version+1,lease_id=null,lease_until=null,next_sync_at=now()
                RETURNING id,full_name,version`,[id(),remote.repositoryId,remote.installationId,remote.fullName,actor.userId,JSON.stringify(remote.capabilities)])).rows[0];
            await event(tx,actor,args.boardId??null,null,'repositories.connect',{repositoryId:row.id,sharing:'project-members'});
            requestSync(row.id);
            return row;
        });
    });
}
export const disconnectRepositoryInput=optionalBoard.extend({repositoryId:z.string().uuid(),expectedVersion:z.number().int().positive(),idempotencyKey:z.string().min(1).max(200)}).strict();
export async function disconnectRepository(actor:Actor,input:unknown){
    const args=disconnectRepositoryInput.parse(input);
    return transaction(async tx=>{
        await authorize(tx,actor,true,undefined,true);
        return receipt(tx,actorId(actor),'repositories.disconnect',args.idempotencyKey,args,async()=>{
            const r=(await tx.query('SELECT * FROM pact.repositories WHERE id=$1 FOR UPDATE',[args.repositoryId])).rows[0];
            if(!r)fail('NOT_FOUND','Repository not found');
            if(r.version!==args.expectedVersion)fail('VERSION_CONFLICT','Repository changed; reload');
            await tx.query('UPDATE pact.repositories SET version=version+1,lease_id=null,lease_until=null,enabled=false WHERE id=$1',[r.id]);
            await event(tx,actor,args.boardId??null,null,'repositories.disconnect',{repositoryId:r.id});
            return {disconnected:true};
        });
    });
}
export const refreshRepositoryInput=optionalBoard.extend({repositoryId:z.string().uuid()}).strict();
export async function refreshRepository(actor:Actor,input:unknown){
    const args=refreshRepositoryInput.parse(input);
    return transaction(async tx=>{
        if(args.boardId)await getBoard(tx,actor,args.boardId,true); else await authorize(tx,actor,true);
        const result=await tx.query(`UPDATE pact.repositories SET sync_request_version=sync_request_version+1,next_sync_at=CASE WHEN error='rate_limited' THEN next_sync_at ELSE LEAST(next_sync_at,now()) END
            WHERE id=$1 AND enabled RETURNING id`,[args.repositoryId]);
        if(!result.rowCount)fail('NOT_FOUND','Connected repository not found');
        requestSync(args.repositoryId);
        return {queued:true,syncEnabled:process.env.PACT_GITHUB_SYNC_ENABLED==='true'};
    });
}
export const listPullsInput=optionalBoard.extend({repositoryId:z.string().uuid(),state:z.enum(['all','open','merged','closed','draft']).default('all'),offset:z.number().int().min(0).max(100000).default(0),limit:z.number().int().min(1).max(100).default(25)}).strict();
export async function listPulls(actor:Actor,input:unknown){
    const args=listPullsInput.parse(input);
    return transaction(async tx=>{
        if(args.boardId)await getBoard(tx,actor,args.boardId); else await authorize(tx,actor);
        const repo=(await tx.query('SELECT * FROM pact.repositories WHERE id=$1 AND enabled',[args.repositoryId])).rows[0];
        if(!repo)fail('NOT_FOUND','Connected repository not found');
        if(repo.error==='access_lost')return {refreshing:false,data:[],hasMore:false,freshness:'access_lost',historyComplete:false};
        const refreshing=await refreshOnRead(tx,[repo.id]);
        // A pull request is shown with the work that points at it, on every board the caller may read.
        const visible=args.boardId?[args.boardId]:await permittedBoards(tx,actor);
        const rows=(await tx.query(`SELECT p.data,p.verified_at,
            COALESCE((SELECT jsonb_agg(links) FROM (SELECT t.id,t.task_key,t.board_id,t.data->>'title' AS title,l.relationship,l.required
                FROM pact.development_links l JOIN pact.tasks t ON t.id=l.task_id
                WHERE l.repository_id=p.repository_id AND l.number=p.number AND t.board_id=ANY($5::uuid[]) AND NOT t.archived ORDER BY t.task_number LIMIT 10) links),'[]') AS tasks
            FROM pact.pull_requests p WHERE p.repository_id=$1 AND NOT (p.data ? 'unavailable') AND ($2='all' OR p.data->>'state'=$2)
            ORDER BY p.provider_updated_at DESC,p.number DESC LIMIT $3 OFFSET $4`,[repo.id,args.state,args.limit+1,args.offset,visible])).rows;
        return {refreshing,data:rows.slice(0,args.limit).map(r=>({...r.data,tasks:r.tasks,taskLinksLimit:10,verifiedAt:r.verified_at,freshness:freshness(repo,r.verified_at)})),hasMore:rows.length>args.limit,nextOffset:args.offset+args.limit,historyComplete:repo.history_complete&&repo.recent_complete,historyPages:repo.history_page-1,freshness:freshness(repo,repo.synced_at)};
    });
}
export const linkPullInput=boardInput.extend({taskId:z.string().uuid(),url:z.string().max(500),relationship:z.enum(['implements','supports','fixes','reverts']).default('implements'),required:z.boolean().default(false),remove:z.boolean().default(false),expectedVersion:z.number().int().positive(),idempotencyKey:z.string().min(1).max(200)}).strict();
export async function linkPull(actor:Actor,input:unknown){
    const args=linkPullInput.parse(input);
    let parsed:ReturnType<typeof pullUrl>;try{parsed=pullUrl(args.url);}catch{fail('VALIDATION_ERROR','Use a canonical github.com pull request URL');}
    return transaction(async tx=>{
        await getBoard(tx,actor,args.boardId,true);
        return receipt(tx,actorId(actor),'tasks.link_external',args.idempotencyKey,args,async()=>{
            const task:Task=(await tx.query('SELECT * FROM pact.tasks WHERE id=$1 AND board_id=$2 FOR UPDATE',[args.taskId,args.boardId])).rows[0];
            if(!task||task.archived)fail('NOT_FOUND','Active task not found');
            if(task.version!==args.expectedVersion)fail('VERSION_CONFLICT','Task changed; reload');
            const repo=(await tx.query('SELECT * FROM pact.repositories WHERE lower(full_name)=lower($1) AND enabled',[parsed.repository])).rows[0];
            if(!repo||repo.error==='access_lost')fail('VALIDATION_ERROR','Connect this repository to the project first, or use a manual external link');
            if(args.remove)await tx.query('DELETE FROM pact.development_links WHERE task_id=$1 AND repository_id=$2 AND number=$3',[task.id,repo.id,parsed.number]);
            else {
                const count=(await tx.query('SELECT count(*)::int AS n FROM pact.development_links WHERE task_id=$1',[task.id])).rows[0].n;
                if(count>=100&&!(await tx.query('SELECT 1 FROM pact.development_links WHERE task_id=$1 AND repository_id=$2 AND number=$3',[task.id,repo.id,parsed.number])).rowCount)fail('VALIDATION_ERROR','At most 100 development links per task');
                await tx.query(`INSERT INTO pact.development_links(task_id,repository_id,number,relationship,required,linked_by) VALUES($1,$2,$3,$4,$5,$6)
                    ON CONFLICT(task_id,repository_id,number) DO UPDATE SET relationship=excluded.relationship,required=excluded.required,
                        linked_by=CASE WHEN development_links.linked_by=$7 THEN excluded.linked_by ELSE development_links.linked_by END`,[task.id,repo.id,parsed.number,args.relationship,args.required,actorId(actor),`service:${GITHUB_LINKS_SERVICE}`]);
                await tx.query("UPDATE pact.repositories SET sync_request_version=sync_request_version+1,next_sync_at=CASE WHEN error='rate_limited' THEN next_sync_at ELSE LEAST(next_sync_at,now()) END WHERE id=$1",[repo.id]);
                requestSync(repo.id);
            }
            const changed=(await tx.query('UPDATE pact.tasks SET version=version+1,updated_at=now() WHERE id=$1 RETURNING version',[task.id])).rows[0];
            await event(tx,actor,args.boardId,task.id,'tasks.link_external',{repositoryId:repo.id,number:parsed.number,removed:args.remove,relationship:args.relationship,required:args.required});
            return {taskId:task.id,version:changed.version};
        });
    });
}
export const taskDeliveryInput=boardInput.extend({taskId:z.string().uuid()}).strict();
export async function taskDelivery(actor:Actor,input:unknown){
    const args=taskDeliveryInput.parse(input);
    return transaction(async tx=>{
        await getBoard(tx,actor,args.boardId);
        if(!(await tx.query('SELECT 1 FROM pact.tasks WHERE id=$1 AND board_id=$2',[args.taskId,args.boardId])).rowCount)fail('NOT_FOUND','Task not found');
        const rows=(await tx.query(`SELECT l.id AS link_id,l.number,l.relationship,l.required,r.id AS repository_id,r.full_name,r.enabled,r.error,p.data,p.verified_at
            FROM pact.development_links l JOIN pact.repositories r ON r.id=l.repository_id
            LEFT JOIN pact.pull_requests p ON p.repository_id=r.id AND p.number=l.number WHERE l.task_id=$1 ORDER BY l.linked_at,l.number`,[args.taskId])).rows;
        const refreshing=await refreshOnRead(tx,[...new Set<string>(rows.filter(r=>r.enabled).map(r=>r.repository_id))]);
        const data=rows.map(r=>!r.enabled||r.error==='access_lost'||r.data?.unavailable?{linkId:r.link_id,relationship:r.relationship,required:r.required,freshness:'unavailable',unavailable:true}:{linkId:r.link_id,repositoryId:r.repository_id,number:r.number,relationship:r.relationship,required:r.required,url:`https://github.com/${r.full_name}/pull/${r.number}`,pull:r.data,verifiedAt:r.verified_at,freshness:freshness(r,r.verified_at)});
        return {refreshing,data,acceptance:'human_required',deployment:'not_verified',gaps:[...(data.length?[]:['No linked pull requests']),...(data.some(r=>r.required&&(r.unavailable||r.freshness!=='verified'||r.pull?.state!=='merged'))?['Required implementation is not verified as merged']:[]),'Deployment and human acceptance require separate evidence']};
    });
}
export const unlinkPullInput=boardInput.extend({taskId:z.string().uuid(),linkId:z.string().uuid(),expectedVersion:z.number().int().positive(),idempotencyKey:z.string().min(1).max(200)}).strict();
export async function unlinkPull(actor:Actor,input:unknown){
    const args=unlinkPullInput.parse(input);
    return transaction(async tx=>{
        await getBoard(tx,actor,args.boardId,true);
        return receipt(tx,actorId(actor),'tasks.unlink_external',args.idempotencyKey,args,async()=>{
            const task=(await tx.query('SELECT version FROM pact.tasks WHERE id=$1 AND board_id=$2 AND NOT archived FOR UPDATE',[args.taskId,args.boardId])).rows[0];
            if(!task)fail('NOT_FOUND','Active task not found');
            if(task.version!==args.expectedVersion)fail('VERSION_CONFLICT','Task changed; reload');
            const deleted=await tx.query('DELETE FROM pact.development_links WHERE id=$1 AND task_id=$2 RETURNING repository_id,number',[args.linkId,args.taskId]);
            if(!deleted.rowCount)fail('NOT_FOUND','Task link not found');
            const changed=(await tx.query('UPDATE pact.tasks SET version=version+1,updated_at=now() WHERE id=$1 RETURNING version',[args.taskId])).rows[0];
            await event(tx,actor,args.boardId,args.taskId,'tasks.unlink_external',{linkId:args.linkId,repositoryId:deleted.rows[0].repository_id,number:deleted.rows[0].number});
            return {taskId:args.taskId,version:changed.version};
        });
    });
}
/** Called only after a verified provider webhook. Provider payload text is never executed. */
export async function queueRepositoryEvent(deliveryId:string,eventName:string,payload:Record<string,unknown>){
    const installation=z.object({id:z.number().int().positive().safe()}).safeParse(payload.installation);
    if(!installation.success)return false;
    return transaction(async tx=>{
        if(eventName==='installation'&&['deleted','suspend'].includes(String(payload.action))){
            await tx.query(`UPDATE pact.repositories SET enabled=false,error='access_lost',version=version+1,lease_id=null,lease_until=null WHERE installation_id=$1`,[String(installation.data.id)]);return true;
        }
        if(eventName==='installation_repositories'&&payload.action==='removed'){
            const removed=z.array(z.object({id:z.number().int().positive().safe()})).max(1000).safeParse(payload.repositories_removed);
            if(removed.success)await tx.query(`UPDATE pact.repositories SET enabled=false,error='access_lost',version=version+1,lease_id=null,lease_until=null WHERE installation_id=$1 AND repository_id=ANY($2::text[])`,[String(installation.data.id),removed.data.map(r=>String(r.id))]);return true;
        }
        const repo=z.object({id:z.number().int().positive().safe()}).safeParse(payload.repository);if(!repo.success)return false;
        const row=(await tx.query('SELECT id FROM pact.repositories WHERE repository_id=$1 AND installation_id=$2 AND enabled',[String(repo.data.id),String(installation.data.id)])).rows[0];
        if(!row)return false;
        const inserted=await tx.query('INSERT INTO pact.repository_deliveries(delivery_id,repository_id,event) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[deliveryId,row.id,eventName.slice(0,100)]);
        if(inserted.rowCount)await tx.query("UPDATE pact.repositories SET sync_request_version=sync_request_version+1,next_sync_at=CASE WHEN error='rate_limited' THEN next_sync_at ELSE LEAST(next_sync_at,now()) END WHERE id=$1",[row.id]);
        if(inserted.rowCount)requestSync(row.id);
        return true;
    });
}
export async function expireRepositoryDeliveries(){await database().query("DELETE FROM pact.repository_deliveries WHERE ctid IN (SELECT ctid FROM pact.repository_deliveries WHERE received_at<now()-interval '30 days' LIMIT 1000)");}
