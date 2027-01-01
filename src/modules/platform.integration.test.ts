import pg from "pg";
import { vi } from "vitest";
import { workspace } from "./workspace";
import type { OverviewPage } from "./overview";
import { fixtureCapture as capture, fixturePropose as propose, fixtureRevise as revise, fixtureUpdate as update } from "@/modules/context/test-fixtures";
import { acquireStream, releaseStream, renewStream } from "./stream-leases";
import { housekeeping } from "../jobs/housekeeping";
import { rateLimit } from "./rate-limit";
import { beforeAll,afterAll,describe,it,expect } from "vitest";
import { readFile } from "node:fs/promises";
import { database,id } from "./db";
import { type Actor } from "./identity";
import { createBoard,createTask,updateTask,configureBoard,listTasks,getTask,bulkUpdate,taskHistory,boards,type Board } from "./tasks/service";
import { comment,exportTasks } from "./tasks/collaboration";
import { vote,apply,readContext,setState } from "./context/service";
import { dailyDigest } from "../jobs/digest";
import { operations } from "./operations";
import { processOutbox } from "../jobs/outbox";
import { runSchedules,saveSchedule,occurrenceInstant } from "../jobs/recurrence";
import { Temporal } from "@js-temporal/polyfill";
import { configureGithub,receiveGithub,processGithub } from "./integrations/github";
import { mondayImport } from "./tasks/migration";
import { queueTaskAction,retryTaskAction,rebaseTaskAction } from "./context/pending";
import { triage } from "./context/triage";
import { notifications,subscribe } from "./tasks/collaboration";
import { listEvents } from "./tasks/feed";
import { listAgents,saveAgent,ensureMemberAgent } from "./agents";
import { deliverWebhooks,verifyWebhookSignature } from "../jobs/webhooks";
import { createHmac } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../mcp/tools";
import { instanceSettings, configureInstance } from "./instance-settings";
import type { WikiBackend } from "../mcp/backend";

