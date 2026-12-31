import { z } from "zod";
import { auth } from "./service";
import { applicability, component, focus, type Focus, type Applicability } from "./contracts";
import { transaction, hash, fail, receipt, type Transaction } from "../db";
import { authorize, actorId, keyBoardIds, type Actor } from "../identity";
import { getBoard, type Task } from "../tasks/service";
import { architecturePointer } from "./architecture";
import { excerptFromMarkdown } from "@/lib/markdown-text";

export type DiscoveryItem = {task_key?:string;kind:string;id:string;revision:number;title:string;excerpt:string;classification:string;current:boolean;conflicted:boolean;href:string;applicability:Applicability;score?:number};
export type Relationship = {from:string;to:string;kind:string;origin:"recorded"|"derived";explanation:string};
export type GraphResult = {nodes:DiscoveryItem[];edges:Relationship[];gaps:string[];hasMore:boolean};
const page = {offset:z.number().int().min(0).max(100000).default(0),limit:z.number().int().min(1).max(100).default(20)};
export const nodeKey = (item:{kind:string;id:string;revision:number}) => `${item.kind}:${item.id}:${item.revision}`;
// Excerpts are readable plain text; raw markdown syntax never appears in cards or agent summaries.
const excerpt = (body:string, length=450) => excerptFromMarkdown(body,length);
function recordItem(row:Record<string,any>):DiscoveryItem { // SQL rows are normalized at this boundary.
    return {kind:"record",id:row.id,revision:row.selected_revision,title:row.title,excerpt:excerpt(row.body??""),classification:row.classification,current:row.revision===row.selected_revision,conflicted:!!row.conflicted,href:`/knowledge?id=${row.id}&revision=${row.selected_revision}`,applicability:applicability.parse(row.applicability??{})};
}
async function record(tx:Transaction,id:string,revision?:number) {
    const row=(await tx.query(`SELECT r.*,v.revision selected_revision,v.body,v.sources,v.classification,v.applicability,
        EXISTS(SELECT 1 FROM pact.proposals p WHERE p.record_id=r.id AND p.kind='conflict' AND p.state='open') conflicted
        FROM pact.records r JOIN pact.record_revisions v ON v.record_id=r.id AND v.revision=COALESCE($2,r.revision) WHERE r.id=$1`,[id,revision])).rows[0];
    return row as Record<string,any>|undefined;
}
async function source(tx:Transaction,id:string,revision?:number):Promise<DiscoveryItem|undefined> {
    const row=(await tx.query(`SELECT s.*,revision=(SELECT max(revision) FROM pact.sources WHERE id=s.id) current FROM pact.sources s
        WHERE id=$1 AND ($2::int IS NULL OR revision=$2) ORDER BY revision DESC LIMIT 1`,[id,revision])).rows[0];
    return row?{kind:"source",id:row.id,revision:row.revision,title:row.title,excerpt:excerpt(row.body),classification:"evidence",current:row.current,conflicted:false,href:`/sources?id=${row.id}&revision=${row.revision}`,applicability:{scope:null,components:[]}}:undefined;
}
// Read grants from the database, never from a cached principal's board list.
async function taskBoards(tx:Transaction,actor:Actor):Promise<string[]> {
    if(actor.keyId){
        const reads=(await tx.query(`SELECT 1 FROM api_keys k JOIN api_keys_scopes s ON s.parent_id=k.id AND s.value='tasks:read' WHERE k.key_id=$1`,[actor.keyId])).rowCount;
        return reads?keyBoardIds(tx,actor.keyId):[];
    }
    return (await tx.query("SELECT id FROM pact.boards")).rows.map(r=>r.id);
}

