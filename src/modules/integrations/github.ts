import { applyOffer } from "../tasks/availability";
import { queueRepositoryEvent } from './repositories';
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { transaction, fail, id, receipt } from "../db";
import { actorId, authorize, type Actor } from "../identity";
import { getBoard, event } from "../tasks/service";
import { readBoundedBody, RequestTooLargeError } from "@/lib/request-body";
/** GitHub webhook deliveries PACT accepts; larger payloads are refused before their signature is computed. */
const GITHUB_BODY_LIMIT=1000000;

export function validSignature(body:string,signature:string|null,secret:string) {
    if(!signature?.match(/^sha256=[a-f0-9]{64}$/))return false;
    const expected=createHmac("sha256",secret).update(body).digest();
    return timingSafeEqual(expected,Buffer.from(signature.slice(7),"hex"));
}
export const configureGithubInput=z.object({boardId:z.string().uuid(),repositoryId:z.string().regex(/^\d+$/),installationId:z.string().regex(/^\d+$/),repository:z.string().regex(/^[\w.-]+\/[\w.-]+$/),fromStatus:z.string(),toStatus:z.string(),enabled:z.boolean(),idempotencyKey:z.string()}).strict();
export async function configureGithub(actor:Actor,input:unknown) {
    const args=configureGithubInput.parse(input);
    return transaction(async tx=>{
        const board=await getBoard(tx,actor,args.boardId,true,true);
        if(board.definition.statuses.find(o=>o.id===args.fromStatus)?.category!=="active" || board.definition.statuses.find(o=>o.id===args.toStatus)?.category!=="review")fail("VALIDATION_ERROR","Map an active status to a review status");
        return receipt(tx,actorId(actor),"github.configure",args.idempotencyKey,args,async()=>{
            const result=(await tx.query("INSERT INTO pact.integrations(id,board_id,repository_id,installation_id,enabled,definition) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(repository_id) DO UPDATE SET board_id=excluded.board_id,installation_id=excluded.installation_id,enabled=excluded.enabled,definition=excluded.definition RETURNING *",[id(),board.id,args.repositoryId,args.installationId,args.enabled,JSON.stringify({repository:args.repository,fromStatus:args.fromStatus,toStatus:args.toStatus,owner:actor.userId})])).rows[0];
            await event(tx,actor,board.id,null,"github.configure",result);return result;
        });
    });
}
export async function receiveGithub(request:Request) {
    if((process.env.PACT_EXTERNAL_EFFECTS_ENABLED!=="true" && process.env.PACT_GITHUB_SYNC_ENABLED!=="true") || !process.env.GITHUB_WEBHOOK_SECRET)return new Response("Integration disabled",{status:503});
    // The signature covers the body, so the declared length and the stream are checked against the limit first.
    if(!request.body)return new Response("Body required",{status:400});
    let body:string;
    try{body=await readBoundedBody(request,GITHUB_BODY_LIMIT);}catch(error){if(error instanceof RequestTooLargeError)return new Response("Body too large",{status:413});throw error;}
    if(!validSignature(body,request.headers.get("x-hub-signature-256"),process.env.GITHUB_WEBHOOK_SECRET))return new Response("Invalid signature",{status:401});
    const delivery=request.headers.get("x-github-delivery");if(!delivery || delivery.length>200)return new Response("Delivery ID required",{status:400});
    let payload;try{payload=JSON.parse(body);}catch{return new Response("Invalid JSON",{status:400});}
    const eventName=request.headers.get("x-github-event");
    if(!payload || typeof payload!=='object')return new Response('Invalid payload',{status:422});
    const connected=process.env.PACT_GITHUB_SYNC_ENABLED==='true' && await queueRepositoryEvent(delivery,eventName??'',payload);
    if(process.env.PACT_EXTERNAL_EFFECTS_ENABLED!=='true')return connected?Response.json({queued:true},{status:202}):new Response('Mapping unavailable',{status:404});
    return transaction(async tx=>{
        if(eventName==="installation" && ["deleted","suspend"].includes(payload.action)) {
            await tx.query("UPDATE pact.integrations SET enabled=false WHERE installation_id=$1",[String(payload.installation?.id)]);return Response.json({disabled:true});
        }
        const mapping=(await tx.query("SELECT * FROM pact.integrations WHERE repository_id=$1 AND installation_id=$2 AND enabled",[String(payload.repository?.id),String(payload.installation?.id)])).rows[0];
        if(!mapping)return connected?Response.json({queued:true},{status:202}):new Response("Mapping unavailable",{status:404});
        if(eventName!=="pull_request" || payload.action!=="closed" || payload.pull_request?.merged!==true)return Response.json({ignored:true});
        const pr=z.object({number:z.number().int().positive(),merged:z.literal(true),html_url:z.string().url(),merged_at:z.string().datetime()}).passthrough().safeParse(payload.pull_request);
        if(!pr.success)return new Response("Invalid pull request",{status:422});
        const canonical=`https://github.com/${mapping.definition.repository}/pull/${pr.data.number}`;
        if(pr.data.html_url!==canonical)return new Response("Repository mismatch",{status:422});
        await tx.query("INSERT INTO pact.deliveries(id,integration_id,payload) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[delivery,mapping.id,JSON.stringify({url:canonical,mergedAt:pr.data.merged_at})]);
        return Response.json({queued:true},{status:202});
    });
}
export async function processGithub() {
    if(process.env.PACT_JOBS_ENABLED!=="true" || process.env.PACT_EXTERNAL_EFFECTS_ENABLED!=="true")return {disabled:true};
    const ids=await transaction(async tx=>(await tx.query("SELECT d.id,i.board_id FROM pact.deliveries d JOIN pact.integrations i ON i.id=d.integration_id WHERE d.state='pending' ORDER BY d.created_at,d.id LIMIT 100")).rows);
    let processed=0;
    for(const row of ids)await transaction(async tx=>{
        const board=(await tx.query("SELECT * FROM pact.boards WHERE id=$1 FOR UPDATE",[row.board_id])).rows[0];
        const delivery=(await tx.query("SELECT * FROM pact.deliveries WHERE id=$1 FOR UPDATE",[row.id])).rows[0];
        if(delivery.state!=="pending")return;
        const integration=(await tx.query("SELECT * FROM pact.integrations WHERE id=$1",[delivery.integration_id])).rows[0];
        if(!integration?.enabled || board.archived){await tx.query("UPDATE pact.deliveries SET state='skipped',result=$2 WHERE id=$1",[row.id,JSON.stringify({reason:"Integration disabled or board archived"})]);return;}
        const actor:Actor={userId:integration.definition.owner,serviceId:`github:${integration.id}`,role:"editor",scopes:[],sectionScopes:[]};
        try{await authorize(tx,actor,true);}catch{await tx.query("UPDATE pact.integrations SET enabled=false WHERE id=$1",[integration.id]);return;}
        const duplicate=(await tx.query("SELECT 1 FROM pact.deliveries WHERE integration_id=$1 AND state='done' AND payload->>'url'=$2 AND payload->>'mergedAt'=$3 LIMIT 1",[integration.id,delivery.payload.url,delivery.payload.mergedAt])).rowCount;
        if(duplicate){await tx.query("UPDATE pact.deliveries SET state='skipped',result=$2 WHERE id=$1",[row.id,JSON.stringify({reason:"Merge already processed"})]);return;}
        const tasks=(await tx.query("SELECT * FROM pact.tasks WHERE board_id=$1 AND NOT archived FOR UPDATE",[board.id])).rows;
        const results=[];
        for(const task of tasks) {
            if(!task.data.externalLinks?.some((link:{driving?:boolean;url:string})=>link.driving&&link.url===delivery.payload.url))continue;
            const {fromStatus,toStatus}=integration.definition;
            const valid=board.definition.statuses.some((s:{id:string;category:string;retired?:boolean})=>s.id===toStatus&&s.category==="review"&&!s.retired);
            if(task.data.statusId===fromStatus&&valid) {
                const data={...task.data,statusId:toStatus,updatedBy:actorId(actor)};
                applyOffer(board.definition,data,{statusId:toStatus},task.data);
                await tx.query("UPDATE pact.tasks SET data=$1,version=version+1,updated_at=now() WHERE id=$2",[JSON.stringify(data),task.id]);
                await event(tx,actor,board.id,task.id,"github.merged",{before:task.data,after:data,delivery:row.id});results.push({taskId:task.id,changed:true});
            } else {await event(tx,actor,board.id,task.id,"github.merged",{delivery:row.id,reason:"Current status does not match configured transition"});results.push({taskId:task.id,changed:false});}
        }
        await tx.query("UPDATE pact.deliveries SET state='done',result=$2 WHERE id=$1",[row.id,JSON.stringify(results)]);processed++;
    });
    return {processed};
}