const enabled=!!process.env.PACT_TEST_DATABASE_URL;
describe.skipIf(!enabled)("isolated PostgreSQL task and agreement contracts",()=>{
    let admin:Actor,editor:Actor,reader:Actor,agent:Actor,bot:Actor,board:Awaited<ReturnType<typeof createBoard>>;
    let botIdentity:{id:string;handle:string;version:number},editorHandle:string;
    beforeAll(async()=>{
        const uri=new URL(process.env.PACT_TEST_DATABASE_URL!);
        if(!["localhost","127.0.0.1"].includes(uri.hostname)||!uri.pathname.endsWith("_test"))throw new Error("Tests require an isolated local *_test database");
        process.env.DATABASE_URL=uri.toString();process.env.PACT_SESSION_SECRET=id()+id();process.env.PACT_JOBS_ENABLED="true";
        await database().query(await readFile(new URL("./schema.sql",import.meta.url),"utf8"));
        const actors=[];
        for(const role of ["admin","editor","reader"]){const row=(await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id",[`${role}-${id()}@synthetic.invalid`,role])).rows[0];actors.push({userId:String(row.id),role,scopes:[],sectionScopes:[]} as Actor);}
        [admin,editor,reader]=actors;
        board=await createBoard(admin,{key:`T${id().replaceAll("-","").slice(0,10).toUpperCase()}`,name:"Synthetic contract board",timezone:"America/New_York",idempotencyKey:id()});
        const keyId=id().slice(0,12);const key=(await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic scoped key',$1,'not-a-live-key',$2,$3) RETURNING id",[keyId,Number(editor.userId),JSON.stringify([board.id])])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read'),(2,$1,'tasks:write'),(3,$1,'wiki:read'),(4,$1,'wiki:write')",[key.id]);
        agent={...editor,keyId};
        // A durable agent identity linked to a second scoped key: the actor for agent-to-agent collaboration checks.
        const suffix=id().replaceAll("-","").slice(0,8);editorHandle=`editor-${suffix}`;
        await database().query("UPDATE users SET handle=$1 WHERE id=$2",[editorHandle,Number(editor.userId)]);
        botIdentity=await saveAgent(admin,{handle:`bot-${suffix}`,name:"Synthetic reviewer bot",description:"Synthetic fixture",sponsorUserId:editor.userId!,idempotencyKey:id()});
        const botKeyId=id().slice(0,12);const botKey=(await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids,agent_id) VALUES('Synthetic agent key',$1,'not-a-live-key',$2,$3,$4) RETURNING id",[botKeyId,Number(editor.userId),JSON.stringify([board.id]),botIdentity.id])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read'),(2,$1,'tasks:write')",[botKey.id]);
        bot={...editor,keyId:botKeyId,agentId:botIdentity.id};
    },30000);
    afterAll(async()=>{await database().end();delete (globalThis as typeof globalThis&{pactPool?:unknown}).pactPool;});
    it("paginates complete task histories without losing microsecond ties or accepting another actor's cursor",async()=>{
        const historyBoard=await createBoard(admin,{key:"J"+id().replaceAll("-","").slice(0,10).toUpperCase(),name:"History fixture",timezone:"UTC",idempotencyKey:id()});
        const task=await createTask(editor,{boardId:historyBoard.id,schemaVersion:historyBoard.schema_version,idempotencyKey:id(),patch:{title:"History pagination fixture"}});
        await database().query("INSERT INTO pact.comments(id,task_id,actor,body,created_at) SELECT gen_random_uuid(),$1,$2,'History '||n,TIMESTAMPTZ '2020-01-01 00:00:00.000001+00'+n*interval '1 microsecond' FROM generate_series(1,61) n",[task.id,`user:${editor.userId}`]);
        await database().query("WITH inserted AS (INSERT INTO pact.events(id,board_id,task_id,actor,operation,data,created_at) SELECT gen_random_uuid(),$1,$2,$3,'fixture.history','{}',TIMESTAMPTZ '2020-01-01 00:00:00.000001+00'+n*interval '1 microsecond' FROM generate_series(1,55) n RETURNING id,board_id,task_id,operation) INSERT INTO pact.outbox(id,payload) SELECT id,jsonb_build_object('boardId',board_id,'taskId',task_id,'operation',operation) FROM inserted",[historyBoard.id,task.id,`user:${editor.userId}`]);
        const first=await getTask(editor,{boardId:historyBoard.id,taskId:task.id,historyLimit:10});
        expect(first.comments).toHaveLength(10);expect(first.activity).toHaveLength(10);
        expect(first.comments[0].body).toBe("History 52");
        await expect(taskHistory(reader,{boardId:historyBoard.id,taskId:task.id,kind:"comments",cursor:first.commentsNextCursor})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        await expect(taskHistory(editor,{boardId:historyBoard.id,taskId:task.id,kind:"activity",cursor:first.commentsNextCursor})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        await comment(editor,{boardId:historyBoard.id,taskId:task.id,body:"Arrived after the first page",idempotencyKey:id()});
        for(const kind of ["comments","activity"] as const){
            const seen=new Set(first[kind].map((row:{id:string})=>row.id));
            let cursor=first[kind==="comments"?"commentsNextCursor":"activityNextCursor"];
            while(cursor){const page=await taskHistory(editor,{boardId:historyBoard.id,taskId:task.id,kind,limit:10,cursor});for(const row of page.data){expect(seen.has(row.id)).toBe(false);seen.add(row.id);}cursor=page.nextCursor;}
            expect(seen.size).toBe(kind==="comments"?61:56);
        }
        const other=await createBoard(admin,{key:'H'+id().replaceAll('-','').slice(0,10).toUpperCase(),name:'Other history board',timezone:'UTC',idempotencyKey:id()});
        await expect(taskHistory(editor,{boardId:other.id,taskId:task.id,kind:"comments"})).rejects.toMatchObject({code:"NOT_FOUND"});
    });
    it("refuses oversized exports before transferring histories and preserves small CSV exports",async()=>{
        const isolated=await createBoard(admin,{key:'X'+id().replaceAll('-','').slice(0,10).toUpperCase(),name:'Export limits',timezone:'UTC',idempotencyKey:id()});
        const task=await createTask(editor,{boardId:isolated.id,schemaVersion:1,idempotencyKey:id(),patch:{title:'Export fixture'}});
        await createTask(editor,{boardId:isolated.id,schemaVersion:1,idempotencyKey:id(),patch:{title:'Second CSV row for the byte limit'}});
        await comment(editor,{boardId:isolated.id,taskId:task.id,body:'x'.repeat(8000),idempotencyKey:id()});
        const oldTasks=process.env.PACT_EXPORT_TASK_LIMIT,oldBytes=process.env.PACT_EXPORT_BYTES_LIMIT;
        try{
            process.env.PACT_EXPORT_TASK_LIMIT='1';
            await expect(exportTasks(editor,{boardId:isolated.id,format:'csv'})).rejects.toMatchObject({code:'VALIDATION_ERROR'});
            process.env.PACT_EXPORT_TASK_LIMIT='10';process.env.PACT_EXPORT_BYTES_LIMIT='5000';
            await expect(exportTasks(editor,{boardId:isolated.id,format:'csv'})).resolves.toMatchObject({format:'csv'});
            await expect(exportTasks(editor,{boardId:isolated.id,format:'json',history:true})).rejects.toMatchObject({code:'VALIDATION_ERROR'});
        }finally{
            if(oldTasks===undefined)delete process.env.PACT_EXPORT_TASK_LIMIT;else process.env.PACT_EXPORT_TASK_LIMIT=oldTasks;
            if(oldBytes===undefined)delete process.env.PACT_EXPORT_BYTES_LIMIT;else process.env.PACT_EXPORT_BYTES_LIMIT=oldBytes;
        }
    });
    it("dashboard totals include records beyond list limits and preserve board permissions",async()=>{
        const isolated=await createBoard(admin,{key:'Q'+id().replaceAll('-','').slice(0,10).toUpperCase(),name:'Totals fixture',timezone:'America/New_York',idempotencyKey:id()});
        const seed=await createTask(editor,{boardId:isolated.id,schemaVersion:1,idempotencyKey:id(),patch:{title:'Count fixture',assigneeId:editor.userId,dueDate:'2000-01-01'}});
        await database().query("INSERT INTO pact.tasks(id,board_id,data) SELECT gen_random_uuid(),$1,$2::jsonb FROM generate_series(1,204)",[isolated.id,JSON.stringify(seed.data)]);
        expect(await operations['tasks.totals'](editor,{boardId:isolated.id})).toEqual({open:205,overdue:205,available:0});
        expect((await listTasks(editor,{boardId:isolated.id,query:{view:'my-open',limit:8}})).data).toHaveLength(8);
        await expect(operations['tasks.totals'](agent,{boardId:isolated.id})).rejects.toMatchObject({code:'NOT_FOUND'});
        const overview=(actor:Actor,boardIds:string[])=>operations["tasks.overview"](actor,{boardIds}) as Promise<OverviewPage[]>;
        const ids=[board.id,isolated.id];
        expect((await overview(agent,ids)).map(row=>row.boardId)).toEqual([board.id]);
        expect((await overview(reader,ids)).find(row=>row.boardId===isolated.id)?.counts).toEqual({open:0,available:0,overdue:0});
        const page=(await overview(editor,ids)).find(row=>row.boardId===isolated.id)!;
        expect(page.counts).toEqual({open:205,available:0,overdue:205});
        expect(page.assigned).toHaveLength(8);
        const record=id();
        await database().query("INSERT INTO pact.records(id,slug,title,revision) VALUES($1,$2,'Many versions',50)",[record,id()]);
        await database().query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) SELECT $1,n,'test','[]','legacy' FROM generate_series(1,50)n",[record]);
        const spy=vi.spyOn(pg.Client.prototype,"query");
        const cost=async(run:()=>Promise<unknown>)=>{
            spy.mockClear();await run();return spy.mock.calls.length;
        };
        try{
            expect(await cost(()=>overview(editor,ids))).toBe(await cost(()=>overview(editor,[isolated.id])));
            expect(await cost(()=>workspace(reader))).toBe(5);
            expect(await cost(()=>operations["tasks.events"](reader,{boardId:isolated.id}))).toBe(3);
            expect(await cost(()=>operations["notifications.feed"](reader,{}))).toBe(6);
            expect(await cost(()=>readContext(reader,{area:"records",id:record,history:true}))).toBe(6);
            const list=(limit:number)=>listTasks(reader,{boardId:isolated.id,query:{limit}});
            expect(await cost(()=>list(1))).toBe(await cost(()=>list(20)));
            expect(spy.mock.calls.some(([sql])=>String(sql).includes("GROUP BY c.data->>'parentId'"))).toBe(true);
        }finally{spy.mockRestore();}
        const before=await operations['context.totals'](editor,{}) as {documents:number};
        const prefix='totals-'+id();
        await database().query("INSERT INTO pact.records(id,slug,title,revision) SELECT gen_random_uuid(),$1||n,'Totals document',1 FROM generate_series(1,205) n",[prefix]);
        expect((await operations['context.totals'](editor,{}) as {documents:number}).documents).toBeGreaterThanOrEqual(before.documents+205);
        const summaryTitle='Summary fixture '+id();
        const source=await capture(editor,{title:summaryTitle,body:'Long evidence '.repeat(3000),provenance:{originPath:'synthetic-summary',type:'test',conversionMethod:'fixture'},duplicate:'new-source',createDocument:true,idempotencyKey:id()});
        const full=await readContext(editor,{area:'sources',id:source.id});
        const short=await readContext(editor,{area:'sources',summary:true,search:summaryTitle});
        expect(short[0].body).toBeUndefined();expect(short[0].excerpt.length).toBeLessThanOrEqual(2000);
        const tiny=await readContext(editor,{area:'sources',summary:true,excerptLength:100,search:summaryTitle});expect(tiny[0].excerpt).toBe(full[0].body.slice(0,100));
        for(const excerptLength of [99,2001,"1) --"])await expect(readContext(editor,{area:'sources',summary:true,excerptLength})).rejects.toThrow();
        expect(short[0].documents).toEqual(full[0].documents);expect(short[0].documents).toHaveLength(1);
        expect(JSON.stringify(short).length).toBeLessThan(JSON.stringify(full).length/5);
        // Two deciders, so the editor's approval never completes the policy: this is about what awaiting reads, not about applying.
        const decision=await propose(admin,{title:`Awaiting latest vote ${id()}`,slug:'awaiting-'+id(),baseRevision:0,kind:'ordinary',body:'Proposed text',rationale:'Regression',sources:[{sourceId:source.id,revision:1}],approvers:[editor.userId,admin.userId],owner:admin.userId,nextAction:'Review',reviewOn:null,idempotencyKey:id()});
        const voteInput={proposalId:decision.id,revision:decision.revision,policyRevision:decision.policy_revision,baseRevision:decision.base_revision,reason:'Fixture'};
        await vote(editor,{...voteInput,decision:'approve',idempotencyKey:id()});
        expect(await readContext(editor,{area:'review',id:decision.id,awaiting:editor.userId})).toHaveLength(0);
        await vote(editor,{...voteInput,decision:'object',idempotencyKey:id()});
        expect(await readContext(editor,{area:'review',id:decision.id,awaiting:editor.userId,summary:true})).toHaveLength(0);
        expect(await readContext(admin,{area:'review',id:decision.id,awaiting:admin.userId,summary:true})).toHaveLength(0);

        expect((await readContext(editor,{area:'records',id:source.document.id}))[0].body).toBe('Long evidence '.repeat(3000));
        await database().query("DELETE FROM pact.tasks WHERE board_id=$1 AND id<>$2",[isolated.id,seed.id]);
        await database().query("DELETE FROM pact.records WHERE slug LIKE $1",[prefix+'%']);
    });
    it("serializes live admission, recovers expiry and separates preview budgets",async()=>{
        const leases=await Promise.allSettled(Array.from({length:4},()=>acquireStream(editor)));
        const accepted=leases.flatMap(x=>x.status==='fulfilled'?[x.value]:[]);
        expect(accepted).toHaveLength(3);expect(leases.filter(x=>x.status==='rejected')).toHaveLength(1);
        for(const lease of accepted)await releaseStream(lease);
        const priorLimit=process.env.PACT_STREAM_INSTANCE_LIMIT;process.env.PACT_STREAM_INSTANCE_LIMIT='2';
        try{const instance=await Promise.allSettled([editor,admin,reader].map(actor=>acquireStream(actor)));const ok=instance.flatMap(x=>x.status==='fulfilled'?[x.value]:[]);expect(ok).toHaveLength(2);for(const lease of ok)await releaseStream(lease);}finally{if(priorLimit===undefined)delete process.env.PACT_STREAM_INSTANCE_LIMIT;else process.env.PACT_STREAM_INSTANCE_LIMIT=priorLimit;}
        const expired=await acquireStream(editor);await database().query("UPDATE pact.stream_leases SET expires_at=now()-interval '1 second' WHERE id=$1",[expired]);
        expect(await renewStream(expired)).toBe(false);
        const current=await acquireStream(editor);expect(await renewStream(current)).toBe(true);await releaseStream(current);
        const window=Math.floor(Date.now()/60000);
        await database().query("INSERT INTO pact.rate_limits(actor,window_id,count) VALUES($1,$2,100000) ON CONFLICT(actor,window_id) DO UPDATE SET count=100000",['preview:user:'+editor.userId,window]);
        await expect(rateLimit(editor,'preview')).rejects.toMatchObject({code:'RATE_LIMITED'});
        await expect(rateLimit(editor)).resolves.toBeUndefined();
        await database().query("INSERT INTO pact.rate_limits(actor,window_id,count) VALUES($1,$2,1)",['old-'+id(),window-2000]);
        const prior=process.env.PACT_JOBS_ENABLED;process.env.PACT_JOBS_ENABLED='false';
        try{expect((await housekeeping()).counters).toBeGreaterThanOrEqual(1);}finally{process.env.PACT_JOBS_ENABLED=prior;}
    });
    it("keeps 90 days of MCP request telemetry",async()=>{
        const key='usage-'+id();
        await database().query("INSERT INTO public.mcp_usage_events(key_id,rpc_method,outcome,status_code,duration_ms,created_at) SELECT $1,m,'success',200,1,now()-d::interval FROM (VALUES('old','91 days'),('kept','89 days'),('today','0 days')) v(m,d)",[key]);
        expect((await housekeeping()).usage).toBeGreaterThanOrEqual(1);
        expect((await database().query("SELECT rpc_method FROM public.mcp_usage_events WHERE key_id=$1 ORDER BY created_at",[key])).rows.map(r=>r.rpc_method)).toEqual(['kept','today']);
        await database().query("DELETE FROM public.mcp_usage_events WHERE key_id=$1",[key]);
    });
    const create=(title=`Synthetic task ${id()}`)=>createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title}});
    it("AT-06/07 denies viewers and rechecks grants, board scope, revocation and disabled sponsors",async()=>{
        await expect(createTask(reader,{boardId:board.id,schemaVersion:1,idempotencyKey:id(),patch:{title:"Denied"}})).rejects.toMatchObject({code:"FORBIDDEN"});
        await expect(listTasks(agent,{boardId:id()})).rejects.toMatchObject({code:"NOT_FOUND"});
        const key=id(),args={boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:key,patch:{title:"Replay authorization"}};
        await createTask(agent,args);
        await database().query("UPDATE api_keys SET revoked_at=now() WHERE key_id=$1",[agent.keyId]);
        await expect(createTask(agent,args)).rejects.toMatchObject({code:"UNAUTHENTICATED"});
        await database().query("UPDATE api_keys SET revoked_at=NULL WHERE key_id=$1",[agent.keyId]);
        await database().query("UPDATE users SET disabled=true WHERE id=$1",[Number(editor.userId)]);
        await expect(listTasks(agent,{boardId:board.id})).rejects.toMatchObject({code:"UNAUTHENTICATED"});
        await database().query("UPDATE users SET disabled=false WHERE id=$1",[Number(editor.userId)]);
    });
    it("AT-08/09 concurrent edits conflict; exact retries commit one task and event",async()=>{
        const args={boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Concurrent"}};
        const [first,replay]=await Promise.all([createTask(editor,args),createTask(editor,args)]);expect(first.id).toBe(replay.id);
        await expect(createTask(editor,{...args,patch:{title:"Different"}})).rejects.toMatchObject({code:"IDEMPOTENCY_CONFLICT"});
        const results=await Promise.allSettled(["Human","Agent"].map((title,i)=>updateTask(i?agent:editor,{boardId:board.id,taskId:first.id,expectedVersion:1,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title}})));
        expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);expect(results.filter(r=>r.status==="rejected")).toHaveLength(1);
        expect((await getTask(reader,{boardId:board.id,taskId:first.id})).version).toBe(2);
    });
    it("AT-09 outbox failure rolls back task and activity",async()=>{
        await database().query(`CREATE OR REPLACE FUNCTION pact.test_fail_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.payload->>'boardId'=TG_ARGV[0] THEN RAISE EXCEPTION 'Synthetic outbox failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER test_outbox_failure BEFORE INSERT ON pact.outbox FOR EACH ROW EXECUTE FUNCTION pact.test_fail_outbox('${board.id}')`);
        try {await expect(create("Must roll back")).rejects.toThrow();}
        finally {await database().query("DROP TRIGGER test_outbox_failure ON pact.outbox; DROP FUNCTION pact.test_fail_outbox()");}
        expect((await database().query("SELECT 1 FROM pact.tasks WHERE title='Must roll back' AND board_id=$1",[board.id])).rowCount).toBe(0);
    });
    it("AT-02 typed fields validate and rename retains values",async()=>{
        const field={id:"estimate",label:"Estimate",type:"number" as const,required:false,retired:false,options:[]};
        board=await configureBoard(admin,{boardId:board.id,expectedSchemaVersion:board.schema_version,definition:{...board.definition,fields:[field]},idempotencyKey:id()});
        await expect(createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Invalid type",customValues:{estimate:"3"}}})).rejects.toThrow();
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Valid type",customValues:{estimate:3}}});
        board=await configureBoard(admin,{boardId:board.id,expectedSchemaVersion:board.schema_version,definition:{...board.definition,fields:[{...field,label:"Effort"}]},idempotencyKey:id()});
        expect((await getTask(editor,{boardId:board.id,taskId:task.id})).data.customValues.estimate).toBe(3);
        await expect(configureBoard(editor,{boardId:board.id,expectedSchemaVersion:board.schema_version,idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
    });
    it("a refused type, status or priority names the board's valid ids",async()=>{
        const valid=(options:{id:string;retired?:boolean}[])=>options.filter(o=>!o.retired).map(o=>o.id);
        await expect(createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Guessed type",type:"task"}})).rejects.toMatchObject({
            code:"VALIDATION_ERROR",message:`Invalid type "task". This board's types are: ${valid(board.definition.types).join(", ")} (boards.list definition.types)`,
            details:{field:"type",value:"task",valid:valid(board.definition.types)},
        });
        await expect(createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Guessed status",statusId:"open"}})).rejects.toMatchObject({details:{field:"statusId",valid:valid(board.definition.statuses)}});
        await expect(createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Guessed priority",priorityId:"p1"}})).rejects.toMatchObject({details:{field:"priorityId",valid:valid(board.definition.priorities)}});
    });
    it("AT-04 bulk returns an explicit stale outcome alongside success",async()=>{
        const a=await create(),b=await create();const items=[a,b].map((t,i)=>({boardId:board.id,taskId:t.id,schemaVersion:board.schema_version,expectedVersion:i?99:1,idempotencyKey:id(),patch:{statusId:"in-progress"}}));
        const results=await bulkUpdate(editor,{items});expect(results.map(r=>r.ok)).toEqual([true,false]);
    });
    it("AT-10 traverses more than 200 tasks and rejects a changed-query cursor",async()=>{
        for(let i=0;i<205;i++)await create(`Pagination fixture ${i} ${id()}`);
        let cursor:string|undefined;const ids=new Set<string>();let page;
        do{page=await listTasks(reader,{boardId:board.id,query:{search:"Pagination fixture",limit:80,cursor}});for(const row of page.data)ids.add(row.id);cursor=page.nextCursor??undefined;}while(cursor);
        expect(ids.size).toBe(205);
        const first=await listTasks(reader,{boardId:board.id,query:{limit:10}});
        await expect(listTasks(reader,{boardId:board.id,query:{search:"changed",cursor:first.nextCursor}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
    },30000);
    it("AT-11 comment authorship and replay-safe notifications",async()=>{
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Notify",assigneeId:reader.userId}});
        const c=await comment(editor,{boardId:board.id,taskId:task.id,body:"Original",idempotencyKey:id()});
        await expect(comment(reader,{boardId:board.id,taskId:task.id,commentId:c.id,expectedVersion:1,body:"Impersonation",idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
        await Promise.all([processOutbox(1000),processOutbox(1000)]);await processOutbox(1000);
        const rows=await database().query("SELECT event_id,count(*) FROM pact.notifications WHERE task_id=$1 GROUP BY event_id HAVING count(*)>1",[task.id]);expect(rows.rowCount).toBe(0);
    });
    it("draft owners cannot bypass triage, including closed drafts and previously opened unsafe drafts",async()=>{
        const source=await capture(editor,{title:`Policy audit ${id()}`,body:"Synthetic evidence",provenance:{originPath:`audit/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const keyId=id(),key=(await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id) VALUES('Synthetic policy test',$1,'not-a-live-key',$2) RETURNING id",[keyId,editor.userId])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'wiki:read'),(2,$1,'wiki:write')",[key.id]);
        await database().query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'documentation')",[key.id]);
        const scoped={...editor,keyId};
        for(const approvers of [[],[editor.userId!]]) {
            let draft=await propose(editor,{title:`Untriaged ${id()}`,slug:`audit-${id()}`,baseRevision:0,kind:"ordinary",body:"Unapproved wording",sources:[{sourceId:source.id,revision:1}],owner:editor.userId,approvers,rationale:"Synthetic regression",nextAction:"Review",reviewOn:null,idempotencyKey:id()});
            const transition=(state:string)=>({proposalId:draft.id,expectedRevision:draft.revision,state,reason:"Regression",reviewOn:null,nextAction:"Review",idempotencyKey:id()});
            await expect(setState(editor,transition("open"))).rejects.toMatchObject({code:"FORBIDDEN"});
            const server=createMcpServer({} as WikiBackend,scoped),client=new Client({name:"policy-regression",version:"1"});
            const [serverSide,clientSide]=InMemoryTransport.createLinkedPair();
            try {
                await Promise.all([server.connect(serverSide),client.connect(clientSide)]);
                const response=await client.callTool({name:"context.state",arguments:{input:transition("open")}});
                expect(response.isError).toBe(true);
                expect(JSON.stringify(response.content)).toContain("administrator must confirm");
            } finally {await client.close();await server.close();}
            draft=await setState(editor,transition("rejected"));
            await expect(setState(editor,transition("open"))).rejects.toMatchObject({code:"FORBIDDEN"});
            // Simulate an open draft left by the old vulnerable version. Neither voting nor applying repairs its policy.
            await database().query("UPDATE pact.proposals SET state='open' WHERE id=$1",[draft.id]);
            await expect(vote(editor,{proposalId:draft.id,revision:draft.revision,policyRevision:draft.policy_revision,baseRevision:0,decision:"approve",reason:"",idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
            await expect(apply(editor,{proposalId:draft.id,expectedRevision:draft.revision,idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
            draft=await triage(admin,{proposalId:draft.id,expectedRevision:draft.revision,kind:"ordinary",approvers:[editor.userId!],owner:editor.userId!,nextAction:"Review",reviewOn:null,reason:"Administrator confirms policy",idempotencyKey:id()});
            draft=await setState(editor,transition("rejected"));
            draft=await setState(editor,transition("open"));
            await vote(editor,{proposalId:draft.id,revision:draft.revision,policyRevision:draft.policy_revision,baseRevision:0,decision:"approve",reason:"Reviewed",idempotencyKey:id()});
            const applied=await apply(editor,{proposalId:draft.id,expectedRevision:draft.revision,idempotencyKey:id()});
            expect(applied.evidence.approvers).toEqual([editor.userId]);
        }
    });
    it("Gates B/C and AT-18 require every exact human vote and apply once",async()=>{
        const source=await capture(admin,{title:"Synthetic meeting",body:"Explicitly synthetic evidence",provenance:{originPath:"synthetic-test",type:"transcript",conversionMethod:"plain text fixture"},duplicate:"new-source",idempotencyKey:id()});
        const input={title:`Synthetic decision ${id()}`,slug:`synthetic-${id()}`,baseRevision:0,kind:"conflict",body:"Proposed wording",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,approvers:[admin.userId,editor.userId],rationale:"Synthetic reason: the fixture says so",nextAction:"Collect agreement",reviewOn:null,idempotencyKey:id()};
        let p=await propose(admin,input);
        const voteFor=(who:Actor,decision="approve")=>vote(who,{proposalId:p.id,revision:p.revision,baseRevision:p.base_revision,policyRevision:p.policy_revision,decision,reason:"Synthetic vote",idempotencyKey:id()});
        await expect(voteFor(agent)).rejects.toMatchObject({code:"FORBIDDEN"});await voteFor(admin);
        await expect(apply(admin,{proposalId:p.id,expectedRevision:p.revision,idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
        await voteFor(editor,"object");await expect(apply(admin,{proposalId:p.id,expectedRevision:p.revision,idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
        p=await revise(admin,{proposalId:p.id,expectedRevision:p.revision,baseRevision:0,body:"Revised wording",sources:input.sources,owner:admin.userId,nextAction:"Renew agreement",reviewOn:null,reason:"Resolve objection",idempotencyKey:id()});
        await expect(apply(admin,{proposalId:p.id,expectedRevision:p.revision,idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
        await voteFor(admin);await voteFor(editor);
        const results=await Promise.all([apply(admin,{proposalId:p.id,expectedRevision:p.revision,idempotencyKey:id()}),apply(admin,{proposalId:p.id,expectedRevision:p.revision,idempotencyKey:id()})]);expect(results[0].id).toBe(results[1].id);
        const pinned=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Pinned",contextLinks:[{recordId:p.record_id,revision:1,kind:"approved"}]}});expect(pinned.data.contextLinks![0].revision).toBe(1);
        await expect(createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Invalid pin",contextLinks:[{recordId:p.record_id,revision:2,kind:"approved"}]}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
    });
    it("the last agreement applies the decision itself, and an earlier one leaves it waiting",async()=>{
        const source=await capture(editor,{title:`Agreement fixture ${id()}`,body:"Synthetic",provenance:{originPath:`agreement/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        // A reader among the deciders: agreement is the authority here, not the right to edit the wiki.
        const decision=await propose(admin,{title:`Agreement decision ${id()}`,slug:`agreement-${id()}`,baseRevision:0,kind:"ordinary",body:"Agreed wording",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,approvers:[admin.userId,reader.userId],rationale:"Synthetic reason: the fixture says so",nextAction:"Agree",reviewOn:null,idempotencyKey:id()});
        const approve=(who:Actor)=>vote(who,{proposalId:decision.id,revision:decision.revision,policyRevision:decision.policy_revision,baseRevision:decision.base_revision,decision:"approve",reason:"Synthetic",idempotencyKey:id()}) as Promise<{applied?:{id:string;revision:number;record_id:string}}>;
        // One approval of two writes nothing: the decision is still waiting on the other person.
        expect((await approve(admin)).applied).toBeUndefined();
        expect(((await readContext(editor,{area:"review",id:decision.id})) as {state:string}[])[0].state).toBe("open");
        expect(((await readContext(editor,{area:"records",id:decision.record_id})) as {revision:number}[])[0].revision).toBe(0);
        // The second completes the policy, so the wording becomes the document's next version there and then.
        const settled=await approve(reader);
        expect(settled.applied?.revision).toBe(1);
        const [applied]=(await readContext(editor,{area:"review",id:decision.id})) as {state:string;application_id:string|null;applied_revision:number|null}[];
        expect(applied).toMatchObject({state:"applied",application_id:settled.applied!.id,applied_revision:1});
        expect(((await readContext(editor,{area:"records",id:decision.record_id})) as {body:string}[])[0].body).toBe("Agreed wording");
        // The receipt is the ordinary one, naming everyone who agreed, and asking to apply returns it rather than writing a second.
        const [change]=(await readContext(editor,{area:"changes",id:settled.applied!.id})) as {evidence:{approvers:string[]}}[];
        expect(change.evidence.approvers).toEqual([admin.userId,reader.userId]);
        expect((await apply(admin,{proposalId:decision.id,expectedRevision:decision.revision,idempotencyKey:id()}) as {id:string}).id).toBe(settled.applied!.id);
    });
    it("naming deciders keeps the votes of people still named, and a rewording still voids them",async()=>{
        const source=await capture(editor,{title:`Carry fixture ${id()}`,body:"Synthetic",provenance:{originPath:`carry/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        type Case={id:string;revision:number;policy_revision:number;base_revision:number;carriedVotes?:{userId:string;decision:string;fromVoteId:string;voteId:string}[];applied?:{id:string;revision:number}};
        let decision=await propose(admin,{title:`Carry decision ${id()}`,slug:`carry-${id()}`,baseRevision:0,kind:"ordinary",body:"Agreed wording",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,approvers:[admin.userId,reader.userId],rationale:"Synthetic reason: the fixture says so.",nextAction:"Review",reviewOn:null,idempotencyKey:id()}) as Case;
        const approve=(who:Actor,d:Case)=>vote(who,{proposalId:d.id,revision:d.revision,policyRevision:d.policy_revision,baseRevision:d.base_revision,decision:"approve",reason:"Synthetic",idempotencyKey:id()}) as Promise<Case&{id:string}>;
        const first=await approve(admin,decision);
        const name=(approvers:string[],d:Case)=>triage(admin,{proposalId:d.id,expectedRevision:d.revision,kind:"ordinary",approvers,owner:admin.userId!,nextAction:"Review",reviewOn:null,reason:"Adding a decider",idempotencyKey:id()}) as Promise<Case>;
        // Adding a decider moves the revision, and the approval already given comes with it.
        decision=await name([admin.userId!,reader.userId!,editor.userId!],decision);
        expect(decision.carriedVotes).toEqual([{userId:admin.userId,decision:"approve",fromVoteId:first.id,voteId:expect.any(String)}]);
        const [open]=await readContext(admin,{area:"review",id:decision.id,awaiting:admin.userId}) as unknown[];
        expect(open).toBeUndefined();
        // Someone taken off the list loses their vote: it does not come back when they are named again.
        decision=await name([reader.userId!,editor.userId!],decision);
        expect(decision.carriedVotes).toBeUndefined();
        decision=await name([admin.userId!,reader.userId!,editor.userId!],decision);
        expect(decision.carriedVotes).toBeUndefined();
        await approve(admin,decision);
        // A revise that only renames deciders carries too; one that changes the wording voids everything.
        const reviseInput=(d:Case,body:string,approvers?:string[])=>({proposalId:d.id,expectedRevision:d.revision,baseRevision:d.base_revision,body,sources:[{sourceId:source.id,revision:1}],owner:admin.userId,nextAction:"Review",reviewOn:null,reason:"Synthetic",...(approvers?{approvers}:{}),idempotencyKey:id()});
        decision=await revise(admin,reviseInput(decision,"Agreed wording",[admin.userId!,reader.userId!,editor.userId!])) as Case;
        expect(decision.carriedVotes?.map(v=>v.userId)).toEqual([admin.userId]);
        decision=await revise(admin,reviseInput(decision,"Agreed wording",[admin.userId!,reader.userId!,editor.userId!])) as Case;
        await approve(reader,decision);
        decision=await revise(admin,reviseInput(decision,"Reworded")) as Case;
        expect(decision.carriedVotes).toBeUndefined();
        // Carried or cast, the approvals that complete the policy apply the decision, and the receipt lists them.
        await approve(admin,decision);await approve(reader,decision);
        const settled=await approve(editor,decision);
        expect(settled.applied?.revision).toBe(1);
        // Taking off the only person who had not agreed leaves an agreement, and agreement applies itself.
        let second=await propose(admin,{title:`Carry second ${id()}`,slug:`carry-second-${id()}`,baseRevision:0,kind:"ordinary",body:"Second wording",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,approvers:[admin.userId,reader.userId],rationale:"Synthetic reason.",nextAction:"Review",reviewOn:null,idempotencyKey:id()}) as Case;
        await approve(admin,second);
        second=await name([admin.userId!],second);
        expect(second.applied?.revision).toBe(1);
    });
    it("a draft reaches the administrators, and an objection reaches the owner and the work it blocks",async()=>{
        const source=await capture(editor,{title:`Reach fixture ${id()}`,body:"Synthetic",provenance:{originPath:`reach/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const base={baseRevision:0,kind:"ordinary",sources:[{sourceId:source.id,revision:1}],rationale:"Synthetic reason.",nextAction:"Review",reviewOn:null};
        type Case={id:string;decision_key:string;revision:number;policy_revision:number;base_revision:number;state:string};
        // An editor's proposal is a draft: every administrator is told it is waiting for deciders.
        const draft=await propose(editor,{...base,title:`Reach draft ${id()}`,slug:`reach-draft-${id()}`,body:"Draft wording",owner:editor.userId,suggestedApprovers:[reader.userId],idempotencyKey:id()}) as Case;
        expect(draft.state).toBe("draft");
        expect((await operations["context.totals"](admin,{}) as {triage:number}).triage).toBeGreaterThanOrEqual(1);
        expect((await operations["context.totals"](editor,{}) as {triage:number}).triage).toBe(0);
        await processOutbox(1000);
        const drafted=(await notifications(admin,{})).find(n=>n.data.proposalId===draft.id);
        expect(drafted).toMatchObject({task_id:null,data:{operation:"decision.drafted",decisionKey:draft.decision_key,reason:"triage"}});
        expect((await notifications(editor,{})).some(n=>n.data.proposalId===draft.id)).toBe(false);
        // An objection on a decision that blocks a task: the owner and the task's assignee hear of it, and the task shows it.
        const decision=await propose(admin,{...base,title:`Reach decision ${id()}`,slug:`reach-${id()}`,body:"Contested wording",owner:editor.userId,approvers:[admin.userId,reader.userId],idempotencyKey:id()}) as Case;
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Waits on the reach decision",assigneeId:admin.userId},decisions:[{decision:decision.decision_key,blocking:true}]});
        const objected=await vote(reader,{proposalId:decision.id,revision:decision.revision,policyRevision:decision.policy_revision,baseRevision:decision.base_revision,decision:"object",reason:"Section 2 contradicts the register",idempotencyKey:id()}) as {notified:{owner:string;tasks:string[]}};
        expect(objected.notified).toEqual({owner:editor.userId,tasks:[task.task_key]});
        await processOutbox(1000);
        expect((await notifications(editor,{})).find(n=>n.data.proposalId===decision.id&&!n.task_id)).toMatchObject({data:{operation:"decision.objected",reason:"owner"}});
        expect((await notifications(admin,{})).find(n=>n.task_id===task.id&&n.data.operation==="decision.objected")).toMatchObject({data:{operation:"decision.objected",decisionKey:decision.decision_key,reason:"assigned"}});
        const after=await getTask(editor,{boardId:board.id,taskId:task.id}) as {data:{statusId:string};version:number;decisions:{objections:{userId:string;reason:string}[]}[];activity:{operation:string}[]};
        expect(after.data.statusId).toBe(task.data.statusId);
        expect(after.version).toBe(task.version);
        expect(after.decisions[0].objections).toEqual([expect.objectContaining({userId:reader.userId,reason:"Section 2 contradicts the register"})]);
        expect(after.activity.some(a=>a.operation==="decision.objected")).toBe(true);
        // Approving afterwards withdraws the objection from the task.
        await vote(reader,{proposalId:decision.id,revision:decision.revision,policyRevision:decision.policy_revision,baseRevision:decision.base_revision,decision:"approve",reason:"Fixed",idempotencyKey:id()});
        expect(((await getTask(editor,{boardId:board.id,taskId:task.id})) as {decisions:{objections:unknown[]}[]}).decisions[0].objections).toEqual([]);
    });
    it("draft totals follow live triage permission for browser sessions and plain or identity-linked keys",async()=>{
        const source=await capture(editor,{title:`Triage count ${id()}`,body:"Synthetic",provenance:{originPath:`triage-count/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        await propose(editor,{title:`Triage count draft ${id()}`,slug:`triage-count-${id()}`,baseRevision:0,kind:"ordinary",body:"Count this draft",sources:[{sourceId:source.id,revision:1}],owner:editor.userId,rationale:"Synthetic reason.",nextAction:"Name the deciders",reviewOn:null,idempotencyKey:id()});
        const totals=(actor:Actor)=>operations["context.totals"](actor,{}) as Promise<{triage:number}>;
        const browserCount=(await totals(admin)).triage;
        expect(browserCount).toBeGreaterThanOrEqual(1);
        expect((await totals(editor)).triage).toBe(0);
        const makeKey=async(sponsor:Actor,agentId?:string)=>{
            const keyId=id().slice(0,12);
            const key=(await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,agent_id) VALUES('Synthetic triage count key',$1,'not-a-live-key',$2,$3) RETURNING id",[keyId,Number(sponsor.userId),agentId??null])).rows[0];
            await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'wiki:read')",[key.id]);
            await database().query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'documentation')",[key.id]);
            return {id:key.id,actor:{...sponsor,keyId,...(agentId?{agentId}:{})}};
        };
        const grant=async(keyId:string,value:string,order:number)=>{await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES($1,$2,$3)",[order,keyId,value]);};
        const key=await makeKey(admin);
        expect((await totals(key.actor)).triage).toBe(0);
        await grant(key.id,"wiki:decide",2);
        expect((await totals(key.actor)).triage).toBe(0);
        await grant(key.id,"wiki:write",3);
        expect((await totals(key.actor)).triage).toBe(browserCount);
        await database().query("DELETE FROM api_keys_scopes WHERE parent_id=$1 AND value='wiki:decide'",[key.id]);
        expect((await totals(key.actor)).triage).toBe(0);
        await grant(key.id,"wiki:decide",2);
        expect((await totals(key.actor)).triage).toBe(browserCount);
        // A cached admin actor cannot retain authority after the sponsor's role changes.
        await database().query("UPDATE users SET role='editor' WHERE id=$1",[Number(admin.userId)]);
        try{expect((await totals(key.actor)).triage).toBe(0);expect((await totals(admin)).triage).toBe(0);}
        finally{await database().query("UPDATE users SET role='admin' WHERE id=$1",[Number(admin.userId)]);}
        await database().query("UPDATE users SET disabled=true WHERE id=$1",[Number(admin.userId)]);
        try{await expect(totals(key.actor)).rejects.toMatchObject({code:"UNAUTHENTICATED"});}
        finally{await database().query("UPDATE users SET disabled=false WHERE id=$1",[Number(admin.userId)]);}
        await database().query("UPDATE api_keys SET revoked_at=now() WHERE id=$1",[key.id]);
        await expect(totals(key.actor)).rejects.toMatchObject({code:"UNAUTHENTICATED"});
        await database().query("UPDATE api_keys SET revoked_at=NULL,expires_at=now()-interval '1 minute' WHERE id=$1",[key.id]);
        await expect(totals(key.actor)).rejects.toMatchObject({code:"UNAUTHENTICATED"});
        await database().query("UPDATE api_keys SET expires_at=NULL WHERE id=$1",[key.id]);
        await database().query("DELETE FROM api_keys_section_scopes WHERE parent_id=$1",[key.id]);
        await expect(totals(key.actor)).rejects.toMatchObject({code:"FORBIDDEN"});
        const nonAdmin=await makeKey(editor);
        await grant(nonAdmin.id,"wiki:write",2);await grant(nonAdmin.id,"wiki:decide",3);
        expect((await totals({...nonAdmin.actor,role:"admin"})).triage).toBe(0);
        const identity=await saveAgent(admin,{handle:`triage-${id().slice(0,8)}`,name:"Synthetic triage agent",sponsorUserId:admin.userId!,idempotencyKey:id()});
        const identityKey=await makeKey(admin,identity.id);
        await grant(identityKey.id,"wiki:write",2);await grant(identityKey.id,"wiki:decide",3);
        expect((await totals(identityKey.actor)).triage).toBe(browserCount);
        await database().query("UPDATE pact.agents SET disabled=true WHERE id=$1",[identity.id]);
        await expect(totals(identityKey.actor)).rejects.toMatchObject({code:"UNAUTHENTICATED"});
    });
    it("an administrator-sponsored key with wiki:decide names deciders when it raises, updates or revises a decision",async()=>{
        const source=await capture(editor,{title:`Agent deciders ${id()}`,body:"Synthetic",provenance:{originPath:`agent-deciders/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const makeKey=async(sponsor:Actor,scopes:string[])=>{
            const keyId=id().slice(0,12);
            const key=(await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id) VALUES('Synthetic decider key',$1,'not-a-live-key',$2) RETURNING id",[keyId,Number(sponsor.userId)])).rows[0];
            for(const [order,value] of scopes.entries())await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES($1,$2,$3)",[order+1,key.id,value]);
            await database().query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'documentation')",[key.id]);
            return {...sponsor,keyId} as Actor;
        };
        const decider=await makeKey(admin,["wiki:read","wiki:write","wiki:decide"]);
        const plain=await makeKey(admin,["wiki:read","wiki:write"]);
        const editorKey=await makeKey(editor,["wiki:read","wiki:write","wiki:decide"]);
        const raise=(actor:Actor,extra:Record<string,unknown>)=>propose(actor,{title:`Agent decider ${id()}`,slug:`agent-decider-${id()}`,baseRevision:0,kind:"ordinary",body:"Agent wording",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,rationale:"Synthetic reason: the sponsor asked",nextAction:"Decide",reviewOn:null,idempotencyKey:id(),...extra}) as Promise<{id:string;state:string;approvers:string[];suggested_approvers?:string[];revision:number;policy_revision:number;base_revision:number;record_id:string}>;
        // Naming people opens the decision at once, with a policy that voting accepts.
        const opened=await raise(decider,{approvers:[editor.userId]});
        expect(opened.state).toBe("open");expect(opened.approvers).toEqual([editor.userId]);
        await vote(editor,{proposalId:opened.id,revision:opened.revision,policyRevision:opened.policy_revision,baseRevision:0,decision:"approve",reason:"Agreed",idempotencyKey:id()});
        expect((await database().query("SELECT revision FROM pact.records WHERE id=$1",[opened.record_id])).rows[0].revision).toBe(1);
        // Naming nobody still leaves a draft for triage.
        expect((await raise(decider,{})).state).toBe("draft");
        // Without the grant, or under a sponsor who is not an administrator, named people become suggestions.
        for(const actor of [plain,editorKey]){
            const drafted=await raise(actor,{approvers:[editor.userId]});
            expect(drafted.state).toBe("draft");expect(drafted.approvers).toEqual([]);expect(drafted.suggested_approvers).toEqual([editor.userId]);
        }
        await expect(raise(decider,{kind:"conflict",approvers:[editor.userId]})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        // An update to the published document opens the same way.
        const updated=await update(decider,{recordId:opened.record_id,body:"Agent wording, updated",rationale:"Synthetic reason: the sponsor asked",provenance:{originPath:"agent-deciders/update",type:"test",conversionMethod:"fixture"},approvers:[admin.userId,editor.userId],idempotencyKey:id()}) as {id:string;state:string;approvers:string[];revision:number;base_revision:number};
        expect(updated.state).toBe("open");expect(updated.approvers).toEqual([admin.userId,editor.userId]);
        // Changing who decides an open decision needs the same authority.
        const reviseInput={proposalId:updated.id,expectedRevision:updated.revision,baseRevision:updated.base_revision,body:"Agent wording, updated",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,nextAction:"Decide",reviewOn:null,reason:"Sponsor named the decider",approvers:[editor.userId]};
        await expect(revise(plain,{...reviseInput,idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
        const revised=await revise(decider,{...reviseInput,idempotencyKey:id()}) as {approvers:string[];revision:number;policy_revision:number};
        expect(revised.approvers).toEqual([editor.userId]);
        await vote(editor,{proposalId:updated.id,revision:revised.revision,policyRevision:revised.policy_revision,baseRevision:updated.base_revision,decision:"approve",reason:"Agreed",idempotencyKey:id()});
        expect((await database().query("SELECT revision FROM pact.records WHERE id=$1",[opened.record_id])).rows[0].revision).toBe(2);
    });
    it("AT-13/14 overlaps create only the latest occurrence; DST policy is explicit",async()=>{
        const definition={frequency:"daily" as const,interval:1,weekdays:[1],startDate:"2026-03-01",time:"02:30",timezone:"America/New_York",endDate:null,count:null,dueOffset:1,owner:admin.userId!};
        expect(occurrenceInstant(Temporal.PlainDate.from("2026-03-08"),definition).toString()).toBe("2026-03-08T07:00:00Z");
        expect(occurrenceInstant(Temporal.PlainDate.from("2026-11-01"),{...definition,time:"01:30"}).toString()).toBe("2026-11-01T05:30:00Z");
        const schedule=await saveSchedule(admin,{boardId:board.id,definition,template:{title:"Recurring synthetic task"},paused:false,idempotencyKey:id()});
        await Promise.all([runSchedules(Temporal.Instant.from("2026-03-10T15:00:00Z")),runSchedules(Temporal.Instant.from("2026-03-10T15:00:00Z"))]);
        const rows=(await database().query("SELECT * FROM pact.occurrences WHERE schedule_id=$1",[schedule.id])).rows;expect(rows).toHaveLength(1);expect(rows[0].skipped.count).toBe(9);
    });
    it("AT-20 archive pauses schedules and restore does not resume them",async()=>{
        const before=board.schema_version;board=await configureBoard(admin,{boardId:board.id,expectedSchemaVersion:before,archived:true,idempotencyKey:id()});
        expect((await database().query("SELECT 1 FROM pact.schedules WHERE board_id=$1 AND NOT paused",[board.id])).rowCount).toBe(0);
        board=await configureBoard(admin,{boardId:board.id,expectedSchemaVersion:board.schema_version,archived:false,idempotencyKey:id()});
        expect((await database().query("SELECT 1 FROM pact.schedules WHERE board_id=$1 AND NOT paused",[board.id])).rowCount).toBe(0);
    });
    it("AT-22 validates dates and links; CSV protects formulas while JSON retains values",async()=>{
        await expect(createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Bad date",dueDate:"2026-02-30"}})).rejects.toThrow();
        await expect(createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Bad URL",externalLinks:[{provider:"other",url:"javascript:alert(1)"}]}})).rejects.toThrow();
        const title="=SUM(1,2)";await create(title);
        const csv=await exportTasks(reader,{boardId:board.id,format:"csv",query:{search:title}});expect('content' in csv&&csv.content).toContain("'=SUM(1,2)");
        const json=await exportTasks(reader,{boardId:board.id,format:"json",query:{search:title}});expect('tasks' in json&&json.tasks?.[0].data.title).toBe(title);
    });
    it("AT-03/12 filters custom values with AND/OR and honors calendar views",async()=>{
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Calendar fixture",dueDate:"2020-01-01",reviewOn:"2099-01-01",customValues:{estimate:12}}});
        const result=await listTasks(reader,{boardId:board.id,query:{view:"overdue",filters:[{field:"custom:estimate",op:"after",value:10},{field:"statusId",op:"in",value:["todo","blocked"]}]}});
        expect(result.data.map(t=>t.id)).toContain(task.id);
        const review=await listTasks(reader,{boardId:board.id,query:{search:"Calendar fixture",view:"review"}});expect(review.data).toHaveLength(0);
        const current=await getTask(editor,{boardId:board.id,taskId:task.id});const noOp=await updateTask(editor,{boardId:board.id,taskId:task.id,schemaVersion:board.schema_version,expectedVersion:current.version,idempotencyKey:id(),patch:{title:"Calendar fixture"}});expect(noOp.version).toBe(current.version);
        await expect(updateTask(editor,{boardId:board.id,taskId:task.id,schemaVersion:board.schema_version,expectedVersion:current.version,idempotencyKey:id(),patch:{version:99}})).rejects.toThrow();
    });
    it("AT-15/16 verifies signed mapping and replays a bounded PR transition once",async()=>{
        process.env.PACT_EXTERNAL_EFFECTS_ENABLED="true";process.env.GITHUB_WEBHOOK_SECRET="synthetic-integration-test-secret";
        const repoId=String(Date.now());await configureGithub(admin,{boardId:board.id,repositoryId:repoId,installationId:"999999",repository:"synthetic-only/fixture",fromStatus:"in-progress",toStatus:"in-review",enabled:true,idempotencyKey:id()});
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Synthetic driving PR",statusId:"in-progress",externalLinks:[{provider:"github",url:"https://github.com/synthetic-only/fixture/pull/42",driving:true}]}});
        const body=JSON.stringify({action:"closed",repository:{id:repoId},installation:{id:999999},pull_request:{number:42,merged:true,merged_at:"2026-01-01T10:00:00Z",html_url:"https://github.com/synthetic-only/fixture/pull/42"}}),delivery=id();
        const request=(signature:string,deliveryId=delivery)=>new Request("http://localhost/api/github",{method:"POST",headers:{"x-github-event":"pull_request","x-github-delivery":deliveryId,"x-hub-signature-256":signature},body});
        expect((await receiveGithub(request("sha256=00"))).status).toBe(401);
        const signature="sha256="+createHmac("sha256",process.env.GITHUB_WEBHOOK_SECRET).update(body).digest("hex");
        expect((await receiveGithub(request(signature))).status).toBe(202);await processGithub();
        expect((await getTask(editor,{boardId:board.id,taskId:task.id})).data.statusId).toBe("in-review");
        await receiveGithub(request(signature));await processGithub();expect((await getTask(editor,{boardId:board.id,taskId:task.id})).version).toBe(2);
        await updateTask(editor,{boardId:board.id,taskId:task.id,expectedVersion:2,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{statusId:"in-progress"}});
        await receiveGithub(request(signature,id()));await processGithub();
        expect((await getTask(editor,{boardId:board.id,taskId:task.id})).data.statusId).toBe("in-progress");
        process.env.PACT_EXTERNAL_EFFECTS_ENABLED="false";
    });
    it("AT-19 preserves an applied decision when its separate task action conflicts",async()=>{
        const application=(await database().query("SELECT * FROM pact.applications ORDER BY created_at DESC LIMIT 1")).rows[0];
        const task=await create("Pending action target");
        const action=await queueTaskAction(editor,{applicationId:application.id,boardId:board.id,taskId:task.id,expectedVersion:99,schemaVersion:board.schema_version,patch:{title:"Must remain pending"},idempotencyKey:id()});
        const first=await retryTaskAction(editor,{actionId:action.id,boardId:board.id});expect(first.state).toBe("pending");
        await retryTaskAction(editor,{actionId:action.id,boardId:board.id});expect((await database().query("SELECT * FROM pact.applications WHERE id=$1",[application.id])).rowCount).toBe(1);
        expect((await getTask(editor,{boardId:board.id,taskId:task.id})).data.title).toBe("Pending action target");
        const args={boardId:board.id,actionId:action.id,expectedInputKey:action.input.idempotencyKey,expectedVersion:1,schemaVersion:board.schema_version,idempotencyKey:id()};
        await rebaseTaskAction(editor,args);await rebaseTaskAction(editor,args);
        await expect(rebaseTaskAction(editor,{...args,idempotencyKey:id()})).rejects.toMatchObject({code:"VERSION_CONFLICT"});
        expect((await retryTaskAction(editor,{actionId:action.id,boardId:board.id})).state).toBe("done");
        await retryTaskAction(editor,{actionId:action.id,boardId:board.id});
        const updated=await getTask(editor,{boardId:board.id,taskId:task.id});expect(updated.data.title).toBe("Must remain pending");expect(updated.version).toBe(2);
        expect((await database().query("SELECT 1 FROM pact.applications WHERE id=$1",[application.id])).rowCount).toBe(1);
    });
    it("AT-22 task-only keys cannot read approved pins in task or pending action responses",async()=>{
        const application=(await database().query("SELECT * FROM pact.applications ORDER BY created_at DESC LIMIT 1")).rows[0];
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Scoped context fixture",contextLinks:[{recordId:application.record_id,revision:application.revision,kind:"approved"}]}});
        const scoped=await operations["tasks.get"](agent,{boardId:board.id,taskId:task.id});
        expect(JSON.stringify(scoped)).not.toContain(application.record_id);
        // Queueing work from an applied decision names that decision, so a task-only key is refused.
        await expect(queueTaskAction(agent,{applicationId:application.id,boardId:board.id,taskId:task.id,expectedVersion:task.version,schemaVersion:board.schema_version,patch:{title:"Scoped pending change"},idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
        const pending=await operations["context.pending_tasks"](agent,{boardId:board.id});
        expect(JSON.stringify(pending)).not.toContain(application.record_id);
    });
    it("AT-11/12 daily digest deduplicates overlapping workers by local date",async()=>{
        await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Digest fixture",assigneeId:editor.userId,dueDate:"2020-01-01"}});
        const instant=Temporal.Instant.from("2026-09-09T12:00:00Z");
        await Promise.all([dailyDigest(instant),dailyDigest(instant)]);
        expect((await database().query("SELECT 1 FROM pact.digests WHERE board_id=$1 AND user_id=$2 AND local_date='2026-09-09'",[board.id,editor.userId])).rowCount).toBe(1);
    });
    it("AT-21 dry run makes no task writes and imports keep synthetic legacy IDs once",async()=>{
        const sourceBoardId=String(Date.now()),args={boardId:board.id,sourceBoardId,csv:"Item ID,Title,Status,Owner,Unsupported\n1001,Synthetic migrated task,Planned,Unknown,test\n1002,Synthetic child,Planned,,test",archiveUrl:"https://example.invalid/synthetic-archive",mapping:{idColumn:"Item ID",titleColumn:"Title",statusColumn:"Status",assigneeColumn:"Owner",statuses:{Planned:"todo"},users:{}}};
        const before=(await database().query("SELECT count(*) n FROM pact.tasks WHERE board_id=$1",[board.id])).rows[0].n;
        const dry=await mondayImport(admin,args);expect(dry.dryRun).toBe(true);expect(dry.report.unsupportedColumns).toContain("Unsupported");
        expect((await database().query("SELECT count(*) n FROM pact.tasks WHERE board_id=$1",[board.id])).rows[0].n).toBe(before);
        const applyArgs={...args,reviewedHash:dry.report.hash,idempotencyKey:id()};await mondayImport(admin,applyArgs);await mondayImport(admin,applyArgs);
        expect((await database().query("SELECT 1 FROM pact.tasks WHERE legacy_source=$1",[`monday:${sourceBoardId}`])).rowCount).toBe(2);
    });
    it("AT-21b imports priorities, several owners, info links and updates as provenance comments once",async()=>{
        const sourceBoardId=String(Date.now()+1);
        const csv=`Item ID,Name,Status,Owner,Priority,Info,Created On,Due Date\n2001,Multi-owner item,Ready to Review,"Editor Person, Reader Person, Unknown Person",Critical ⚠️,https://example.invalid/docs/1,2026-09-01,2026-09-30\n2002,Solo item,New Requests,Reader Person,Medium,not a link,,`;
        const updatesCsv=`Item ID,Item Name,User,Created At,Update Content,Post ID,Parent Post ID,Asset IDs\n2001,Multi-owner item,Reader Person,2026-09-02T10:00:00Z,"@Editor Person please look, line two",9001,,\n2001,Multi-owner item,Editor Person,2026-09-03T10:00:00Z,Reply text,9002,9001,555\n2999,Missing item,Reader Person,2026-09-03T10:00:00Z,Orphan update,9003,,`;
        const args={boardId:board.id,sourceBoardId,csv,updatesCsv,archiveUrl:"https://example.invalid/monday-archive",mapping:{idColumn:"Item ID",titleColumn:"Name",statusColumn:"Status",assigneeColumn:"Owner",priorityColumn:"Priority",infoColumn:"Info",createdColumn:"Created On",dueColumn:"Due Date",statuses:{"Ready to Review":"in-review","New Requests":"todo"},priorities:{"Critical ⚠️":"urgent",Medium:"normal"},users:{"Editor Person":editor.userId!,"Reader Person":reader.userId!}},updatesMapping:{parentPostIdColumn:"Parent Post ID",assetsColumn:"Asset IDs"}};
        const dry=await mondayImport(admin,args);
        expect(dry.report.updates).toEqual({total:3,matched:2,existing:0});
        expect(dry.report.issues.map(i=>i.message)).toEqual(expect.arrayContaining([expect.stringContaining("Unmapped user: Unknown Person"),expect.stringContaining("Update 9003 belongs to an item"),expect.stringContaining("Info column is not an HTTP link")]));
        await expect(mondayImport(admin,{...args,mapping:{...args.mapping,priorities:{}},reviewedHash:dry.report.hash,idempotencyKey:id()})).rejects.toMatchObject({code:"VERSION_CONFLICT"});
        const applyArgs={...args,reviewedHash:dry.report.hash,idempotencyKey:id()};
        const applied=await mondayImport(admin,applyArgs) as {importedUpdates:number};expect(applied.importedUpdates).toBe(2);
        const task=(await database().query("SELECT * FROM pact.tasks WHERE legacy_source=$1 AND legacy_id='2001'",[`monday:${sourceBoardId}`])).rows[0];
        expect(task.data).toMatchObject({statusId:"in-review",priorityId:"urgent",assigneeId:editor.userId,dueDate:"2026-09-30",legacy:{owners:["Editor Person","Reader Person","Unknown Person"],createdOn:"2026-09-01"}});
        expect(task.data.externalLinks.map((l:{url:string})=>l.url)).toEqual(["https://example.invalid/docs/1","https://example.invalid/monday-archive"]);
        expect((await database().query("SELECT 1 FROM pact.subscriptions WHERE task_id=$1 AND user_id=$2",[task.id,reader.userId])).rowCount).toBe(1);
        const comments=(await database().query("SELECT legacy_id,body,mentions FROM pact.comments WHERE task_id=$1 ORDER BY created_at,legacy_id",[task.id])).rows;
        expect(comments.map(c=>c.legacy_id).sort()).toEqual(["owners","update:9001","update:9002"]);
        const reply=comments.find(c=>c.legacy_id==="update:9002");
        expect(reply.body).toContain("Editor Person wrote in Monday on 2026-09-03T10:00:00Z (reply to post 9001):");expect(reply.body).toContain("asset IDs 555");expect(reply.mentions).toEqual([]);
        const solo=(await database().query("SELECT data FROM pact.tasks WHERE legacy_source=$1 AND legacy_id='2002'",[`monday:${sourceBoardId}`])).rows[0].data;
        expect(solo.description).toBe("not a link");expect(solo.assigneeId).toBe(reader.userId);
        // A second reviewed run adds nothing and reports the comments as already imported.
        const again=await mondayImport(admin,args);expect(again.report.updates.existing).toBe(2);expect(again.report.existing).toBe(2);
        const rerun=await mondayImport(admin,{...args,reviewedHash:again.report.hash,idempotencyKey:id()}) as {importedUpdates:number};expect(rerun.importedUpdates).toBe(0);
        expect((await database().query("SELECT count(*)::int AS n FROM pact.comments WHERE task_id=$1",[task.id])).rows[0].n).toBe(3);
        expect((await database().query("SELECT count(*)::int AS n FROM pact.events WHERE task_id=$1 AND operation='tasks.import-updates'",[task.id])).rows[0].n).toBe(1);
    });
    it("AT-26 agent identities are assignable, own an inbox, appear in my work and stop with the identity",async()=>{
        expect((await listAgents(reader,{})).some(a=>a.id===botIdentity.id)).toBe(true);
        await expect(saveAgent(editor,{handle:"not-allowed",name:"x",sponsorUserId:editor.userId!,idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
        await expect(saveAgent(admin,{handle:editorHandle,name:"Collides with a member",sponsorUserId:editor.userId!,idempotencyKey:id()})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Handoff to agent",assigneeId:botIdentity.id}});
        expect((await listTasks(bot,{boardId:board.id,query:{view:"my"}})).data.map(t=>t.id)).toContain(task.id);
        await processOutbox(1000);
        const inbox=await notifications(bot,{unreadOnly:true});
        expect(inbox.some(n=>n.task_id===task.id&&n.data.reason==="assigned"&&n.data.actor===`user:${editor.userId}`)).toBe(true);
        await notifications(bot,{readIds:inbox.map(n=>n.id)});expect((await notifications(bot,{unreadOnly:true})).length).toBe(0);
        await expect(notifications(agent,{})).rejects.toMatchObject({code:"FORBIDDEN"});
        await expect(subscribe(agent,{boardId:board.id,taskId:task.id,subscribed:true})).rejects.toMatchObject({code:"FORBIDDEN"});
        // The agent's own edit is recorded under its durable identity and never notifies itself.
        const updated=await updateTask(bot,{boardId:board.id,taskId:task.id,schemaVersion:board.schema_version,expectedVersion:task.version,idempotencyKey:id(),patch:{statusId:"in-progress"}});
        expect(updated.data.updatedBy).toBe(`agent:${botIdentity.id}`);
        await processOutbox(1000);expect((await notifications(bot,{unreadOnly:true})).length).toBe(0);
        const disabled=await saveAgent(admin,{agentId:botIdentity.id,expectedVersion:botIdentity.version,handle:botIdentity.handle,name:"Synthetic reviewer bot",sponsorUserId:editor.userId!,disabled:true,idempotencyKey:id()});
        await expect(listTasks(bot,{boardId:board.id})).rejects.toMatchObject({code:"UNAUTHENTICATED"});
        await expect(createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Cannot assign disabled agent",assigneeId:botIdentity.id}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        botIdentity=await saveAgent(admin,{agentId:botIdentity.id,expectedVersion:disabled.version,handle:botIdentity.handle,name:"Synthetic reviewer bot",sponsorUserId:editor.userId!,disabled:false,idempotencyKey:id()});
    });
    it("a member without an agent identity gets one for their first key, and later keys reuse it",async()=>{
        const suffix=id().replaceAll("-","").slice(0,8),email=`reader-${suffix}@synthetic.invalid`;
        await database().query("UPDATE users SET handle=$1,email=$2,display_name=$3 WHERE id=$4",[`reader-${suffix}`,email,"Synthetic Reader",Number(reader.userId)]);
        // Another agent already holds the natural handle, so the new identity takes the next free one.
        const squatter=await saveAgent(admin,{handle:`reader-${suffix}-agent`,name:"Holds the natural handle",sponsorUserId:admin.userId!,idempotencyKey:id()});
        const member={id:reader.userId!,email,displayName:"Synthetic Reader",handle:`reader-${suffix}`};
        const first=await ensureMemberAgent(reader,member);
        expect(first.handle).toBe(`reader-${suffix}-agent-2`);
        const created=(await listAgents(reader,{})).find(a=>a.id===first.id)!;
        expect({name:created.name,sponsor:created.sponsor_user_id,disabled:created.disabled}).toEqual({name:"Synthetic Reader's agent",sponsor:reader.userId,disabled:false});
        const [again,concurrent]=await Promise.all([ensureMemberAgent(reader,member),ensureMemberAgent(reader,member)]);
        expect([again.id,concurrent.id]).toEqual([first.id,first.id]);
        expect((await database().query("SELECT count(*)::int AS n FROM pact.agents WHERE sponsor_user_id=$1",[reader.userId])).rows[0].n).toBe(1);
        expect((await ensureMemberAgent(admin,{id:editor.userId!,email:"editor@synthetic.invalid",handle:editorHandle})).id).toBe(botIdentity.id);
        expect(squatter.handle).toBe(`reader-${suffix}-agent`);
    });
    it("AT-27 mentions resolve handles, notify and subscribe recipients, and report unresolved names",async()=>{
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Mention thread",assigneeId:reader.userId}});
        const ask=await comment(editor,{boardId:board.id,taskId:task.id,body:`@${botIdentity.handle} please review this; @nobody-${id().slice(0,6)} is unknown`,idempotencyKey:id()});
        expect(ask.mentions).toEqual([`agent:${botIdentity.id}`]);expect(ask.unresolvedMentions).toHaveLength(1);
        await processOutbox(1000);
        const inbox=await notifications(bot,{unreadOnly:true});
        expect(inbox.some(n=>n.task_id===task.id&&n.data.reason==="mentioned")).toBe(true);
        expect((await database().query("SELECT 1 FROM pact.subscriptions WHERE task_id=$1 AND user_id=$2",[task.id,`agent:${botIdentity.id}`])).rowCount).toBe(1);
        const reply=await comment(bot,{boardId:board.id,taskId:task.id,body:`Reviewed. @${editorHandle} two findings attached; @${botIdentity.handle} self-mention should not notify.`,idempotencyKey:id()});
        expect(reply.actor).toBe(`agent:${botIdentity.id}`);
        const before=(await database().query("SELECT count(*)::int AS n FROM pact.notifications WHERE user_id=$1",[`agent:${botIdentity.id}`])).rows[0].n;
        await processOutbox(1000);
        const editorInbox=await notifications(editor,{unreadOnly:true});
        expect(editorInbox.some(n=>n.task_id===task.id&&n.data.reason==="mentioned"&&n.data.actor===`agent:${botIdentity.id}`)).toBe(true);
        expect((await database().query("SELECT count(*)::int AS n FROM pact.notifications WHERE user_id=$1",[`agent:${botIdentity.id}`])).rows[0].n).toBe(before);
        // Editing the comment keeps earlier mentions from notifying twice.
        await comment(bot,{boardId:board.id,taskId:task.id,commentId:reply.id,expectedVersion:reply.version,body:`Reviewed again. @${editorHandle} same findings.`,idempotencyKey:id()});
        await processOutbox(1000);
        expect((await database().query("SELECT count(*)::int AS n FROM pact.notifications WHERE user_id=$1 AND task_id=$2 AND data->>'reason'='mentioned'",[editor.userId,task.id])).rows[0].n).toBe(1);
    });
    it("AT-28 the board feed is commit-ordered, resumable, filterable and redacted for task-only keys",async()=>{
        const all:number[]=[];let after=0,page;
        do{page=await listEvents(reader,{boardId:board.id,after,limit:50});all.push(...page.data.map(e=>e.seq));after=page.cursor;}while(page.hasMore);
        expect(all.length).toBe((await database().query("SELECT count(*)::int AS n FROM pact.events WHERE board_id=$1",[board.id])).rows[0].n);
        expect(all.every((seq,i)=>i===0||seq>all[i-1])).toBe(true);
        const created=await Promise.all(Array.from({length:6},(_,i)=>createTask(i%2?bot:editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:`Feed fixture ${i} ${id()}`}})));
        const delta=await listEvents(bot,{boardId:board.id,after});
        expect(delta.data.map(e=>e.task_id).sort()).toEqual(created.map(t=>t.id).sort());
        expect(delta.data.every(e=>e.task_key&&e.task_title?.startsWith("Feed fixture"))).toBe(true);
        const agentsOnly=await listEvents(reader,{boardId:board.id,after,agentsOnly:true});
        expect(agentsOnly.data).toHaveLength(3);expect(agentsOnly.data.every(e=>e.actor===`agent:${botIdentity.id}`)).toBe(true);
        expect((await listEvents(reader,{boardId:board.id,taskId:created[0].id,operations:["tasks.create"]})).data).toHaveLength(1);
        await expect(listEvents(agent,{boardId:id()})).rejects.toMatchObject({code:"NOT_FOUND"});
        const application=(await database().query("SELECT * FROM pact.applications ORDER BY created_at DESC LIMIT 1")).rows[0];
        const pinned=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Pinned context redaction check",contextLinks:[{recordId:application.record_id,revision:application.revision,kind:"approved"}]}});
        const scoped=await operations["tasks.events"](bot,{boardId:board.id,taskId:pinned.id});
        expect(JSON.stringify(scoped)).not.toContain(application.record_id);
        // Activity reads newest first and pages backwards, so a reader opens on what just happened.
        const latest=await listEvents(reader,{boardId:board.id,latest:true,limit:4});
        expect(latest.data.map(e=>e.seq)).toEqual([...latest.data.map(e=>e.seq)].sort((a,b)=>b-a));
        expect(latest.hasMore).toBe(true);expect(latest.oldest).toBe(Math.min(...latest.data.map(e=>e.seq)));
        const older=await listEvents(reader,{boardId:board.id,latest:true,limit:4,before:latest.oldest!});
        expect(older.data.every(e=>e.seq<latest.oldest!)).toBe(true);
        // Searching a task key reaches the whole board, not only the page already read.
        const byTask=await listEvents(reader,{boardId:board.id,search:created[0].task_key!.toLowerCase()});
        expect(byTask.data.length).toBeGreaterThan(0);expect(byTask.data.every(e=>e.task_id===created[0].id)).toBe(true);
        expect((await listEvents(reader,{boardId:board.id,search:"Feed fixture 1"})).data.every(e=>e.task_title?.startsWith("Feed fixture 1 "))).toBe(true);
        expect((await listEvents(reader,{boardId:board.id,search:"%"})).data).toHaveLength(0);
        // A person filter follows the identity, so the same agent's events match whichever way it authenticated.
        const byPerson=await listEvents(reader,{boardId:board.id,after,people:[botIdentity.id]});
        expect(byPerson.data).toHaveLength(3);expect(byPerson.data.every(e=>e.actor===`agent:${botIdentity.id}`)).toBe(true);
        const byEditor=await listEvents(reader,{boardId:board.id,after,people:[editor.userId!]});
        expect(byEditor.data.length).toBeGreaterThan(0);expect(byEditor.data.every(e=>e.actor.endsWith(editor.userId!))).toBe(true);
    });
    it("AT-29 agent webhooks are signed, gated by external effects and retried with backoff",async()=>{
        const withHook=await saveAgent(admin,{agentId:botIdentity.id,expectedVersion:botIdentity.version,handle:botIdentity.handle,name:"Synthetic reviewer bot",sponsorUserId:editor.userId!,webhookUrl:"https://agent.invalid/pact-hook",idempotencyKey:id()});
        expect(withHook.webhookSecret).toBeTruthy();expect(withHook.webhook_configured).toBe(true);
        expect(JSON.stringify(await listAgents(reader,{}))).not.toContain(withHook.webhookSecret);
        // The address can carry a secret of its own: its sponsor and administrators see it, others only that there is one.
        const hookFor=async(actor:Actor)=>{const row=(await listAgents(actor,{})).find(a=>a.id===withHook.id)!;return [row.webhook_url,row.webhook_configured];};
        expect(await hookFor(admin)).toEqual([withHook.webhook_url,true]);expect(await hookFor(reader)).toEqual([null,true]);
        expect(await hookFor(editor)).toEqual([withHook.webhook_url,true]);
        // The pages' shared read follows the same rule.
        const seeded=async(actor:Actor)=>(await workspace(actor)).agents?.find(a=>a.id===withHook.id)?.webhook_url;
        expect([await seeded(reader),await seeded(editor),await seeded(admin)]).toEqual([null,withHook.webhook_url,withHook.webhook_url]);
        // Start from no deliveries so this measures only the webhook this test creates.
        await database().query("DELETE FROM pact.webhook_deliveries");await database().query("UPDATE pact.outbox SET state='done' WHERE state='pending'");
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Webhook fixture",assigneeId:botIdentity.id}});
        await processOutbox(1000);
        const pending=(await database().query("SELECT d.* FROM pact.webhook_deliveries d JOIN pact.events e ON e.id=d.event_id WHERE d.agent_id=$1 AND d.state='pending' AND e.task_id IS NOT NULL",[botIdentity.id])).rows;expect(pending).toHaveLength(1);
        process.env.PACT_EXTERNAL_EFFECTS_ENABLED="false";expect(await deliverWebhooks(10)).toMatchObject({disabled:true});
        process.env.PACT_EXTERNAL_EFFECTS_ENABLED="true";
        const calls:{url:string;headers:Record<string,string>;body:string}[]=[];
        const failing=(async(url:string|URL|Request,init?:RequestInit)=>{calls.push({url:String(url),headers:init?.headers as Record<string,string>,body:String(init?.body)});return new Response("busy",{status:503});}) as typeof fetch;
        expect(await deliverWebhooks(10,failing)).toMatchObject({claimed:1,failed:1});
        const retry=(await database().query("SELECT * FROM pact.webhook_deliveries WHERE id=$1",[pending[0].id])).rows[0];
        expect(retry.state).toBe("pending");expect(retry.attempts).toBe(1);expect(new Date(retry.available_at).getTime()).toBeGreaterThan(Date.now()+60000);
        await database().query("UPDATE pact.webhook_deliveries SET available_at=now() WHERE id=$1",[pending[0].id]);
        const succeeding=(async(url:string|URL|Request,init?:RequestInit)=>{calls.push({url:String(url),headers:init?.headers as Record<string,string>,body:String(init?.body)});return new Response("ok",{status:200});}) as typeof fetch;
        expect(await deliverWebhooks(10,succeeding)).toMatchObject({claimed:1,delivered:1});
        const call=calls[1];expect(call.url).toBe("https://agent.invalid/pact-hook");
        expect(verifyWebhookSignature(withHook.webhookSecret!,call.headers["X-PACT-Signature"],call.body)).toBe(true);
        const payload=JSON.parse(call.body);expect(payload).toMatchObject({taskId:task.id,reason:"assigned",agent:{handle:botIdentity.handle},attempt:2});
        expect(call.body).not.toContain("contextLinks");
        expect((await database().query("SELECT state FROM pact.webhook_deliveries WHERE id=$1",[pending[0].id])).rows[0].state).toBe("delivered");
        // A terminated worker leaves a leased send behind; another worker must wait, then recover it.
        await database().query("UPDATE pact.webhook_deliveries SET state='sending',available_at=now()+interval '10 minutes' WHERE id=$1",[pending[0].id]);
        expect(await deliverWebhooks(10,succeeding)).toMatchObject({claimed:0});
        await database().query("UPDATE pact.webhook_deliveries SET available_at=now()-interval '1 second' WHERE id=$1",[pending[0].id]);
        const late=(async()=>{
            // Expire this worker's claim while its HTTP call is outstanding, and let a replacement fail.
            await database().query("UPDATE pact.webhook_deliveries SET available_at=now()-interval '1 second' WHERE id=$1",[pending[0].id]);
            expect(await deliverWebhooks(10,failing)).toMatchObject({claimed:1,failed:1});
            return new Response("late success",{status:200});
        }) as typeof fetch;
        expect(await deliverWebhooks(10,late)).toMatchObject({claimed:1,delivered:0});
        expect((await database().query("SELECT state,attempts FROM pact.webhook_deliveries WHERE id=$1",[pending[0].id])).rows[0]).toEqual({state:"pending",attempts:4});
        await database().query("UPDATE pact.webhook_deliveries SET state='sending',attempts=6,available_at=now()-interval '1 second' WHERE id=$1",[pending[0].id]);
        expect(await deliverWebhooks(10,succeeding)).toMatchObject({claimed:0});
        expect((await database().query("SELECT state FROM pact.webhook_deliveries WHERE id=$1",[pending[0].id])).rows[0].state).toBe("failed");
        process.env.PACT_EXTERNAL_EFFECTS_ENABLED="false";
        botIdentity=await saveAgent(admin,{agentId:botIdentity.id,expectedVersion:withHook.version,handle:botIdentity.handle,name:"Synthetic reviewer bot",sponsorUserId:editor.userId!,webhookUrl:null,idempotencyKey:id()});
    });
    it("returns the newest board events first for dashboards without changing cursor catch-up",async()=>{
        const a=await create(`Feed order A ${id()}`),b=await create(`Feed order B ${id()}`);
        const latest=await listEvents(editor,{boardId:board.id,latest:true,limit:2});
        expect(latest.data.map(e=>e.task_id)).toEqual([b.id,a.id]);
        expect(latest.cursor).toBe(latest.data[0].seq);
        const forward=await listEvents(editor,{boardId:board.id,after:latest.data[1].seq-1,limit:2});
        expect(forward.data.map(e=>e.seq)).toEqual([latest.data[1].seq,latest.data[0].seq]);
    });
    it("subtasks link to one parent on the same board, one level deep, and the parent counts them",async()=>{
        const parent=await create("Parent "+id()),other=await create("Other parent "+id());
        const sub=(title:string,extra:Record<string,unknown>={})=>createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title,parentId:parent.id,...extra}});
        const first=await sub("First subtask"),second=await sub("Second subtask",{statusId:"done"});await sub("Third subtask",{statusId:"canceled"});
        expect(first.data.parentId).toBe(parent.id);
        // One level: a subtask cannot take subtasks, a parent cannot become one, and a task is never its own parent.
        await expect(createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Too deep",parentId:first.id}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        await expect(updateTask(editor,{boardId:board.id,taskId:parent.id,schemaVersion:board.schema_version,expectedVersion:parent.version,idempotencyKey:id(),patch:{parentId:other.id}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        await expect(updateTask(editor,{boardId:board.id,taskId:other.id,schemaVersion:board.schema_version,expectedVersion:other.version,idempotencyKey:id(),patch:{parentId:other.id}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        await expect(createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Orphan",parentId:id()}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        const listed=await listTasks(editor,{boardId:board.id,query:{filters:[{field:"id",op:"in",value:[parent.id,other.id]}]}});
        expect(listed.data.find(t=>t.id===parent.id)?.subtasks).toEqual({total:3,done:2});
        expect(listed.data.find(t=>t.id===other.id)?.subtasks).toBeUndefined();
        const children=await listTasks(editor,{boardId:board.id,query:{filters:[{field:"parentId",op:"in",value:[parent.id]}]}});
        expect(children.total).toBe(3);
        const read=await getTask(editor,{boardId:board.id,taskId:parent.id}) as {subtasks:{id:string;statusId:string}[];parent:unknown};
        expect(read.subtasks.map(t=>t.id)).toContain(second.id);expect(read.parent).toBeNull();
        const child=await getTask(editor,{boardId:board.id,taskId:first.id}) as {parent:{id:string;task_key:string}};
        expect(child.parent.id).toBe(parent.id);
        // Nested, a page holds top-level rows and each matching subtask comes once, under a parent that matches too.
        const family=await listTasks(editor,{boardId:board.id,nested:true,query:{filters:[{field:"id",op:"in",value:[parent.id,first.id,second.id]}]}}) as Awaited<ReturnType<typeof listTasks>>&{nestedSubtasks:{id:string}[];matchTotal:number};
        expect(family.data.map(t=>t.id)).toEqual([parent.id]);expect(family.total).toBe(1);
        expect(family.nestedSubtasks.map(t=>t.id).sort()).toEqual([first.id,second.id].sort());
        // A parent the view leaves out still heads its matching subtasks, marked as context and counted apart.
        const alone=await listTasks(editor,{boardId:board.id,nested:true,query:{filters:[{field:"id",op:"in",value:[first.id]}]}}) as Awaited<ReturnType<typeof listTasks>>&{nestedSubtasks:{id:string}[];matchTotal:number};
        expect(alone.data.map(t=>[t.id,t.context])).toEqual([[parent.id,true]]);expect(alone.nestedSubtasks.map(t=>t.id)).toEqual([first.id]);
        expect(alone.total).toBe(1);expect(alone.matchTotal).toBe(1);expect(family.matchTotal).toBe(3);expect(family.data[0].context).toBeUndefined();
        // Every column sorts, the key by its number and people by name.
        for(const field of ["key","title","type","statusId","priorityId","assigneeId","createdBy","createdAt","updatedAt","startDate","dueDate","reviewOn"])for(const direction of ["asc","desc"] as const)
            await expect(listTasks(editor,{boardId:board.id,nested:true,query:{sorts:[{field,direction}]}})).resolves.toBeDefined();
        const byKey=await listTasks(editor,{boardId:board.id,query:{filters:[{field:"id",op:"in",value:[parent.id,other.id,first.id]}],sorts:[{field:"key",direction:"desc"}]}});
        expect(byKey.data.map(t=>t.id)).toEqual([first.id,other.id,parent.id]);
        expect((await listTasks(editor,{boardId:board.id,query:{filters:[{field:"key",op:"eq",value:parent.task_key}]}})).data.map(t=>t.id)).toEqual([parent.id]);
        // An archived task takes no new subtasks.
        const shelved=await updateTask(editor,{boardId:board.id,taskId:other.id,schemaVersion:board.schema_version,expectedVersion:other.version,idempotencyKey:id(),patch:{},archived:true});
        await expect(createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Under an archived task",parentId:other.id}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        await updateTask(editor,{boardId:board.id,taskId:other.id,schemaVersion:board.schema_version,expectedVersion:shelved.version,idempotencyKey:id(),patch:{},archived:false});
        // Moving and detaching are ordinary version-checked updates.
        const moved=await updateTask(editor,{boardId:board.id,taskId:first.id,schemaVersion:board.schema_version,expectedVersion:first.version,idempotencyKey:id(),patch:{parentId:other.id}});
        expect(moved.data.parentId).toBe(other.id);
        const detached=await updateTask(editor,{boardId:board.id,taskId:first.id,schemaVersion:board.schema_version,expectedVersion:moved.version,idempotencyKey:id(),patch:{parentId:null}});
        expect(detached.data.parentId).toBeNull();
    });
    it("advises on a broad task without refusing it, and stays quiet on a status change",async()=>{
        const description=Array.from({length:6},(_,i)=>`${i+1}. Deliverable ${i+1}`).join("\n");
        const broad=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Six things at once "+id(),description}}) as Awaited<ReturnType<typeof createTask>>&{hints?:string[]};
        expect(broad.id).toBeTruthy();expect(broad.hints?.[0]).toMatch(/lists 6 items/);
        const moved=await updateTask(editor,{boardId:board.id,taskId:broad.id,schemaVersion:board.schema_version,expectedVersion:broad.version,idempotencyKey:id(),patch:{statusId:"in-progress"}}) as {hints?:string[];version:number};
        expect(moved.hints).toBeUndefined();
        await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"First of six",parentId:broad.id}});
        const reworded=await updateTask(editor,{boardId:board.id,taskId:broad.id,schemaVersion:board.schema_version,expectedVersion:moved.version,idempotencyKey:id(),patch:{description:description+"\n7. One more"}}) as {hints?:string[]};
        expect(reworded.hints).toBeUndefined();
    });
    it("lets a granted key name the deciders, and keeps that to administrators",async()=>{
        const source=await capture(editor,{title:`Decide fixture ${id()}`,body:"Synthetic",provenance:{originPath:`decide/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const draft=()=>propose(editor,{title:`Decide change ${id()}`,slug:`decide-${id()}`,baseRevision:0,kind:"ordinary",body:`Proposed ${id()}`,sources:[{sourceId:source.id,revision:1}],owner:editor.userId,rationale:"Synthetic reason: the fixture says so",nextAction:"Decide",reviewOn:null,suggestedApprovers:[admin.userId],idempotencyKey:id()});
        const decision=(proposalId:string,revision:number)=>({proposalId,expectedRevision:revision,kind:"ordinary" as const,approvers:[admin.userId!],owner:editor.userId!,nextAction:"Collect agreement on current revision",reviewOn:null,reason:"Synthetic authority",idempotencyKey:id()});
        const keyId=id().slice(0,12);
        const key=(await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic administrator key',$1,'not-a-live-key',$2,$3) RETURNING id",[keyId,Number(admin.userId),JSON.stringify([board.id])])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'wiki:read'),(2,$1,'wiki:write')",[key.id]);
        // Naming deciders returns the decision, so the key reads documents too.
        await database().query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'documentation')",[key.id]);
        const sponsored={...admin,keyId} as Actor;
        // Without the grant the key is refused, exactly as every key was before the grant existed.
        const ungranted=await draft();
        await expect(triage(sponsored,decision(ungranted.id,ungranted.revision))).rejects.toMatchObject({code:"FORBIDDEN"});
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(3,$1,'wiki:decide')",[key.id]);
        const opened=await triage(sponsored,decision(ungranted.id,ungranted.revision));
        expect(opened.state).toBe("open");expect(opened.approvers).toEqual([admin.userId]);
        expect(opened.policy_revision).toBe(ungranted.policy_revision+1);
        // The grant never substitutes for the administrator role: the same value on an editor's key changes nothing.
        const editorKey=(await database().query("SELECT id FROM api_keys WHERE key_id=$1",[agent.keyId])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(9,$1,'wiki:decide')",[editorKey.id]);
        const guarded=await draft();
        await expect(triage(agent,decision(guarded.id,guarded.revision))).rejects.toMatchObject({code:"FORBIDDEN"});
    });
    it("lets a key reach every board, including later ones, and manage boards only under an administrator",async()=>{
        const boardKey=()=>`K${id().replaceAll("-","").slice(0,10).toUpperCase()}`;
        const keyId=id().slice(0,12);
        const key=(await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic board manager',$1,'not-a-live-key',$2,$3) RETURNING id",[keyId,Number(admin.userId),JSON.stringify([board.id])])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read'),(2,$1,'tasks:write')",[key.id]);
        const manager={...admin,keyId} as Actor;
        // Without the grant a key is refused board administration, as every key was before the grant existed.
        await expect(createBoard(manager,{key:boardKey(),name:"Refused board",timezone:"UTC",idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(3,$1,'boards:manage')",[key.id]);
        // A board the key made is one it can use, even though its list was fixed.
        const made=await createBoard(manager,{key:boardKey(),name:"Key-made board",timezone:"UTC",idempotencyKey:id()});
        expect((await boards(manager)).map(b=>b.id)).toEqual(expect.arrayContaining([board.id,made.id]));
        const configured=await configureBoard(manager,{boardId:made.id,expectedSchemaVersion:made.schema_version,timezone:"America/Chicago",idempotencyKey:id()});
        expect(configured.timezone).toBe("America/Chicago");
        expect(configured.schema_version).toBe(made.schema_version+1);
        // A board made in a browser session is out of reach of a key with a fixed list.
        const later=await createBoard(admin,{key:boardKey(),name:"Browser-made board",timezone:"UTC",idempotencyKey:id()});
        expect((await boards(manager)).map(b=>b.id)).not.toContain(later.id);
        await expect(listTasks(manager,{boardId:later.id})).rejects.toMatchObject({code:"NOT_FOUND"});
        await expect(configureBoard(manager,{boardId:later.id,expectedSchemaVersion:later.schema_version,archived:false,idempotencyKey:id()})).rejects.toMatchObject({code:"NOT_FOUND"});
        // Granted every board, the same key reaches it and any board created after it, without a new secret.
        await database().query("UPDATE api_keys SET all_boards=true,board_ids='[]' WHERE id=$1",[key.id]);
        const newest=await createBoard(admin,{key:boardKey(),name:"Newest board",timezone:"UTC",idempotencyKey:id()});
        expect((await boards(manager)).map(b=>b.id)).toEqual(expect.arrayContaining([board.id,made.id,later.id,newest.id]));
        await expect(listTasks(manager,{boardId:newest.id})).resolves.toMatchObject({data:[]});
        // The grant never substitutes for the administrator role: an editor's key with it is still refused.
        const editorKey=(await database().query("SELECT id FROM api_keys WHERE key_id=$1",[agent.keyId])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(10,$1,'boards:manage')",[editorKey.id]);
        await expect(configureBoard(agent,{boardId:board.id,expectedSchemaVersion:board.schema_version,archived:false,idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
        await database().query("DELETE FROM api_keys_scopes WHERE parent_id=$1 AND value='boards:manage'",[editorKey.id]);
        await database().query("UPDATE pact.boards SET archived=true WHERE id=ANY($1::uuid[])",[[made.id,later.id,newest.id]]);
    });
    it("changes board timezone with authorization, concurrency, replay and date preservation",async()=>{
        const fresh=await createBoard(admin,{key:"Z"+id().replaceAll("-","").slice(0,10).toUpperCase(),name:"Timezone fixture",timezone:"America/New_York",idempotencyKey:id()});
        const task=await createTask(editor,{boardId:fresh.id,schemaVersion:fresh.schema_version,idempotencyKey:id(),patch:{title:"Calendar date fixture",startDate:"2026-09-20",dueDate:"2026-09-23"}});
        const args={boardId:fresh.id,expectedSchemaVersion:fresh.schema_version,timezone:"America/Chicago",idempotencyKey:id()};
        await expect(configureBoard(editor,args)).rejects.toMatchObject({code:"FORBIDDEN"});
        await expect(configureBoard(agent,args)).rejects.toMatchObject({code:"FORBIDDEN"});
        for(const timezone of ["Invalid/Zone","+02:00"])await expect(configureBoard(admin,{...args,timezone})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        await expect(configureBoard(admin,{...args,timezone:""})).rejects.toThrow();
        const changed=await configureBoard(admin,args);
        expect(changed).toMatchObject({timezone:"America/Chicago",schema_version:fresh.schema_version+1});
        expect(await configureBoard(admin,args)).toEqual(changed);
        await expect(configureBoard(admin,{...args,timezone:"UTC",idempotencyKey:id()})).rejects.toMatchObject({code:"SCHEMA_CONFLICT"});
        expect((await boards(admin)).find(b=>b.id===fresh.id)?.timezone).toBe("America/Chicago");
        const reread=await getTask(editor,{boardId:fresh.id,taskId:task.id});
        expect(reread.version).toBe(task.version);
        expect(reread.data).toEqual(task.data);
        const events=(await database().query("SELECT data FROM pact.events WHERE board_id=$1 AND operation='boards.configure'",[fresh.id])).rows;
        expect(events).toHaveLength(1);
        expect(events[0].data).toMatchObject({before:{timezone:"America/New_York"},after:{timezone:"America/Chicago"}});
        const omitted=await configureBoard(admin,{boardId:fresh.id,expectedSchemaVersion:changed.schema_version,archived:false,idempotencyKey:id()});
        expect(omitted.timezone).toBe("America/Chicago");
    });
    it("renames a board and retires, never removes, its statuses, types and priorities",async()=>{
        let fresh:Board=await createBoard(admin,{key:"R"+id().replaceAll("-","").slice(0,10).toUpperCase(),name:"Rename fixture",timezone:"UTC",idempotencyKey:id()});
        const task=await createTask(editor,{boardId:fresh.id,schemaVersion:fresh.schema_version,idempotencyKey:id(),patch:{title:"Keeps its key"}});
        await expect(configureBoard(editor,{boardId:fresh.id,expectedSchemaVersion:fresh.schema_version,name:"Refused",idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
        await expect(configureBoard(admin,{boardId:fresh.id,expectedSchemaVersion:fresh.schema_version,name:"  ",idempotencyKey:id()})).rejects.toThrow();
        fresh=await configureBoard(admin,{boardId:fresh.id,expectedSchemaVersion:fresh.schema_version,name:"  Renamed fixture ",idempotencyKey:id()});
        expect(fresh).toMatchObject({name:"Renamed fixture",schema_version:2});
        expect((await getTask(editor,{boardId:fresh.id,taskId:task.id})).task_key).toBe(task.task_key);
        const configure=(definition:typeof fresh.definition)=>configureBoard(admin,{boardId:fresh.id,expectedSchemaVersion:fresh.schema_version,definition,idempotencyKey:id()});
        const d=fresh.definition;
        await expect(configure({...d,types:d.types.filter(t=>t.id!=="bug")})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        await expect(configure({...d,priorities:d.priorities.map(p=>({...p,retired:true}))})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        // Rename, retire, add and reorder: all one definition change.
        const next={...d,statuses:[{id:"triage",label:"Triage",category:"backlog" as const},...d.statuses.map(s=>s.id==="todo"?{...s,label:"Ready"}:s.id==="blocked"?{...s,retired:true}:s)]};
        fresh=await configure(next);
        expect(fresh.definition.statuses.map(s=>s.id).slice(0,3)).toEqual(["triage","backlog","todo"]);
        expect(fresh.definition.statuses.find(s=>s.id==="todo")?.label).toBe("Ready");
        await expect(createTask(editor,{boardId:fresh.id,schemaVersion:fresh.schema_version,idempotencyKey:id(),patch:{title:"Retired",statusId:"blocked"}})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        await expect(createTask(editor,{boardId:fresh.id,schemaVersion:fresh.schema_version,idempotencyKey:id(),patch:{title:"Default"}})).resolves.toMatchObject({data:{statusId:"todo",type:"to-do",priorityId:"normal"}});
        // With the usual defaults retired, a task that names none starts with the first active ones.
        fresh=await configure({...fresh.definition,statuses:fresh.definition.statuses.map(s=>s.id==="todo"?{...s,retired:true}:s),types:fresh.definition.types.map(t=>t.id==="to-do"?{...t,retired:true}:t),priorities:fresh.definition.priorities.map(p=>p.id==="normal"?{...p,retired:true}:p)});
        await expect(createTask(editor,{boardId:fresh.id,schemaVersion:fresh.schema_version,idempotencyKey:id(),patch:{title:"Fallback"}})).resolves.toMatchObject({data:{statusId:"in-progress",type:"bug",priorityId:"low"}});
        await database().query("UPDATE pact.boards SET archived=true WHERE id=$1",[fresh.id]);
    });
    it("shows who raised a change, who is suggested to decide it, and the tasks that track it",async()=>{
        const source=await capture(editor,{title:`People fixture ${id()}`,body:"Synthetic",provenance:{originPath:`people/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const proposal=await propose(editor,{title:`People change ${id()}`,slug:`people-${id()}`,baseRevision:0,kind:"ordinary",body:"Proposed",sources:[{sourceId:source.id,revision:1}],owner:editor.userId,rationale:"Synthetic reason: the fixture says so",nextAction:"Decide",reviewOn:null,suggestedApprovers:[admin.userId,admin.userId],idempotencyKey:id()});
        expect(proposal.state).toBe("draft");expect(proposal.approvers).toEqual([]);expect(proposal.suggested_approvers).toEqual([admin.userId]);
        await expect(propose(editor,{title:"x",slug:`people-${id()}`,baseRevision:0,kind:"ordinary",body:"x",sources:[{sourceId:source.id,revision:1}],owner:editor.userId,rationale:"Synthetic reason: the fixture says so",nextAction:"x",reviewOn:null,suggestedApprovers:["999999999"],idempotencyKey:id()})).rejects.toBeTruthy();
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Decide: people change",assigneeId:admin.userId,externalLinks:[{provider:"other",url:`https://pact.example/decisions?id=${proposal.id}`,externalId:`change:${proposal.id}`}]}});
        const [read]=await readContext(editor,{area:"review",id:proposal.id}) as {proposer:string;suggested_approvers:string[];tasks:{id:string;assigneeId:string}[]}[];
        expect(read.proposer).toBe(`user:${editor.userId}`);expect(read.suggested_approvers).toEqual([admin.userId]);
        expect(read.tasks.map(t=>t.id)).toEqual([task.id]);expect(read.tasks[0].assigneeId).toBe(admin.userId);
        const hidden=await readContext({...editor,keyId:agent.keyId,scopes:["wiki:read"],sectionScopes:["documentation"]} as Actor,{area:"review",id:proposal.id}).catch(()=>null) as {tasks:unknown[]}[]|null;
        if(hidden)expect(hidden[0].tasks).toEqual([]);
        // A key that may read the board sees the same tracking tasks a person does. The board filter reads the
        // key's own allowlist; it used to read a field nothing ever set, so every agent read came back empty.
        const readerKeyId=id().slice(0,12);
        const readerKey=(await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic wiki reader key',$1,'not-a-live-key',$2,$3) RETURNING id",[readerKeyId,Number(editor.userId),JSON.stringify([board.id])])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read'),(2,$1,'wiki:read')",[readerKey.id]);
        await database().query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'documentation')",[readerKey.id]);
        const viaKey=await readContext({...editor,keyId:readerKeyId,scopes:["wiki:read","tasks:read"],sectionScopes:["documentation"]} as Actor,{area:"review",id:proposal.id}) as {tasks:{id:string}[]}[];
        expect(viaKey[0].tasks.map(t=>t.id)).toEqual([task.id]);
        // The same key with the board left off its allowlist sees none of them.
        await database().query("UPDATE api_keys SET board_ids=$2 WHERE id=$1",[readerKey.id,JSON.stringify([])]);
        const noBoard=await readContext({...editor,keyId:readerKeyId,scopes:["wiki:read","tasks:read"],sectionScopes:["documentation"]} as Actor,{area:"review",id:proposal.id}) as {tasks:unknown[]}[];
        expect(noBoard[0].tasks).toEqual([]);
    });
    it("gives every decision a key, and joins tasks to the decisions they wait on",async()=>{
        const source=await capture(editor,{title:`Link fixture ${id()}`,body:"Synthetic",provenance:{originPath:`links/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const say=(extra:Record<string,unknown>)=>({slug:`link-${id()}`,baseRevision:0,kind:"ordinary" as const,body:"Proposed",sources:[{sourceId:source.id,revision:1}],owner:editor.userId,rationale:"Synthetic reason: the fixture says so",nextAction:"Decide",reviewOn:null,idempotencyKey:id(),...extra});
        const first=await propose(admin,say({title:`Keyed change ${id()}`,approvers:[admin.userId]}));
        const second=await propose(admin,say({title:`Second keyed change ${id()}`,approvers:[admin.userId]}));
        // Keys are issued in order and never repeat, so DECI-n is stable to quote to a person.
        expect(first.decision_key).toMatch(/^DECI-\d+$/);
        expect(Number(second.decision_key.slice(5))).toBe(Number(first.decision_key.slice(5))+1);
        // A task names what it waits on by key, and the decision lists it back.
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),decisions:[{decision:first.decision_key}],patch:{title:"Blocked on a keyed decision",assigneeId:admin.userId}});
        expect(task.decisions!.map(d=>d.decisionKey)).toEqual([first.decision_key]);
        // The stored change: entry is kept in step, so anything still reading externalLinks finds the link.
        expect(task.data.externalLinks!.map(l=>l.externalId)).toEqual([`change:${first.id}`]);
        const [readFirst]=await readContext(editor,{area:"review",key:first.decision_key.toLowerCase()}) as {id:string;tasks:{id:string;blocking:boolean}[]}[];
        expect(readFirst.id).toBe(first.id);
        expect(readFirst.tasks.map(t=>t.id)).toEqual([task.id]);
        expect(readFirst.tasks[0].blocking).toBe(true);
        // A board can ask what is blocked, and by which decision.
        const listed=async(filters:unknown[])=>((await listTasks(editor,{boardId:board.id,query:{filters,limit:200}})) as {data:{id:string}[]}).data.map(t=>t.id);
        expect(await listed([{field:"decisions",op:"in",value:[first.decision_key]}])).toContain(task.id);
        expect(await listed([{field:"decisions",op:"in",value:[second.decision_key]}])).not.toContain(task.id);
        expect(await listed([{field:"decisions",op:"empty"}])).not.toContain(task.id);
        // Sending the set again replaces it: the second decision blocks, and the first is kept for reading only.
        const moved=await updateTask(editor,{boardId:board.id,taskId:task.id,schemaVersion:board.schema_version,expectedVersion:task.version,idempotencyKey:id(),patch:{},decisions:[{decision:first.id,blocking:false},{decision:second.decision_key,blocking:true}]});
        expect(moved.version).toBe(task.version+1);
        expect(await listed([{field:"decisions",op:"in",value:[second.decision_key]}])).toContain(task.id);
        // A link kept only for reading does not make the task blocked by it.
        expect(await listed([{field:"decisions",op:"in",value:[first.decision_key]}])).not.toContain(task.id);
        const fetched=await getTask(editor,{boardId:board.id,taskId:task.id}) as {decisions:{decisionKey:string;blocking:boolean;open:boolean}[]};
        expect(fetched.decisions.filter(d=>d.blocking).map(d=>d.decisionKey)).toEqual([second.decision_key]);
        expect(fetched.decisions.every(d=>d.open)).toBe(true);
        // The older way of writing the link still works and is read as the same thing, and the address the
        // caller wrote is left alone: this instance's own origin addresses new links only.
        const legacy=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Linked the old way",externalLinks:[{provider:"other",url:`https://pact.example/decisions?id=${second.id}`,externalId:`change:${second.id}`}]}});
        expect(legacy.decisions!.map(d=>d.proposalId)).toEqual([second.id]);
        expect(legacy.data.externalLinks!.map(l=>l.url)).toEqual([`https://pact.example/decisions?id=${second.id}`]);
        // Naming a decision that does not exist is refused rather than stored as a dangling pointer.
        await expect(updateTask(editor,{boardId:board.id,taskId:task.id,schemaVersion:board.schema_version,expectedVersion:moved.version,idempotencyKey:id(),patch:{},decisions:[{decision:"DECI-999999"}]})).rejects.toThrow(/No decision matches/);
        // Decisions join a task, so they cannot order or group one.
        await expect(listTasks(editor,{boardId:board.id,query:{sorts:[{field:"decisions",direction:"asc"}]}})).rejects.toBeTruthy();
    });
    it("takes one decision at a time on a document, and says when a case has gone stale",async()=>{
        const source=await capture(editor,{title:`Queue fixture ${id()}`,body:"Synthetic",provenance:{originPath:`queue/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const say=(extra:Record<string,unknown>)=>({slug:`queue-${id()}`,baseRevision:0,kind:"ordinary" as const,body:"First wording",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,rationale:"Synthetic reason: the fixture says so",nextAction:"Decide",reviewOn:null,idempotencyKey:id(),...extra});
        const initial=await propose(admin,say({title:`Queued document ${id()}`,body:"# Queue\nFirst wording\nPreserved section",approvers:[admin.userId]}));
        await vote(admin,{proposalId:initial.id,revision:initial.revision,policyRevision:initial.policy_revision,baseRevision:0,decision:"approve",reason:"Synthetic",idempotencyKey:id()});
        const recordId=initial.record_id;
        const onRecord=(extra:Record<string,unknown>)=>say({title:initial.title??"Queue",recordId,baseRevision:1,approvers:[admin.userId],...extra});
        const opened=await propose(admin,onRecord({body:"# Queue\nSecond wording\nPreserved section"}));
        // A second ordinary case on the same document is refused, and names the one already waiting.
        await expect(propose(admin,onRecord({body:"# Queue\nRival wording\nPreserved section"}))).rejects.toThrow(new RegExp(opened.decision_key));
        // A contradiction may always be recorded, and says what else is in flight.
        const conflict=await propose(admin,onRecord({body:"# Queue\nContested wording\nPreserved section",kind:"conflict",approvers:[admin.userId,editor.userId]}));
        expect(conflict.alsoWaiting).toEqual([opened.decision_key]);
        // Two conflicts, though, are the same collision again.
        await expect(propose(admin,onRecord({body:"# Queue\nAnother contest\nPreserved section",kind:"conflict",approvers:[admin.userId,editor.userId]}))).rejects.toThrow(new RegExp(conflict.decision_key));
        // Applying one moves the document, which leaves the other unapprovable until it is rebased.
        await vote(admin,{proposalId:opened.id,revision:opened.revision,policyRevision:opened.policy_revision,baseRevision:opened.base_revision,decision:"approve",reason:"Synthetic",idempotencyKey:id()});
        await apply(admin,{proposalId:opened.id,expectedRevision:opened.revision,idempotencyKey:id()});
        const [staleCase]=await readContext(editor,{area:"review",id:conflict.id}) as {stale:boolean;record_revision:number}[];
        expect(staleCase.stale).toBe(true);
        expect(staleCase.record_revision).toBe(2);
        const [appliedCase]=await readContext(editor,{area:"review",id:opened.id,states:["applied"]}) as {stale:boolean}[];
        expect(appliedCase.stale).toBe(false);
    });
    it("migration 0015 turns the change: pointers written before the link table into rows",async()=>{
        const sql=(await readFile(new URL("./migrations/0015-decision-keys-and-task-links.sql",import.meta.url),"utf8")).replace(/\r\n/g,"\n");
        const db=database();
        const source=await capture(editor,{title:`Backfill links ${id()}`,body:"Synthetic",provenance:{originPath:`backfill/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const proposal=await propose(admin,{title:`Backfilled decision ${id()}`,slug:`backfill-${id()}`,baseRevision:0,kind:"ordinary",body:"Proposed",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,rationale:"Synthetic reason: the fixture says so",nextAction:"Decide",reviewOn:null,approvers:[admin.userId],idempotencyKey:id()});
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Linked before the table existed",externalLinks:[{provider:"other",url:`https://pact.example/decisions?id=${proposal.id}`,externalId:`change:${proposal.id}`}]}});
        // Put the task back as an older instance holds it: the pointer in the JSON, and no row.
        await db.query("DELETE FROM pact.task_decisions WHERE task_id=$1",[task.id]);
        const links=async()=>(await db.query("SELECT blocking,created_by FROM pact.task_decisions WHERE task_id=$1 AND proposal_id=$2",[task.id,proposal.id])).rows;
        expect(await links()).toEqual([]);
        await db.query(sql);
        expect(await links()).toEqual([{blocking:true,created_by:"migration:0015"}]);
        // Re-running changes nothing, and neither the keys already issued nor the links move.
        const before=(await db.query("SELECT decision_key FROM pact.proposals WHERE id=$1",[proposal.id])).rows[0].decision_key;
        await db.query(sql);
        expect(await links()).toHaveLength(1);
        expect((await db.query("SELECT decision_key FROM pact.proposals WHERE id=$1",[proposal.id])).rows[0].decision_key).toBe(before);
    });
    it("lists changes by state, by decider, and by whose approval is still missing",async()=>{
        const source=await capture(editor,{title:`Filter fixture ${id()}`,body:"Synthetic",provenance:{originPath:`filters/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const proposal=await propose(admin,{title:`Filter change ${id()}`,slug:`filter-${id()}`,baseRevision:0,kind:"ordinary",body:"Proposed",sources:[{sourceId:source.id,revision:1}],owner:editor.userId,rationale:"Synthetic reason: the fixture says so",nextAction:"Decide",reviewOn:null,approvers:[admin.userId,editor.userId],idempotencyKey:id()});
        const ids=async(input:Record<string,unknown>)=>((await readContext(editor,{area:"review",...input})) as {id:string}[]).map(p=>p.id);
        expect(await ids({states:["open"]})).toContain(proposal.id);
        expect(await ids({states:["applied","rejected"]})).not.toContain(proposal.id);
        expect(await ids({approvers:[admin.userId]})).toContain(proposal.id);
        expect(await ids({approvers:["no-such-person"]})).not.toContain(proposal.id);
        expect(await ids({awaiting:admin.userId})).toContain(proposal.id);
        await vote(admin,{proposalId:proposal.id,revision:proposal.revision,policyRevision:proposal.policy_revision,baseRevision:0,decision:"approve",reason:"",idempotencyKey:id()});
        expect(await ids({awaiting:admin.userId})).not.toContain(proposal.id);
        expect(await ids({awaiting:editor.userId})).toContain(proposal.id);
        await vote(editor,{proposalId:proposal.id,revision:proposal.revision,policyRevision:proposal.policy_revision,baseRevision:0,decision:"approve",reason:"",idempotencyKey:id()});
        await apply(editor,{proposalId:proposal.id,expectedRevision:proposal.revision,idempotencyKey:id()});
        const [applied]=(await readContext(editor,{area:"review",id:proposal.id})) as {state:string;application_id:string|null;applied_revision:number|null}[];
        expect(applied.state).toBe("applied");expect(applied.application_id).toBeTruthy();expect(applied.applied_revision).toBe(1);
        expect(await ids({states:["applied"]})).toContain(proposal.id);
        expect(await ids({})).not.toContain(proposal.id);
    });
    it("my-open is the caller's work that is not finished",async()=>{
        const task=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Open work",assigneeId:editor.userId}});
        const mine=async(view:"my"|"my-open")=>(await listTasks(editor,{boardId:board.id,query:{view}})).data.map(t=>t.id);
        expect(await mine("my-open")).toContain(task.id);
        await updateTask(editor,{boardId:board.id,taskId:task.id,expectedVersion:task.version,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{statusId:"done"}});
        expect(await mine("my-open")).not.toContain(task.id);expect(await mine("my")).toContain(task.id);
    });
    it("a decision states why it was raised, and a revision may replace the reason",async()=>{
        const source=await capture(editor,{title:`Reason fixture ${id()}`,body:"Synthetic",provenance:{originPath:`reason/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const base={title:`Reason change ${id()}`,slug:`reason-${id()}`,baseRevision:0,kind:"ordinary",body:"Proposed",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,approvers:[admin.userId],nextAction:"Decide",reviewOn:null,idempotencyKey:id()};
        // The service validates with zod; the operations layer turns this into VALIDATION_ERROR naming the field.
        await expect(propose(admin,base)).rejects.toMatchObject({issues:[{path:["rationale"],message:"Say why this change is proposed: rationale"}]});
        await expect(propose(admin,{...base,rationale:"   ",idempotencyKey:id()})).rejects.toMatchObject({issues:[{path:["rationale"]}]});
        const proposal=await propose(admin,{...base,rationale:"The source says two hours; the document says four.",idempotencyKey:id()});
        expect(proposal.rationale).toBe("The source says two hours; the document says four.");
        let [read]=await readContext(editor,{area:"review",id:proposal.id}) as {rationale:string;revision:number;base_revision:number}[];
        expect(read.rationale).toBe("The source says two hours; the document says four.");
        // A revision without a rationale keeps the stated reason; one with it replaces it.
        await revise(admin,{proposalId:proposal.id,expectedRevision:read.revision,baseRevision:read.base_revision,body:"Proposed again",sources:base.sources,owner:admin.userId,nextAction:"Decide",reviewOn:null,reason:"Tighter wording",idempotencyKey:id()});
        [read]=await readContext(editor,{area:"review",id:proposal.id}) as typeof read[];
        expect(read.rationale).toBe("The source says two hours; the document says four.");
        await revise(admin,{proposalId:proposal.id,expectedRevision:read.revision,baseRevision:read.base_revision,body:"Proposed a third time",sources:base.sources,owner:admin.userId,nextAction:"Decide",reviewOn:null,reason:"New evidence",rationale:"A later source settles it at three hours.",idempotencyKey:id()});
        [read]=await readContext(editor,{area:"review",id:proposal.id}) as typeof read[];
        expect(read.rationale).toBe("A later source settles it at three hours.");
    });
    it("migration 0013 reconstructs a reason for decisions raised before the field existed",async()=>{
        const sql=(await readFile(new URL("./migrations/0013-rationale.sql",import.meta.url),"utf8")).replace(/\r\n/g,"\n");
        const db=database();const recordId=id();
        await db.query("INSERT INTO pact.records(id,slug,title,revision) VALUES($1,$2,$3,1)",[recordId,`backfill-${id()}`,"Backfill fixture"]);
        await db.query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) VALUES($1,1,'Current',$2,'legacy')",[recordId,"[]"]);
        const insert=(kind:string,body:string,provenance:unknown,nextAction:string)=>{const pid=id();return db.query("INSERT INTO pact.proposals(id,record_id,base_revision,kind,state,body,sources,approvers,owner,next_action,provenance) VALUES($1,$2,1,$3,'open',$4,'[]','[]',$5,$6,$7)",[pid,recordId,kind,body,admin.userId,nextAction,provenance?JSON.stringify(provenance):null]).then(()=>pid);};
        const uploaded=await insert("ordinary","Newer",{originPath:"drive/terms-v2.pdf",diff:{linesAdded:3,linesRemoved:1}},"Review the uploaded update");
        const conflict=await insert("conflict","Current\n\n## Unresolved decisions\n\n- Source says two hours; document says four.",null,"Collect both votes");
        const plain=await insert("ordinary","Other wording",null,"Agree the new wording");
        await db.query(sql);
        const reason=async(pid:string)=>(await db.query("SELECT rationale FROM pact.proposals WHERE id=$1",[pid])).rows[0].rationale as string;
        expect(await reason(uploaded)).toContain("drive/terms-v2.pdf");expect(await reason(uploaded)).toContain("3 lines added, 1 removed");expect(await reason(uploaded)).toContain("Reconstructed");
        expect(await reason(conflict)).toContain("Source says two hours; document says four.");
        expect(await reason(plain)).toBe("Raised before decisions carried a stated reason. What it asked for: Agree the new wording.");
        // Running it again changes nothing that already has a reason.
        await db.query("UPDATE pact.proposals SET rationale='Written by hand' WHERE id=$1",[plain]);await db.query(sql);
        expect(await reason(plain)).toBe("Written by hand");
    });
    it("every board offers Waiting on decision, and migration 0014 adds it to boards that lacked it",async()=>{
        const fresh=await createBoard(admin,{key:`W${id().slice(0,6).toUpperCase().replace(/[^A-Z0-9]/g,"X")}`,name:"Waiting fixture",timezone:"UTC",idempotencyKey:id()});
        expect(fresh.definition.statuses.find((s:{id:string})=>s.id==="waiting-on-decision")).toMatchObject({label:"Waiting on decision",category:"blocked"});
        const sql=(await readFile(new URL("./migrations/0014-waiting-on-decision.sql",import.meta.url),"utf8")).replace(/\r\n/g,"\n");
        const db=database();const oldId=id();
        const old={...fresh.definition,statuses:fresh.definition.statuses.filter((s:{id:string})=>s.id!=="waiting-on-decision")};
        await db.query("INSERT INTO pact.boards(id,key,name,timezone,definition,schema_version) VALUES($1,$2,$3,'UTC',$4,3)",[oldId,`O${id().slice(0,6).toUpperCase().replace(/[^A-Z0-9]/g,"X")}`,"Old board",JSON.stringify(old)]);
        await db.query(sql);
        const after=(await db.query("SELECT definition,schema_version FROM pact.boards WHERE id=$1",[oldId])).rows[0];
        expect(after.schema_version).toBe(4);expect(after.definition.statuses.at(-1)).toEqual({id:"waiting-on-decision",label:"Waiting on decision",category:"blocked"});
        const untouched=(await db.query("SELECT schema_version FROM pact.boards WHERE id=$1",[fresh.id])).rows[0];
        expect(untouched.schema_version).toBe(fresh.schema_version);
        // The status is usable like any other, and counts as open work.
        const task=await createTask(editor,{boardId:fresh.id,schemaVersion:fresh.schema_version,idempotencyKey:id(),patch:{title:"Blocked on a ruling",statusId:"waiting-on-decision",assigneeId:editor.userId}});
        expect(task.data.statusId).toBe("waiting-on-decision");
        expect((await listTasks(editor,{boardId:fresh.id,query:{view:"my-open"}})).data.map(t=>t.id)).toContain(task.id);
    });
    it("settling a decision moves the work it was holding back to ready, and leaves everything else alone",async()=>{
        const source=await capture(editor,{title:`Release fixture ${id()}`,body:"Synthetic",provenance:{originPath:`release/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const raise=async()=>propose(admin,{title:id(),slug:`release-${id()}`,baseRevision:0,kind:"ordinary",body:"Proposed wording",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,approvers:[admin.userId],rationale:"Synthetic reason: the fixture says so",nextAction:"Agree",reviewOn:null,idempotencyKey:id()});
        const decision=await raise(), second=await raise();
        const parked=async(title:string,decisions:{decision:string;blocking:boolean}[],statusId="waiting-on-decision")=>
            createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title,statusId},decisions});
        const waiting=await parked("Waiting on the ruling",[{decision:decision.id,blocking:true}]);
        const alsoWaiting=await parked("Waiting on two rulings",[{decision:decision.id,blocking:true},{decision:second.id,blocking:true}]);
        const informed=await parked("Reads the ruling but is not stopped",[{decision:decision.id,blocking:false}],"in-progress");
        const alreadyMoved=await parked("Someone picked this up anyway",[{decision:decision.id,blocking:true}],"in-review");
        const statusOf=async(taskId:string)=>(await getTask(editor,{boardId:board.id,taskId})).data.statusId;

        // The only named approval settles it, so the decision applies itself and its receipt comes back on the vote.
        const agreed=await vote(admin,{proposalId:decision.id,revision:decision.revision,policyRevision:decision.policy_revision,baseRevision:decision.base_revision,decision:"approve",reason:"Synthetic",idempotencyKey:id()}) as {applied?:{id:string;released?:{taskId:string;from:string;to:string}[]}};
        const applied=agreed.applied!;
        expect(applied.id).toBeTruthy();
        // Asking afterwards is answered with the receipt already written, not with a second application.
        expect((await apply(admin,{proposalId:decision.id,expectedRevision:decision.revision,idempotencyKey:id()}) as {id:string}).id).toBe(applied.id);

        // The task this decision parked is workable again, and the move is reported and auditable.
        expect(await statusOf(waiting.id)).toBe("todo");
        expect(applied.released?.map(entry=>entry.taskId)).toEqual([waiting.id]);
        expect(applied.released?.[0]).toMatchObject({from:"waiting-on-decision",to:"todo"});
        const events=await taskHistory(editor,{boardId:board.id,taskId:waiting.id,kind:"activity",limit:50}) as {data:{operation:string;data:{releasedBy?:string}}[]};
        expect(events.data.some(entry=>entry.operation==="tasks.update"&&entry.data.releasedBy===decision.id)).toBe(true);

        // A task still held by a second open decision keeps waiting; one nobody parked, and one someone
        // has since moved on, stay exactly where they were put.
        expect(await statusOf(alsoWaiting.id)).toBe("waiting-on-decision");
        expect(await statusOf(informed.id)).toBe("in-progress");
        expect(await statusOf(alreadyMoved.id)).toBe("in-review");

        // Closing the second decision without applying it settles it too, so the last task is freed.
        await setState(admin,{proposalId:second.id,expectedRevision:second.revision,state:"rejected",reason:"Synthetic: answered elsewhere",reviewOn:null,nextAction:"None",idempotencyKey:id()});
        expect(await statusOf(alsoWaiting.id)).toBe("todo");
    });
    it("keys name the project and the board, and renaming a prefix rewrites them without moving the numbers",async()=>{
        const prefix=async(value:string)=>{
            const current=await instanceSettings(admin,{}) as {keyPrefix:string;version:number};
            if(current.keyPrefix===value)return;
            await configureInstance(admin,{keyPrefix:value,expectedVersion:current.version,idempotencyKey:id()});
        };
        await prefix("");
        try {
            const key=`K${id().replaceAll("-","").slice(0,9).toUpperCase()}`;
            const fresh=await createBoard(admin,{key,name:`Prefix board ${id()}`,timezone:"UTC",taskPrefix:"TASK",idempotencyKey:id()});
            expect(fresh.task_prefix).toBe("TASK");
            const task=await createTask(editor,{boardId:fresh.id,schemaVersion:fresh.schema_version,idempotencyKey:id(),patch:{title:"Prefixed work"}});
            expect(task.task_key).toMatch(/^TASK-\d+$/);
            const number=task.task_key.split("-")[1];

            // A project prefix goes in front of every key, and the keys that exist are rewritten to carry it.
            await prefix("ACME");
            expect((await getTask(editor,{boardId:fresh.id,taskId:task.id})).task_key).toBe(`ACMETASK-${number}`);

            // A board's own prefix is the segment after it, and changing it renames that board's keys only.
            const reread=(await boards(admin) as {id:string;schema_version:number}[]).find(b=>b.id===fresh.id)!;
            await configureBoard(admin,{boardId:fresh.id,expectedSchemaVersion:reread.schema_version,taskPrefix:"OPS",idempotencyKey:id()});
            expect((await getTask(editor,{boardId:fresh.id,taskId:task.id})).task_key).toBe(`ACMEOPS-${number}`);
            const elsewhere=await createTask(editor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:"Work on another board"}});
            expect(elsewhere.task_key).toBe(`ACME${board.task_prefix}-${elsewhere.task_key.split("-")[1]}`);

            // A decision carries the project prefix and is still found by the bare tail anyone wrote earlier.
            const source=await capture(editor,{title:`Prefix source ${id()}`,body:"Synthetic",provenance:{originPath:`prefix/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
            const decision=await propose(admin,{title:`Prefix decision ${id()}`,slug:`prefix-${id()}`,baseRevision:0,kind:"ordinary",body:"Proposed",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,approvers:[admin.userId],rationale:"Synthetic reason: the fixture says so",nextAction:"Agree",reviewOn:null,idempotencyKey:id()});
            expect(decision.decision_key).toMatch(/^ACMEDECI-\d+$/);
            const tail=decision.decision_key.replace("ACME","");
            const current=(await boards(admin) as {id:string;schema_version:number}[]).find(b=>b.id===fresh.id)!;
            const linked=await createTask(editor,{boardId:fresh.id,schemaVersion:current.schema_version,idempotencyKey:id(),patch:{title:"Named by the bare tail"},decisions:[{decision:tail,blocking:true}]});
            expect(linked.decisions?.[0].decisionKey).toBe(decision.decision_key);
        } finally {
            // The rest of the fixtures read keys without a project prefix.
            await prefix("");
        }
    });
    it("tells an agent with a webhook that a document published and a decision applied",async()=>{
        const db=database();
        // An agent that can read records and has somewhere to be told.
        await db.query("UPDATE pact.agents SET webhook_url='https://synthetic.invalid/hook' WHERE id=$1",[botIdentity.id]);
        const botKey=(await db.query("SELECT id FROM api_keys WHERE agent_id=$1 LIMIT 1",[botIdentity.id])).rows[0];
        await db.query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(9,$1,'wiki:read') ON CONFLICT DO NOTHING",[botKey.id]);
        // Knowledge-only events go to agents that can read documents.
        await db.query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES(9,$1,'documentation') ON CONFLICT DO NOTHING",[botKey.id]);
        const deliveries=async(operation:string)=>(await db.query(
            `SELECT d.payload FROM pact.webhook_deliveries d JOIN pact.events e ON e.id=d.event_id
             WHERE d.agent_id=$1 AND e.operation=$2 ORDER BY e.created_at DESC`,[botIdentity.id,operation])).rows.map(r=>r.payload);

        const source=await capture(editor,{title:`Event fixture ${id()}`,body:"Synthetic",provenance:{originPath:`events/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const decision=await propose(admin,{title:`Event decision ${id()}`,slug:`event-${id()}`,baseRevision:0,kind:"ordinary",body:"Agreed wording",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,approvers:[admin.userId],rationale:"Synthetic reason: the fixture says so",nextAction:"Agree",reviewOn:null,idempotencyKey:id()});
        await vote(admin,{proposalId:decision.id,revision:decision.revision,policyRevision:decision.policy_revision,baseRevision:decision.base_revision,decision:"approve",reason:"Synthetic",idempotencyKey:id()});
        const applied=await apply(admin,{proposalId:decision.id,expectedRevision:decision.revision,idempotencyKey:id()}) as {id:string;record_id:string;revision:number};
        await processOutbox(1000);

        const published=(await deliveries("record.published"))[0];
        expect(published).toMatchObject({operation:"record.published",recordId:applied.record_id,revision:applied.revision,classification:"approved",receiptId:applied.id});
        expect(published.contentHash).toMatch(/^[0-9a-f]{64}$/);
        expect(published.body).toBeUndefined();
        const settled=(await deliveries("decision.applied"))[0];
        expect(settled).toMatchObject({operation:"decision.applied",decisionKey:decision.decision_key,recordId:applied.record_id,appliedRevision:applied.revision,applicationId:applied.id});
        await db.query("UPDATE pact.agents SET webhook_url=NULL WHERE id=$1",[botIdentity.id]);
    });
    it("selects one document by its slug, and one applied change by its id",async()=>{
        const source=await capture(editor,{title:`Selector fixture ${id()}`,body:"Synthetic",provenance:{originPath:`selectors/${id()}`,type:"test",conversionMethod:"fixture"},idempotencyKey:id()});
        const slug=`selector-${id()}`;
        const decision=await propose(admin,{title:`Selector document ${id()}`,slug,baseRevision:0,kind:"ordinary",body:"Agreed wording",sources:[{sourceId:source.id,revision:1}],owner:admin.userId,approvers:[admin.userId],rationale:"Synthetic reason: the fixture says so",nextAction:"Agree",reviewOn:null,idempotencyKey:id()});
        await vote(admin,{proposalId:decision.id,revision:decision.revision,policyRevision:decision.policy_revision,baseRevision:decision.base_revision,decision:"approve",reason:"Synthetic",idempotencyKey:id()});
        const applied=await apply(admin,{proposalId:decision.id,expectedRevision:decision.revision,idempotencyKey:id()}) as {id:string;record_id:string};

        // A slug reads exactly the one document, with its body, the way an id does.
        const bySlug=await readContext(editor,{area:"records",slug}) as {id:string;slug:string;body:string}[];
        expect(bySlug).toHaveLength(1);
        expect(bySlug[0]).toMatchObject({id:applied.record_id,slug});
        expect(bySlug[0].body).toBe("Agreed wording");
        await expect(readContext(editor,{area:"records",slug:`missing-${id()}`})).rejects.toMatchObject({code:"NOT_FOUND"});
        await expect(readContext(editor,{area:"sources",slug})).rejects.toMatchObject({code:"VALIDATION_ERROR"});

        // An applied change reads one row by its id rather than the whole set.
        const one=await readContext(editor,{area:"changes",id:applied.id}) as {id:string}[];
        expect(one.map(row=>row.id)).toEqual([applied.id]);
        const all=await readContext(editor,{area:"changes",limit:200}) as {id:string}[];
        expect(all.length).toBeGreaterThan(1);
    });
});