export const searchInput=z.object({query:z.string().trim().max(500).default(""),filter:z.enum(["all","knowledge","approved","legacy","promoted","evidence"]).default("all"),history:z.boolean().default(false),...page}).strict();
export async function search(actor:Actor,input:unknown) {
    const args=searchInput.parse(input);
    return transaction(async tx=>{
        await auth(tx,actor);
        const rows=(await tx.query(`WITH corpus AS (
          SELECT 'record' kind,r.id,v.revision,r.title,v.body,v.classification,v.applicability,v.revision=r.revision current,
            EXISTS(SELECT 1 FROM pact.proposals p WHERE p.record_id=r.id AND p.kind='conflict' AND p.state='open') conflicted
          FROM pact.records r JOIN pact.record_revisions v ON v.record_id=r.id WHERE ($3 OR v.revision=r.revision AND r.archived_at IS NULL)
          UNION ALL SELECT 'source',s.id,s.revision,s.title,s.body,'evidence','{"scope":null,"components":[]}'::jsonb,
            s.revision=1,false
          FROM pact.sources s WHERE ($3 OR s.revision=1)
        ), matched AS (SELECT *,
          CASE WHEN lower(title)=lower($1) OR id::text=$1 THEN 10 ELSE 0 END+
          ts_rank_cd(setweight(to_tsvector('simple',title),'A')||setweight(to_tsvector('simple',body),'B'),websearch_to_tsquery('simple',$1))+
          similarity(lower(title),lower($1)) score
          FROM corpus WHERE ($2='all' OR classification=$2 OR ($2='knowledge' AND kind='record')) AND ($1='' OR id::text=$1 OR
          to_tsvector('simple',body) @@ websearch_to_tsquery('simple',$1) OR to_tsvector('simple',title) @@ websearch_to_tsquery('simple',$1) OR
          strpos(lower(title),lower($1))>0 OR strpos(lower(body),lower($1))>0 OR similarity(lower(title),lower($1))>0.2))
        SELECT kind,id,revision,title,classification,applicability,current,conflicted,score,
          CASE WHEN $1='' THEN left(body,450) ELSE ts_headline('simple',body,websearch_to_tsquery('simple',$1),
          'StartSel="", StopSel="", MaxWords=55, MinWords=15, MaxFragments=2') END excerpt
        FROM matched ORDER BY score DESC,title,id,revision DESC LIMIT $4 OFFSET $5`,[args.query,args.filter,args.history,args.limit+1,args.offset])).rows;
        const data:DiscoveryItem[]=rows.slice(0,args.limit).map(r=>({...r,excerpt:excerpt(r.excerpt),href:`/${r.kind==="record"?"knowledge":"sources"}?id=${r.id}&revision=${r.revision}`}));
        return {data,hasMore:rows.length>args.limit,nextOffset:rows.length>args.limit?args.offset+args.limit:null,query:args.query,history:args.history};
    });
}

