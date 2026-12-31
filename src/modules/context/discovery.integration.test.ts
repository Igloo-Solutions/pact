import { fixtureCapture as capture, fixturePropose as propose, fixtureRevise as revise } from "@/modules/context/test-fixtures";
import { beforeAll,afterAll,describe,it,expect } from "vitest";
import { database,id } from "../db";
import type { Actor } from "../identity";
import { createBoard,createTask } from "../tasks/service";
import { vote,apply,readContext } from "./service";
import { search,briefing,related,tour,configure,settings } from "./discovery";
import { importCode,getCode,codeGraph,listCode } from "./code";
import { operations,readOperations } from "../operations";

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("verified discovery contracts",()=>{
    let admin:Actor,agent:Actor,board:Awaited<ReturnType<typeof createBoard>>,keyRow:number;
    beforeAll(async()=>{
        const url=new URL(process.env.PACT_TEST_DATABASE_URL!);if(!["localhost","127.0.0.1"].includes(url.hostname)||!url.pathname.endsWith("_test"))throw new Error("Use isolated local *_test database");
        process.env.DATABASE_URL=url.toString();
        const user=(await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'admin',false) RETURNING id",[`discovery-${id()}@synthetic.invalid`])).rows[0];
        admin={userId:String(user.id),role:"admin",scopes:[],sectionScopes:[]};
        board=await createBoard(admin,{key:`D${id().replaceAll("-","").slice(0,10).toUpperCase()}`,name:"Discovery fixture",timezone:"UTC",idempotencyKey:id()});
        const keyId=id();const key=(await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Discovery fixture',$1,'synthetic-unusable',$2,$3) RETURNING id",[keyId,user.id,JSON.stringify([board.id])])).rows[0];keyRow=key.id;
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'wiki:read'),(2,$1,'tasks:read')",[keyRow]);
        await database().query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'documentation')",[keyRow]);
        agent={...admin,keyId,scopes:["wiki:read","tasks:read"],sectionScopes:["documentation"]};
    });
    afterAll(async()=>{await database().end();delete (globalThis as typeof globalThis&{pactPool?:unknown}).pactPool;});
    async function approved(title:string,body=title,options:{recordId?:string;base?:number;scope?:"prototype"|"production";components?:string[]}={}){
        const evidence=await capture(admin,{title,body,provenance:{originPath:"synthetic/discovery",type:"test",conversionMethod:"Synthetic text"},duplicate:"new-source",idempotencyKey:id()});
        const proposal=await propose(admin,{title,slug:`fixture-${id()}`,body,sources:[{sourceId:evidence.id,revision:1}],recordId:options.recordId,baseRevision:options.base??0,kind:"ordinary",approvers:[admin.userId],owner:admin.userId,rationale:"Synthetic reason: the fixture says so",nextAction:"Review",reviewOn:null,applicability:{scope:options.scope??null,components:options.components??[]},idempotencyKey:id()});
        await vote(admin,{proposalId:proposal.id,revision:1,policyRevision:1,baseRevision:options.base??0,decision:"approve",reason:"Synthetic acceptance",idempotencyKey:id()});
        const applied=await apply(admin,{proposalId:proposal.id,expectedRevision:1,idempotencyKey:id()});
        return {recordId:applied.record_id as string,revision:applied.revision as number,evidence,proposal};
    }
    it("defaults to current publications and keeps history and closed reviews explicitly accessible",async()=>{
        const a=await approved(`History ${id()}`);
        await approved("Updated requirement","Current body",{recordId:a.recordId,base:1});
        // Sources are frozen: a newer upload is a separate source or a document update, never revision 2 of the original.
        await expect(capture(admin,{sourceId:a.evidence.id,expectedRevision:1,title:"Updated evidence",body:"New evidence",provenance:{originPath:"synthetic",type:"test",conversionMethod:"text"},idempotencyKey:id()})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        await capture(admin,{title:"Updated evidence",body:"New evidence",provenance:{originPath:"synthetic",type:"test",conversionMethod:"text"},duplicate:"new-source",idempotencyKey:id()});
        expect((await readContext(agent,{area:"sources",id:a.evidence.id})).map(r=>r.revision)).toEqual([1]);
        expect((await readContext(agent,{area:"sources",id:a.evidence.id}))[0].documents.map((d:{recordId:string})=>d.recordId)).toEqual([a.recordId]);
        expect((await readContext(agent,{area:"records",id:a.recordId})).map(r=>r.selected_revision)).toEqual([2]);
        expect((await readContext(agent,{area:"records",id:a.recordId,history:true})).map(r=>r.selected_revision)).toEqual([2,1]);
        expect((await readContext(agent,{area:"review",search:"Updated requirement"})).some(r=>r.record_id===a.recordId)).toBe(false);
        expect((await readContext(agent,{area:"review",id:a.proposal.id}))[0].state).toBe("applied");
        expect((await search(agent,{query:a.evidence.id,filter:"knowledge"})).data).toHaveLength(0);
        const args={boardId:board.id,repository:`https://example.invalid/history/${id()}`,commit:"c".repeat(40),toolVersion:"fixture",graph:{nodes:[],edges:[]},coverage:{paths:["src"],complete:true},idempotencyKey:id()};
        const old=await importCode(admin,args);const newest=await importCode(admin,{...args,commit:"d".repeat(40),idempotencyKey:id()});
        expect((await listCode(agent,{boardId:board.id})).data.filter(r=>r.repository===args.repository).map(r=>r.id)).toEqual([newest.id]);
        expect((await listCode(agent,{boardId:board.id,history:true})).data.some(r=>r.id===old.id)).toBe(true);
        expect((await getCode(agent,{boardId:board.id,snapshotId:old.id})).currentSnapshotId).toBe(newest.id);
    });
    it("ranks full documents, tolerates title typos, and paginates beyond an initial 100 records",async()=>{
        const marker=`discovery${id().replaceAll("-","")}`;
        const a=await approved(`${marker} Authentication`,"filler ".repeat(700)+`${marker}late must remain discoverable`);
        expect((await search(admin,{query:`${marker}late`,filter:"approved"})).data.some(r=>r.id===a.recordId)).toBe(true);
        expect((await search(admin,{query:`${marker} Authentcation`,filter:"approved"})).data[0].id).toBe(a.recordId);
        await database().query(`INSERT INTO pact.sources(id,revision,title,body,provenance,content_hash,actor) SELECT gen_random_uuid(),1,$1||n,'fixture','{}','fixture','fixture' FROM generate_series(1,105) n`,[marker]);
        const first=await search(admin,{query:marker,filter:"evidence",limit:100});expect(first.hasMore).toBe(true);
        const second=await search(admin,{query:marker,filter:"evidence",limit:100,offset:100});expect(second.data.length).toBeGreaterThan(0);expect(second.data.some(s=>first.data.some(f=>f.id===s.id))).toBe(false);
    });
    it("retains pins while finding newer authority independently of search and newer evidence",async()=>{
        const a=await approved("Pinned baseline");
        const task=await createTask(admin,{boardId:board.id,schemaVersion:1,patch:{title:"Pinned task",contextLinks:[{recordId:a.recordId,revision:1,kind:"approved"}]},idempotencyKey:id()});
        await approved("New authority", "New wording",{recordId:a.recordId,base:1});
        await capture(admin,{title:"Unapproved source",body:"Unapproved latest claim",provenance:{originPath:"synthetic",conversionMethod:"text",type:"test"},duplicate:"new-source",idempotencyKey:id()});
        const result=await briefing(agent,{boardId:board.id,taskId:task.id});
        expect(result.pinned[0].revision).toBe(1);expect(result.updates[0].revision).toBe(2);expect(result.evidence[0].revision).toBe(1);
        const searched=await search(admin,{query:a.recordId,filter:"approved"});expect(searched.data.map(r=>r.revision)).toEqual([2]);
        expect((await search(admin,{query:a.recordId,history:true,filter:"approved"})).data.map(r=>r.revision)).toEqual([2,1]);
        expect((await database().query("SELECT data FROM pact.tasks WHERE id=$1",[task.id])).rows[0].data.contextLinks[0].revision).toBe(1);
    });
    it("keeps scoped guidance out of unrelated work and preserves visible conflicts",async()=>{
        const component=`component-${id()}`;
        const a=await approved("Production requirement","Production body",{scope:"production",components:[component]});
        const task=await createTask(admin,{boardId:board.id,schemaVersion:1,patch:{title:"Scope fixture"},idempotencyKey:id()});
        expect((await briefing(admin,{boardId:board.id,taskId:task.id,scope:"prototype",components:[component]})).relevant).toHaveLength(0);
        const p=await propose(admin,{recordId:a.recordId,baseRevision:1,slug:"fixture-conflict",title:"Conflict",body:"Competing claim",sources:[{sourceId:a.evidence.id,revision:1}],kind:"conflict",approvers:[],owner:admin.userId,rationale:"Synthetic reason: the fixture says so",nextAction:"Triaging",reviewOn:null,idempotencyKey:id()}).catch(()=>null);
        expect(p).toBeNull();
        // A second real fixture human is required even in a conflict test.
        const person=(await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'editor',false) RETURNING id",[`reviewer-${id()}@synthetic.invalid`])).rows[0];
        await propose(admin,{recordId:a.recordId,baseRevision:1,slug:"fixture-conflict",title:"Conflict",body:"Competing claim",sources:[{sourceId:a.evidence.id,revision:1}],kind:"conflict",approvers:[admin.userId,String(person.id)],owner:admin.userId,rationale:"Synthetic reason: the fixture says so",nextAction:"Collect both votes",reviewOn:null,idempotencyKey:id()});
        const result=await briefing(admin,{boardId:board.id,taskId:task.id,scope:"production",components:[component]});
        expect(result.relevant[0].conflicted).toBe(true);expect(result.review).toHaveLength(1);expect(result.gaps.join(" ")).toContain("No conflicting value");
    });
    it("invalidates approval when applicability changes and preserves it through application",async()=>{
        const a=await approved("Scope approval");
        // Two deciders, so the first approval leaves the case open and there is something to invalidate.
        const row=(await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'editor',false) RETURNING id",[`scope-${id()}@synthetic.invalid`])).rows[0];
        const second:Actor={userId:String(row.id),role:"editor",scopes:[],sectionScopes:[]};
        const p=await propose(admin,{recordId:a.recordId,baseRevision:1,slug:"scope-proposal",title:"Scope",body:"Same body",sources:[{sourceId:a.evidence.id,revision:1}],kind:"ordinary",approvers:[admin.userId,second.userId],owner:admin.userId,rationale:"Synthetic reason: the fixture says so",nextAction:"Review",reviewOn:null,idempotencyKey:id()});
        await vote(admin,{proposalId:p.id,revision:1,policyRevision:1,baseRevision:1,decision:"approve",reason:"Review",idempotencyKey:id()});
        await revise(admin,{proposalId:p.id,expectedRevision:1,baseRevision:1,body:p.body,sources:p.sources,owner:admin.userId,nextAction:"Review scope",reviewOn:null,reason:"Scope changed",applicability:{scope:"prototype",components:["example"]},idempotencyKey:id()});
        // The scope change voided the approval already given, so the other decider's approval does not
        // complete the policy and nothing is written to the document.
        await vote(second,{proposalId:p.id,revision:2,policyRevision:1,baseRevision:1,decision:"approve",reason:"Review the new scope",idempotencyKey:id()});
        expect(((await readContext(admin,{area:"review",id:p.id})) as {state:string}[])[0].state).toBe("open");
        await expect(apply(admin,{proposalId:p.id,expectedRevision:2,idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
    });
    it("rechecks documentation scope, board grants and revoked credentials for every read",async()=>{
        const a=await approved("Private linked record");
        const other=await createBoard(admin,{key:`O${id().replaceAll("-","").slice(0,10).toUpperCase()}`,name:"Other board",timezone:"UTC",idempotencyKey:id()});
        const hidden=await createTask(admin,{boardId:other.id,schemaVersion:1,patch:{title:"Hidden task title",contextLinks:[{recordId:a.recordId,revision:1,kind:"approved"}]},idempotencyKey:id()});
        const graph=await related(agent,{focus:{kind:"record",id:a.recordId}});expect(JSON.stringify(graph)).not.toContain(hidden.id);expect(JSON.stringify(graph)).not.toContain("Hidden task title");
        await expect(briefing(agent,{boardId:other.id,taskId:hidden.id})).rejects.toMatchObject({code:"NOT_FOUND"});
        await database().query("DELETE FROM api_keys_section_scopes WHERE parent_id=$1",[keyRow]);
        await expect(search(agent,{query:"private"})).rejects.toMatchObject({code:"FORBIDDEN"});
        await expect(related(agent,{focus:{kind:"record",id:a.recordId}})).rejects.toMatchObject({code:"FORBIDDEN"});
        await database().query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'documentation')",[keyRow]);
        await database().query("UPDATE api_keys SET revoked_at=now() WHERE id=$1",[keyRow]);
        await expect(tour(agent,{focus:{kind:"record",id:a.recordId}})).rejects.toMatchObject({code:"UNAUTHENTICATED"});
        await database().query("UPDATE api_keys SET revoked_at=NULL WHERE id=$1",[keyRow]);
    });
    it("shows the exact evidence and affected task in a bounded relationship view",async()=>{
        const a=await approved("Relationship fixture");
        const task=await createTask(admin,{boardId:board.id,schemaVersion:1,patch:{title:"Affected task",contextLinks:[{recordId:a.recordId,revision:1,kind:"approved"}]},idempotencyKey:id()});
        const graph=await related(agent,{focus:{kind:"record",id:a.recordId}});
        expect(graph.nodes.some(n=>n.id===task.id)).toBe(true);expect(graph.edges.map(e=>e.kind)).toContain("cites");
        const small=await related(agent,{focus:{kind:"record",id:a.recordId},limit:1});expect(small.nodes).toHaveLength(1);expect(small.hasMore).toBe(true);expect(small.edges).toHaveLength(0);
        await approved("Relationship update","Updated",{recordId:a.recordId,base:1});
        const bounded=await related(agent,{focus:{kind:"record",id:a.recordId,revision:1},limit:2});
        const nodeKeys=new Set(bounded.nodes.map(n=>`${n.kind}:${n.id}:${n.revision}`));expect(bounded.edges.every(e=>nodeKeys.has(e.from)&&nodeKeys.has(e.to))).toBe(true);
        const steps=await tour(agent,{focus:{kind:"record",id:a.recordId},detail:"technical"});expect(steps.steps.every(s=>s.citation&&s.revision)).toBe(true);
    });
    it("bridges legacy evidence only through unique migration provenance",async()=>{
        const first=id(),second=id(),slugA=`legacy-${id()}`,slugB=`legacy-${id()}`;
        for(const [sourceId,slug] of [[first,slugA],[second,slugB]])await database().query("INSERT INTO pact.sources(id,revision,title,body,provenance,content_hash,actor) VALUES($1,1,'Imported fixture','Evidence only',$2,'synthetic','migration:legacy-wiki')",[sourceId,JSON.stringify({legacy:{collection:"records",slug}})]);
        await database().query("INSERT INTO public.relations(from_collection,from_slug,to_collection,to_slug,kind) VALUES('records',$1,'records',$2,'impacts')",[slugA,slugB]);
        const graph=await related(agent,{focus:{kind:"source",id:first}});
        expect(graph.nodes.find(n=>n.id===second)?.classification).toBe("evidence");expect(graph.edges.map(e=>e.kind)).toContain("legacy_impacts");
        await database().query("INSERT INTO pact.sources(id,revision,title,body,provenance,content_hash,actor) VALUES($1,1,'Ambiguous fixture','Evidence only',$2,'synthetic','migration:legacy-wiki')",[id(),JSON.stringify({legacy:{collection:"records",slug:slugB}})]);
        const ambiguous=await related(agent,{focus:{kind:"source",id:first}});expect(ambiguous.nodes).toHaveLength(1);expect(ambiguous.gaps.join(" ")).toContain("no unique");
    });
    it("rejects malformed code graphs and retains immutable versioned evidence",async()=>{
        expect(()=>codeGraph.parse({nodes:[],edges:[{source:"missing",target:"missing",type:"calls",direction:"forward"}]})).toThrow();
        expect(()=>codeGraph.parse({nodes:[{id:"a",type:"file",name:"a",filePath:"../secret"}],edges:[]})).toThrow();
        const args={boardId:board.id,repository:"https://example.invalid/synthetic/repository",commit:"a".repeat(40),toolVersion:"synthetic-1",graph:{nodes:[{id:"file:a",type:"file",name:"a",summary:"Synthetic explanation",filePath:"src/a.ts"}],edges:[]},coverage:{paths:["src"],failures:[],complete:true},idempotencyKey:id()};
        const saved=await importCode(admin,args);expect((await importCode(admin,args)).id).toBe(saved.id);
        const result=await getCode(agent,{boardId:board.id,snapshotId:saved.id,expectedCommit:"b".repeat(40),changedPaths:["src/a.ts","src/missing.ts"]});expect(result.impact.changedNodeIds).toEqual(["file:a"]);expect(result.impact.unmappedPaths).toEqual(["src/missing.ts"]);expect(result.commitMatches).toBe(false);expect(result.classification).toBe("derived code analysis");
        await expect(importCode(agent,{...args,idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
    });
    it("uses shared browser/MCP handlers and versioned administrator discovery settings",async()=>{
        expect(readOperations.has("context.briefing")).toBe(true);expect(readOperations.has("code.import")).toBe(false);
        const old=await settings(admin,{});const result=await configure(admin,{expectedVersion:old.version,componentLinks:{authentication:["security"]},idempotencyKey:id()});expect(result.version).toBe(old.version+1);
        const linked=await approved("Configured component requirement","Mapped",{components:["security"]});
        const query={query:linked.recordId,filter:"knowledge"};
        const original=await search(admin,query);
        expect(original.data).toHaveLength(1);
        expect(await operations["context.search"](admin,query)).toEqual({...original,data:[{...original.data[0],webUrl:expect.stringContaining("/knowledge?id="+linked.recordId)}]});
        const task=await createTask(admin,{boardId:board.id,schemaVersion:1,patch:{title:"Mapped component task"},idempotencyKey:id()});
        expect((await briefing(admin,{boardId:board.id,taskId:task.id,components:["authentication"]})).relevant.some(r=>r.id===linked.recordId)).toBe(true);
        await expect(configure(admin,{expectedVersion:old.version,componentLinks:{},idempotencyKey:id()})).rejects.toMatchObject({code:"VERSION_CONFLICT"});
        await expect(configure(agent,{expectedVersion:result.version,componentLinks:{},idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
    });
});