async function relatedIn(tx:Transaction,actor:Actor,target:Focus,limit:number):Promise<GraphResult> {
    const nodes=new Map<string,DiscoveryItem>(),edges:Relationship[]=[],gaps:string[]=[];
    let hasMore=false;
    const add=(item:DiscoveryItem|undefined)=>{if(!item)return;if(nodes.size>=limit&&!nodes.has(nodeKey(item))){hasMore=true;return;}nodes.set(nodeKey(item),item);};
    const link=(a:DiscoveryItem,b:DiscoveryItem,kind:string,explanation:string)=>{add(a);add(b);if(nodes.has(nodeKey(a))&&nodes.has(nodeKey(b)))edges.push({from:nodeKey(a),to:nodeKey(b),kind,origin:"recorded",explanation});};
    let root:DiscoveryItem;
    if(target.kind==="record") {const r=await record(tx,target.id,target.revision);if(!r)fail("NOT_FOUND","Record revision not found");root=recordItem(r);add(root);
        if((r.sources??[]).length>limit)hasMore=true;
        for(const ref of (r.sources??[]).slice(0,limit)) {const s=await source(tx,ref.sourceId,ref.revision);if(s)link(root,s,"cites","Evidence pinned to this record revision");else gaps.push("A pinned source revision is unavailable.");}
        if(!root.current){const current=await record(tx,target.id);if(current)link(recordItem(current),root,"supersedes","Newer applied revision; existing task pins remain unchanged");add(current?recordItem(current):undefined);}
    } else if(target.kind==="source") {const s=await source(tx,target.id,target.revision);if(!s)fail("NOT_FOUND","Source revision not found");root=s;add(root);
        const rows=(await tx.query(`SELECT r.id FROM pact.records r JOIN pact.record_revisions v ON v.record_id=r.id AND v.revision=r.revision
          WHERE v.sources @> $1::jsonb ORDER BY r.id LIMIT $2`,[JSON.stringify([{sourceId:root.id,revision:root.revision}]),limit+1])).rows;
        if(rows.length>limit)hasMore=true;
        for(const r of rows.slice(0,limit)){const row=await record(tx,r.id);if(row)link(root,recordItem(row),"cited_by","Current record cites this exact evidence revision");}
    } else {
        if(!target.boardId)fail("VALIDATION_ERROR","A task focus requires boardId");await getBoard(tx,actor,target.boardId);
        const t=(await tx.query("SELECT * FROM pact.tasks WHERE id=$1 AND board_id=$2",[target.id,target.boardId])).rows[0] as Task|undefined;
        if(!t)fail("NOT_FOUND","Task not found");root={kind:"task",id:t.id,task_key:t.task_key,revision:t.version,title:t.data.title??t.task_key,excerpt:excerpt(t.data.description??""),classification:t.archived?"archived task":"task",current:true,conflicted:false,href:`/tasks?boardId=${t.board_id}&taskId=${t.id}`,applicability:{scope:null,components:[]}};add(root);
        if((t.data.contextLinks??[]).length+(t.data.evidenceLinks??[]).length>limit)hasMore=true;
        for(const ref of (t.data.contextLinks??[]).slice(0,limit)){const r=await record(tx,ref.recordId,ref.revision);if(r)link(root,recordItem(r),"pins","Task explicitly pins this revision");else gaps.push("A pinned record is unavailable.");}
        for(const ref of (t.data.evidenceLinks??[]).slice(0,limit)){const s=await source(tx,ref.sourceId,ref.revision);if(s)link(root,s,"evidence","Task evidence does not approve a requirement");else gaps.push("A task source is unavailable.");}
    }
    if(target.kind!=="task"){
        const boards=await taskBoards(tx,actor);
        const refs=target.kind==="record"?{contextLinks:[{recordId:root.id,revision:root.revision}]}:{evidenceLinks:[{sourceId:root.id,revision:root.revision}]};
        const tasks=(await tx.query("SELECT * FROM pact.tasks WHERE board_id=ANY($1::uuid[]) AND data @> $2::jsonb ORDER BY id LIMIT $3",[boards,JSON.stringify(refs),limit+1])).rows as Task[];
        if(tasks.length>limit)hasMore=true;
        for(const t of tasks.slice(0,limit))link(root,{kind:"task",id:t.id,task_key:t.task_key,revision:t.version,title:t.data.title??t.task_key,excerpt:t.task_key,classification:t.archived?"archived task":"task",current:true,conflicted:false,href:`/tasks?boardId=${t.board_id}&taskId=${t.id}`,applicability:{scope:null,components:[]}},"used_by","Task pins this exact revision");
    }
    const recordIds=[...nodes.values()].filter(n=>n.kind==="record").map(n=>n.id);
    // Bridge retained legacy links only through imported publication provenance.
    // Never equate a legacy slug with a reviewed record ID or infer approval.
    const sourceNodes=[...nodes.values()].filter(n=>n.kind==="source");
    for(const origin of sourceNodes){
        const legacy=(await tx.query("SELECT provenance->'legacy' legacy FROM pact.sources WHERE id=$1 AND revision=$2 AND actor='migration:legacy-wiki'",[origin.id,origin.revision])).rows[0]?.legacy;
        if(!legacy)continue;
        const collection=legacy.collection==="wiki_pages"?"wiki-pages":legacy.collection;
        const relations=(await tx.query(`SELECT * FROM public.relations WHERE (from_collection::text=$1 AND from_slug=$2) OR (to_collection::text=$1 AND to_slug=$2) ORDER BY id LIMIT $3`,[collection,legacy.slug,limit+1])).rows;
        if(relations.length>limit)hasMore=true;
        for(const e of relations.slice(0,limit)){
            if(nodes.size>=limit){hasMore=true;break;}
            const outgoing=e.from_collection===collection&&e.from_slug===legacy.slug;
            const otherCollection=outgoing?e.to_collection:e.from_collection,otherSlug=outgoing?e.to_slug:e.from_slug;
            if(!["records","sources","wiki-pages"].includes(otherCollection))continue;
            const matches=(await tx.query(`SELECT DISTINCT ON(id) id,revision FROM pact.sources WHERE actor='migration:legacy-wiki' AND provenance->'legacy'->>'collection'=$1 AND provenance->'legacy'->>'slug'=$2 ORDER BY id,revision DESC LIMIT 2`,[otherCollection==="wiki-pages"?"wiki_pages":otherCollection,otherSlug])).rows;
            if(matches.length!==1){gaps.push("A retained legacy relationship has no unique imported publication mapping.");continue;}
            const other=await source(tx,matches[0].id,matches[0].revision);
            if(other){add(other);link(outgoing?origin:other,outgoing?other:origin,`legacy_${e.kind}`,"Retained legacy relationship between imported evidence; does not approve or supersede reviewed requirements");}
        }
    }
    if(recordIds.length){
        const cases=(await tx.query("SELECT p.*,r.title FROM pact.proposals p JOIN pact.records r ON r.id=p.record_id WHERE record_id=ANY($1::uuid[]) AND state IN ('open','draft','deferred') ORDER BY p.id LIMIT $2",[recordIds,limit+1])).rows;
        if(cases.length>limit)hasMore=true;
        for(const p of cases.slice(0,limit)) {const n=[...nodes.values()].find(n=>n.kind==="record"&&n.id===p.record_id)!;
            link(n,{kind:"proposal",id:p.id,revision:p.revision,title:p.title,excerpt:`${p.state}: ${p.next_action}`,classification:p.kind==="conflict"?"unresolved conflict":"proposal",current:true,conflicted:p.kind==="conflict",href:`/review?id=${p.id}`,applicability:applicability.parse(p.applicability)},"under_review","Proposed changes are not approved context");}
        const allowed=await taskBoards(tx,actor);
        const snapshots=(await tx.query(`SELECT id,board_id,repository,commit_hash,record_refs FROM pact.code_snapshots c WHERE board_id=ANY($1::uuid[])
          AND EXISTS(SELECT 1 FROM jsonb_array_elements(c.record_refs) r WHERE r->>'recordId'=ANY($2::text[])) ORDER BY created_at DESC,id LIMIT $3`,[allowed,recordIds,limit+1])).rows;
        if(snapshots.length>limit)hasMore=true;
        for(const c of snapshots.slice(0,limit))for(const ref of c.record_refs){const n=[...nodes.values()].find(n=>n.kind==="record"&&n.id===ref.recordId&&n.revision===ref.revision);if(n)link(n,{kind:"code",id:c.id,revision:1,title:c.repository,excerpt:`Code analysis at ${c.commit_hash}`,classification:"derived code analysis",current:false,conflicted:false,href:`/code?boardId=${c.board_id}&snapshotId=${c.id}`,applicability:{scope:null,components:[]}},"code_evidence","Importer associated this snapshot with this revision; not proof of implementation or approval");}
    }
    return {nodes:[...nodes.values()],edges:edges.filter(e=>nodes.has(e.from)&&nodes.has(e.to)),gaps,hasMore};
}
export const relatedInput=z.object({focus,limit:page.limit}).strict();
export async function related(actor:Actor,input:unknown){const args=relatedInput.parse(input);return transaction(async tx=>{await auth(tx,actor);return relatedIn(tx,actor,args.focus,args.limit);});}

export const briefingInput=z.object({boardId:z.string().uuid(),taskId:z.string().uuid(),scope:applicability.shape.scope.optional(),components:z.array(component).max(30).default([])}).strict();
export async function briefing(actor:Actor,input:unknown) {
    const args=briefingInput.parse(input);
    return transaction(async tx=>{
        await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await auth(tx,actor);await getBoard(tx,actor,args.boardId);
        const task=(await tx.query("SELECT * FROM pact.tasks WHERE id=$1 AND board_id=$2",[args.taskId,args.boardId])).rows[0] as Task|undefined;
        if(!task)fail("NOT_FOUND","Task not found");
        const graph=await relatedIn(tx,actor,{kind:"task",id:task.id,boardId:args.boardId},100);
        const pinned:DiscoveryItem[]=[],updates:DiscoveryItem[]=[],evidence:DiscoveryItem[]=[],excluded:{id:string;reason:string}[]=[],gaps=[...graph.gaps];
        const evidenceKeys=new Set<string>();let evidenceTruncated=false;
        const addEvidence=async(ref:{sourceId:string;revision:number})=>{
            const key=`${ref.sourceId}:${ref.revision}`;if(evidenceKeys.has(key))return;
            if(evidenceKeys.size>=100){evidenceTruncated=true;return;}evidenceKeys.add(key);
            const value=await source(tx,ref.sourceId,ref.revision);if(value)evidence.push(value);else gaps.push("A pinned source revision is unavailable.");
        };
        for(const ref of task.data.contextLinks??[]){const r=await record(tx,ref.recordId,ref.revision);if(!r||r.classification!=="approved"){gaps.push("A task pin has no readable approved revision.");continue;}
            const item=recordItem(r);pinned.push(item);
            if(item.applicability.scope&&item.applicability.scope!==args.scope)gaps.push(`Pinned revision ${ref.revision} of ${item.title} has ${item.applicability.scope} scope; confirm this task's scope before relying on it.`);
            if(!item.current){const latest=await record(tx,ref.recordId);if(latest)updates.push(recordItem(latest));}
            for(const s of r.sources??[])await addEvidence(s);
        }
        for(const ref of task.data.evidenceLinks??[])await addEvidence(ref);
        if(evidenceTruncated)gaps.push("Evidence is limited to 100 distinct revisions. Open the pinned records for the remaining source references.");
        const settings=(await tx.query("SELECT * FROM pact.discovery_settings WHERE id=true")).rows[0];
        const components=[...new Set([...args.components,...args.components.flatMap(c=>Object.hasOwn(settings.component_links,c)?settings.component_links[c]:[])])];
        const candidates=components.length?(await tx.query(`SELECT r.id FROM pact.records r JOIN pact.record_revisions v ON v.record_id=r.id AND v.revision=r.revision
           WHERE v.classification='approved' AND (v.applicability->'components') ?| $1::text[] ORDER BY r.id LIMIT 101`,[components])).rows:[];
        const relevant:DiscoveryItem[]=[];
        for(const candidate of candidates.slice(0,100)){const r=await record(tx,candidate.id);if(!r)continue;const item=recordItem(r);
            if(item.applicability.scope&&item.applicability.scope!==args.scope){excluded.push({id:item.id,reason:args.scope?"Outside the selected scope":"Scope must be selected"});continue;}
            if(!pinned.some(p=>p.id===item.id))relevant.push(item);
        }
        if(!args.scope)gaps.push("Work scope is unspecified. Scoped recommendations are excluded; explicit task pins are retained for inspection.");
        if(!components.length)gaps.push("No components selected. Discovery includes explicit task links only.");
        if(candidates.length>100||graph.hasMore)gaps.push("Context is truncated. Narrow the components or explore related records.");
        if([...pinned,...relevant].some(r=>r.conflicted))gaps.push("Unresolved conflicts affect this briefing. No conflicting value was chosen automatically.");
        const deduped=[...new Map(evidence.map(e=>[nodeKey(e),e])).values()];
        // The chosen map is part of what the briefing says, so choosing or revising it changes the hash.
        const architecture=await architecturePointer(tx);
        const manifest={architecture:architecture&&{recordId:architecture.recordId,revision:architecture.revision},taskId:task.id,taskVersion:task.version,settingsVersion:settings.version,scope:args.scope??null,components,
            records:[...pinned,...relevant,...updates].map(r=>({id:r.id,revision:r.revision})),sources:deduped.map(s=>({id:s.id,revision:s.revision}))};
        const reviewIds=[...new Set([...pinned,...relevant,...updates].map(r=>r.id))];
        const cases=reviewIds.length?(await tx.query("SELECT p.*,r.title FROM pact.proposals p JOIN pact.records r ON r.id=p.record_id WHERE p.record_id=ANY($1::uuid[]) AND p.state IN ('draft','open','deferred') ORDER BY p.id LIMIT 101",[reviewIds])).rows:[];
        if(cases.length>100)gaps.push("Review cases are truncated. Open Review for the complete queue.");
        const review:DiscoveryItem[]=cases.slice(0,100).map(p=>({kind:"proposal",id:p.id,revision:p.revision,title:p.title,excerpt:`${p.state}: ${p.next_action}`,classification:p.kind==="conflict"?"unresolved conflict":"proposal",current:true,conflicted:p.kind==="conflict",href:`/review?id=${p.id}`,applicability:applicability.parse(p.applicability)}));
        return {task:{id:task.id,task_key:task.task_key,title:task.data.title,version:task.version},pinned,relevant,updates,evidence:deduped,review,excluded,gaps,architecture,manifest,contentHash:hash({manifest,pinned,relevant,updates,review,gaps}),compilerVersion:"1",generatedAt:new Date().toISOString()};
    });
}

export const settingsInput=z.object({}).strict();
export async function settings(actor:Actor,input:unknown){settingsInput.parse(input);return transaction(async tx=>{await auth(tx,actor);return (await tx.query("SELECT version,component_links FROM pact.discovery_settings WHERE id=true")).rows[0];});}
export const configureInput=z.object({expectedVersion:z.number().int().positive(),componentLinks:z.record(component,z.array(component).max(30)).refine(v=>Object.keys(v).length<=100),idempotencyKey:z.string()}).strict();
export async function configure(actor:Actor,input:unknown){
    const args=configureInput.parse(input);
    return transaction(async tx=>{await auth(tx,actor,true);await authorize(tx,actor,false,undefined,true,"wiki");return receipt(tx,actorId(actor),"context.configure",args.idempotencyKey,args,async()=>{
        const row=(await tx.query("UPDATE pact.discovery_settings SET component_links=$1,version=version+1 WHERE id=true AND version=$2 RETURNING version,component_links",[JSON.stringify(args.componentLinks),args.expectedVersion])).rows[0];
        if(!row)fail("VERSION_CONFLICT","Discovery settings changed");return row;
    });});
}

export const tourInput=z.object({focus,detail:z.enum(["overview","technical"]).default("overview")}).strict();
export async function tour(actor:Actor,input:unknown){
    const args=tourInput.parse(input);
    return transaction(async tx=>{await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");await auth(tx,actor);const graph=await relatedIn(tx,actor,args.focus,60);
        const order=["record","source","proposal","task","code"];
        const steps=graph.nodes.sort((a,b)=>order.indexOf(a.kind)-order.indexOf(b.kind)).map((n,i)=>({order:i+1,title:n.title,classification:n.classification,explanation:n.excerpt,citation:n.href,revision:n.revision,...(args.detail==="technical"?{reference:nodeKey(n),relationships:graph.edges.filter(e=>e.from===nodeKey(n)||e.to===nodeKey(n))}:{})}));
        return {steps,gaps:graph.gaps,hasMore:graph.hasMore,generator:"extractive-v1",contentHash:hash({steps,edges:graph.edges}),generatedAt:new Date().toISOString(),note:"Excerpts from selected readable revisions. Open each citation for the full text. This walkthrough is not an approval."};
    });
}
