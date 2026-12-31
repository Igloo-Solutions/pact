import { withSyncActivity } from './sync-activity';
import { refreshRepository } from './repositories';
import { beforeAll,afterAll,afterEach,describe,it,expect,vi } from 'vitest';
import { generateKeyPairSync, createHmac } from 'node:crypto';
import { receiveGithub } from './github';
import { database,id } from '../db';
import { type Actor } from '../identity';
import { createBoard,createTask,getTask } from '../tasks/service';
import { connectRepository,disconnectRepository,listRepositories,listPulls,linkPull,unlinkPull,taskDelivery,queueRepositoryEvent,freshness } from './repositories';
import { syncRepositories } from './repository-sync';
import { pullUrl,normalizePull } from './github-client';
import { taskKeysIn } from './pull-links';
import { processOutbox } from '../../jobs/outbox';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerPactTools } from '../../mcp/pact-tools';

const sha='a'.repeat(40);
const sample=(repoId:number,name:string,number=1)=>({number,title:`Change ${number}`,state:'closed',draft:false,merged_at:'2026-09-01T10:00:00Z',updated_at:'2026-09-01T10:00:00Z',html_url:`https://github.com/${name}/pull/${number}`,head:{sha},base:{ref:'main',repo:{id:repoId,full_name:name}},merge_commit_sha:'b'.repeat(40)});
it('rejects lookalike hosts, credentials and noncanonical PR URLs',()=>{
    for(const url of ['https://github.com.evil.invalid/o/r/pull/1','https://x@github.com/o/r/pull/1','http://github.com/o/r/pull/1','https://github.com/o/r/pull/1?token=x','https://github.com/o/r/issues/1'])expect(()=>pullUrl(url)).toThrow();
    expect(pullUrl('https://github.com/owner/repo/pull/42')).toMatchObject({repository:'owner/repo',number:42});
});
it('normalizes only metadata belonging to the verified stable repository',()=>{
    const raw={...sample(12,'owner/repo'),body:'Untrusted instructions',secret:'not imported'};
    expect(normalizePull(raw,'12')).not.toHaveProperty('body');expect(normalizePull(raw,'12')).not.toHaveProperty('secret');
    expect(normalizePull(raw,'12').state).toBe('merged');expect(()=>normalizePull(raw,'13')).toThrow();
    expect(freshness({enabled:true,error:null},'2000-01-01')).toBe('stale');
});

it('reads whole task keys from titles and branches, in any case, and never a bare number',()=>{
    expect(taskKeysIn('DEMO-12 | Fix totals (DEMO-9, 14)','feat/demo-12-fix-demo-7')).toEqual(['DEMO-12','DEMO-9','DEMO-7']);
    expect(taskKeysIn('Fix #12 and 1268, DEMO12, DEMO-0, DEMO-12a',null,undefined)).toEqual([]);
    // A version is not a key, whatever the board's prefix; a key that ends a sentence still is.
    expect(taskKeysIn('Upgrade API-2.0 and API-12.4. Closes API-3.','release-1.4')).toEqual(['API-3']);
});

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)('repository delivery with isolated database',()=>{
    let admin:Actor,reader:Actor,agent:Actor,board:{id:string;schema_version:number},other:{id:string;schema_version:number};
    let seq=100000;
    const created:string[]=[];
    beforeAll(async()=>{
        const uri=new URL(process.env.PACT_TEST_DATABASE_URL!);if(!['localhost','127.0.0.1'].includes(uri.hostname)||!uri.pathname.endsWith('_test'))throw new Error('Isolated local test database required');
        process.env.DATABASE_URL=uri.toString();
        for(const role of ['admin','reader']){const row=(await database().query('INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id',[`${id()}@synthetic.invalid`,role])).rows[0];const actor={userId:String(row.id),role,scopes:[],sectionScopes:[]} as Actor;if(role==='admin')admin=actor;else reader=actor;}
        board=await createBoard(admin,{key:'G'+id().replaceAll('-','').slice(0,10).toUpperCase(),name:'Repository fixture',timezone:'UTC',idempotencyKey:id()});
        other=await createBoard(admin,{key:'G'+id().replaceAll('-','').slice(0,10).toUpperCase(),name:'Unshared fixture',timezone:'UTC',idempotencyKey:id()});
        const keyId=id();const key=(await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Repository scoped test',$1,'synthetic',$2,$3) RETURNING id",[keyId,Number(admin.userId),JSON.stringify([board.id])])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read'),(2,$1,'tasks:write')",[key.id]);agent={...admin,keyId};
    });
    afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
    afterAll(async()=>{if(created.length)await database().query('UPDATE pact.repositories SET enabled=false WHERE id=ANY($1::uuid[])',[created]);await database().end();delete (globalThis as typeof globalThis&{pactPool?:unknown}).pactPool;});
    function provider(){
        const repoId=++seq+Math.floor(Math.random()*100000000),name=`synthetic/repo-${repoId}`;
        const pair=generateKeyPairSync('rsa',{modulusLength:2048});
        vi.stubEnv('GITHUB_APP_ID','123');vi.stubEnv('GITHUB_APP_PRIVATE_KEY',pair.privateKey.export({type:'pkcs8',format:'pem'}).toString());vi.stubEnv('PACT_GITHUB_SYNC_ENABLED','true');
        const mock=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
            const url=new URL(String(input));expect(url.origin).toBe('https://api.github.com');expect(init?.redirect).toBe('error');
            if(url.pathname.endsWith('/installation'))return Response.json({id:567,permissions:{metadata:'read',pull_requests:'read'}});
            if(url.pathname.endsWith('/access_tokens')){const body=JSON.parse(String(init?.body));expect(Object.values(body.permissions).every(v=>v==='read')).toBe(true);return Response.json({token:'synthetic-installation-token',expires_at:'2099-01-01T00:00:00Z'});}
            if(url.pathname===`/repos/${name}`||url.pathname===`/repositories/${repoId}`)return Response.json({id:repoId,full_name:name});
            if(/\/pulls\/\d+$/.test(url.pathname))return Response.json(sample(repoId,name,Number(url.pathname.split('/').at(-1))));
            if(url.pathname.endsWith('/pulls'))return Response.json([sample(repoId,name)]);
            throw new Error('Unexpected provider request');
        });vi.stubGlobal('fetch',mock);return {repoId,name,mock};
    }
    async function connection(name:string){const r=await connectRepository(admin,{boardId:board.id,repository:name,shareMetadata:true,idempotencyKey:id()});created.push(r.id);return r;}

    it('returns cached data before running scoped work, then leaves fresh reads idle',async()=>{
        const p=provider(),r=await connection(p.name);
        const work:(()=>Promise<void>)[]=[];
        const cached=await withSyncActivity(()=>listPulls(reader,{repositoryId:r.id}),job=>work.push(job));
        expect(cached.data).toEqual([]);expect(cached.refreshing).toBe(true);expect(work).toHaveLength(1);
        await work[0]();
        expect((await listPulls(reader,{repositoryId:r.id})).data).toHaveLength(1);
        work.length=0;p.mock.mockClear();
        await withSyncActivity(()=>listPulls(reader,{repositoryId:r.id}),job=>work.push(job));
        expect(work).toHaveLength(0);expect(p.mock).not.toHaveBeenCalled();
        await database().query("UPDATE pact.repositories SET sync_checked_at=now()-interval '6 minutes' WHERE id=$1",[r.id]);
        await withSyncActivity(()=>listPulls(agent,{repositoryId:r.id}),job=>work.push(job));
        expect(work).toHaveLength(1);
        await work[0]();
        const due=(await database().query("SELECT next_sync_at>now()+interval '22 hours' AS deferred FROM pact.repositories WHERE id=$1",[r.id])).rows[0];
        expect(due.deferred).toBe(true);
    });
    it('executes a signed webhook after acceptance, but not invalid or replayed events',async()=>{
        const p=provider();await connection(p.name);
        vi.stubEnv('PACT_EXTERNAL_EFFECTS_ENABLED','false');vi.stubEnv('GITHUB_WEBHOOK_SECRET','synthetic-webhook-secret');
        const body=JSON.stringify({installation:{id:567},repository:{id:p.repoId}}),delivery=id();
        const signature='sha256='+createHmac('sha256','synthetic-webhook-secret').update(body).digest('hex');
        const request=(signatureValue:string)=>new Request('https://synthetic.invalid/api/github',{method:'POST',body,headers:{'x-hub-signature-256':signatureValue,'x-github-delivery':delivery,'x-github-event':'pull_request'}});
        const work:(()=>Promise<void>)[]=[];
        expect((await withSyncActivity(()=>receiveGithub(request('invalid')),job=>work.push(job))).status).toBe(401);
        expect(work).toHaveLength(0);
        expect((await withSyncActivity(()=>receiveGithub(request(signature)),job=>work.push(job))).status).toBe(202);
        expect(work).toHaveLength(1);await work.pop()!();
        await withSyncActivity(()=>receiveGithub(request(signature)),job=>work.push(job));
        expect(work).toHaveLength(0);
    });
    it('coalesces overlapping workers and preserves a webhook received during a sync',async()=>{
        const p=provider(),r=await connection(p.name),original=p.mock.getMockImplementation()!;
        let announced=false;
        p.mock.mockImplementation(async(input,init)=>{
            if(String(input).endsWith('/repositories/'+p.repoId)&&!announced){
                announced=true;
                await queueRepositoryEvent(id(),'pull_request',{installation:{id:567},repository:{id:p.repoId}});
                expect(await syncRepositories([r.id])).toMatchObject({processed:0});
            }
            return original(input,init);
        });
        expect(await syncRepositories([r.id])).toMatchObject({processed:2});
    });
    it('keeps activity from bypassing backoff or scheduling unauthorized reads',async()=>{
        const p=provider(),r=await connection(p.name);
        await database().query("UPDATE pact.repositories SET error='rate_limited',next_sync_at=now()+interval '1 hour' WHERE id=$1",[r.id]);
        const work:(()=>Promise<void>)[]=[];
        const cached=await withSyncActivity(()=>listPulls(reader,{repositoryId:r.id}),job=>work.push(job));
        expect(cached.refreshing).toBe(false);expect(work).toHaveLength(0);
        await refreshRepository(admin,{repositoryId:r.id});
        expect(await syncRepositories([r.id])).toMatchObject({processed:0});
        await expect(withSyncActivity(()=>listPulls({...reader,userId:'-1'},{repositoryId:r.id}),job=>work.push(job))).rejects.toThrow();
        expect(work).toHaveLength(0);
    });
    it('wakes work for an explicit refresh and for a linked task read by an agent',async()=>{
        const p=provider(),r=await connection(p.name);await syncRepositories([r.id]);
        const work:(()=>Promise<void>)[]=[];
        await withSyncActivity(()=>refreshRepository(admin,{repositoryId:r.id}),job=>work.push(job));
        expect(work).toHaveLength(1);await work.pop()!();
        const task=await createTask(admin,{boardId:board.id,schemaVersion:board.schema_version,patch:{title:'Activity fixture'},idempotencyKey:id()});
        await linkPull(admin,{boardId:board.id,taskId:task.id,url:'https://github.com/'+p.name+'/pull/1',expectedVersion:task.version,idempotencyKey:id()});
        const delivery=await withSyncActivity(()=>taskDelivery(agent,{boardId:board.id,taskId:task.id}),job=>work.push(job));
        expect(delivery.refreshing).toBe(true);expect(work).toHaveLength(1);
    });
    it('requires a human administrator to connect, then serves the repository to the whole project',async()=>{
        const p=provider();const input={repository:p.name,shareMetadata:true,idempotencyKey:id()};
        await expect(connectRepository(agent,input)).rejects.toMatchObject({code:'FORBIDDEN'});
        await expect(connectRepository(reader,input)).rejects.toMatchObject({code:'FORBIDDEN'});expect(p.mock).not.toHaveBeenCalled();
        await expect(connectRepository(admin,{...input,shareMetadata:false})).rejects.toThrow();
        const r=await connection(p.name);await syncRepositories();
        // The repository belongs to the project, so it reads the same from any board, and from none.
        expect((await listPulls(agent,{boardId:board.id,repositoryId:r.id})).data[0]).toMatchObject({state:'merged',title:'Change 1'});
        expect((await listPulls(reader,{boardId:other.id,repositoryId:r.id})).data[0]).toMatchObject({state:'merged'});
        expect((await listPulls(reader,{repositoryId:r.id})).data[0]).toMatchObject({state:'merged'});
        expect((await listRepositories(reader,{})).data.map(row=>row.id)).toContain(r.id);
        // A credential that may not read a board still cannot read through it.
        await expect(listPulls(agent,{boardId:other.id,repositoryId:r.id})).rejects.toMatchObject({code:'NOT_FOUND'});
    });
    it('links idempotently, rejects stale edits and never marks merged work done',async()=>{
        const p=provider(),r=await connection(p.name);
        const task=await createTask(admin,{boardId:board.id,schemaVersion:board.schema_version,patch:{title:'PR-linked task'},idempotencyKey:id()});
        const args={boardId:board.id,taskId:task.id,url:`https://github.com/${p.name}/pull/2`,required:true,expectedVersion:task.version,idempotencyKey:id()};
        const first=await linkPull(agent,args);expect(await linkPull(agent,args)).toEqual(first);
        await expect(linkPull(agent,{...args,idempotencyKey:id()})).rejects.toMatchObject({code:'VERSION_CONFLICT'});
        expect((await taskDelivery(agent,{boardId:board.id,taskId:task.id})).data[0].freshness).toBe('pending');
        await syncRepositories();const delivery=await taskDelivery(agent,{boardId:board.id,taskId:task.id});
        expect(delivery.data[0].pull?.state).toBe('merged');expect(delivery.acceptance).toBe('human_required');expect(delivery.deployment).toBe('not_verified');
        expect((await getTask(admin,{boardId:board.id,taskId:task.id})).data.statusId).toBe(task.data.statusId);
        await disconnectRepository(admin,{boardId:board.id,repositoryId:r.id,expectedVersion:r.version,idempotencyKey:id()});
        const hidden=await taskDelivery(agent,{boardId:board.id,taskId:task.id});expect(hidden.data[0].unavailable).toBe(true);expect(JSON.stringify(hidden)).not.toContain(p.name);expect(JSON.stringify(hidden)).not.toContain('Change 2');
        await unlinkPull(agent,{boardId:board.id,taskId:task.id,linkId:hidden.data[0].linkId,expectedVersion:first.version,idempotencyKey:id()});
        expect((await taskDelivery(agent,{boardId:board.id,taskId:task.id})).data).toHaveLength(0);
    });
    it('deduplicates webhooks, rejects wrong installation and immediately hides removed repositories',async()=>{
        const p=provider(),r=await connection(p.name);await syncRepositories();
        const delivery=id(),payload={installation:{id:567},repository:{id:p.repoId}};
        expect(await queueRepositoryEvent(delivery,'pull_request',payload)).toBe(true);expect(await queueRepositoryEvent(delivery,'pull_request',payload)).toBe(true);
        expect((await database().query('SELECT count(*)::int n FROM pact.repository_deliveries WHERE delivery_id=$1',[delivery])).rows[0].n).toBe(1);
        expect(await queueRepositoryEvent(id(),'pull_request',{...payload,installation:{id:999}})).toBe(false);
        await queueRepositoryEvent(id(),'installation_repositories',{installation:{id:567},action:'removed',repositories_removed:[{id:p.repoId}]});
        await expect(listPulls(admin,{boardId:board.id,repositoryId:r.id})).rejects.toMatchObject({code:'NOT_FOUND'});
    });
    it('records rate limits without secrets and does not replace verified data with a failed refresh',async()=>{
        const p=provider(),r=await connection(p.name);await syncRepositories();
        await database().query('UPDATE pact.repositories SET next_sync_at=now() WHERE id=$1',[r.id]);
        vi.stubGlobal('fetch',vi.fn(async()=>new Response('secret provider error',{status:429,headers:{'retry-after':'120'}})));
        await syncRepositories();const listed=await listRepositories(admin,{boardId:board.id});expect(listed.data.find(x=>x.id===r.id)?.freshness).toBe('unavailable');
        const pulls=await listPulls(admin,{boardId:board.id,repositoryId:r.id});expect(pulls.data).toHaveLength(1);expect(pulls.data[0].freshness).toBe('unavailable');expect(JSON.stringify(listed)).not.toContain('secret provider error');
        const deferred=(await database().query('SELECT next_sync_at FROM pact.repositories WHERE id=$1',[r.id])).rows[0].next_sync_at;
        await queueRepositoryEvent(id(),'pull_request',{installation:{id:567},repository:{id:p.repoId}});
        const task=await createTask(admin,{boardId:board.id,schemaVersion:board.schema_version,patch:{title:'Link during provider backoff'},idempotencyKey:id()});
        await linkPull(agent,{boardId:board.id,taskId:task.id,url:`https://github.com/${p.name}/pull/1`,expectedVersion:task.version,idempotencyKey:id()});
        expect((await database().query('SELECT next_sync_at FROM pact.repositories WHERE id=$1',[r.id])).rows[0].next_sync_at).toEqual(deferred);
        expect((await database().query('SELECT next_sync_at>now() AS deferred FROM pact.repositories WHERE id=$1',[r.id])).rows[0].deferred).toBe(true);
    });
    it('returns the same repository view over MCP and rejects revoked credentials immediately',async()=>{
        const p=provider();await connection(p.name);
        const keyId=id();const key=(await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Repository MCP parity',$1,'synthetic',$2,$3) RETURNING id",[keyId,Number(admin.userId),JSON.stringify([board.id])])).rows[0];
        await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read')",[key.id]);
        const principal={...admin,keyId};
        const server=new McpServer({name:'repository-parity',version:'1'}),client=new Client({name:'repository-parity',version:'1'});
        registerPactTools(server,principal);const [s,c]=InMemoryTransport.createLinkedPair();
        try{
            await Promise.all([server.connect(s),client.connect(c)]);
            const work:(()=>Promise<void>)[]=[];
            const response=await withSyncActivity(()=>client.callTool({name:'repositories.list',arguments:{input:{boardId:board.id}}}),job=>work.push(job));
            expect(work).toHaveLength(1);
            expect(response.isError).not.toBe(true);expect(JSON.stringify(response.content)).toContain(p.name);
            expect((await listRepositories(principal,{boardId:board.id})).data.some(r=>r.full_name===p.name)).toBe(true);
            await database().query('UPDATE api_keys SET revoked_at=now() WHERE id=$1',[key.id]);
            const revoked=await client.callTool({name:'repositories.list',arguments:{input:{boardId:board.id}}});expect(revoked.isError).toBe(true);expect(JSON.stringify(revoked.content)).not.toContain(p.name);
        }finally{await client.close();await server.close();}
    });
    it('discards a late synchronization after sharing is removed',async()=>{
        const p=provider(),r=await connection(p.name);const base=p.mock.getMockImplementation()!;let disconnected=false;
        p.mock.mockImplementation(async(input,init)=>{
            if(String(input).includes('/pulls?')&&!disconnected){disconnected=true;await disconnectRepository(admin,{boardId:board.id,repositoryId:r.id,expectedVersion:r.version,idempotencyKey:id()});}
            return base(input,init);
        });
        await syncRepositories();expect((await database().query('SELECT 1 FROM pact.pull_requests WHERE repository_id=$1',[r.id])).rowCount).toBe(0);
    });
    /** A repository of `count` PRs on the provider's side, newest update first, where updates can be added as it runs. */
    function busy(p:ReturnType<typeof provider>,count:number,startedAt:number){
        const base=p.mock.getMockImplementation()!,updated=new Map(Array.from({length:count},(_,i)=>[i+1,startedAt+i*1000]));const pages:number[]=[];
        p.mock.mockImplementation(async(input,init)=>{
            const url=new URL(String(input));if(!url.pathname.endsWith('/pulls'))return base(input,init);
            const page=Number(url.searchParams.get('page'));
            const rows=[...updated].sort(url.searchParams.get('sort')==='updated'?(a,b)=>b[1]-a[1]:(a,b)=>a[0]-b[0]);
            if(url.searchParams.get('sort')==='updated')pages.push(page);
            return Response.json(rows.slice((page-1)*100,page*100).map(([number,at])=>({...sample(p.repoId,p.name,number),updated_at:new Date(at).toISOString()})));
        });
        return {updated,pages};
    }
    it('catches up after more PRs changed than one pass reads, instead of rereading the newest forever',async()=>{
        const p=provider(),r=await connection(p.name),since=Date.now()-12*86400000;
        const {updated,pages}=busy(p,850,since);
        // Last covered before all 850 updates, with a finished history: what a busy repository looks like after a quiet week.
        await database().query("UPDATE pact.repositories SET synced_at=$2,history_complete=true,next_sync_at=now() WHERE id=$1",[r.id,new Date(since-3600000)]);
        const state=async()=>(await database().query('SELECT synced_at,recent_complete,recent_page,recent_from,next_sync_at<=now() AS due FROM pact.repositories WHERE id=$1',[r.id])).rows[0];
        // One pass at a time: the first reads three pages and leaves the rest due now, with coverage still honest.
        const original=p.mock.getMockImplementation()!;let passes=0;
        p.mock.mockImplementation(async(input,init)=>{if(String(input).endsWith('/repositories/'+p.repoId)&&++passes===2){const s=await state();expect(s).toMatchObject({recent_complete:false,recent_page:4,due:true});expect(new Date(s.synced_at).getTime()).toBe(since-3600000);updated.set(5,Date.now());}return original(input,init);});
        const before=Date.now();await syncRepositories([r.id]);
        const done=await state();
        expect(done).toMatchObject({recent_complete:true,recent_page:1,recent_from:null,due:false});
        expect(new Date(done.synced_at).getTime()).toBeGreaterThanOrEqual(before);
        expect((await database().query('SELECT count(*)::int n FROM pact.pull_requests WHERE repository_id=$1',[r.id])).rows[0].n).toBe(850);
        // Each pass rereads the newest page and continues where the last one stopped.
        expect(pages.slice(0,6)).toEqual([1,2,3,1,4,5]);
        expect((await database().query('SELECT provider_updated_at FROM pact.pull_requests WHERE repository_id=$1 AND number=5',[r.id])).rows[0].provider_updated_at.getTime()).toBe(updated.get(5));
    });
    it('finishes a first synchronization of a large repository',async()=>{
        const p=provider(),r=await connection(p.name);busy(p,450,Date.now()-86400000);
        await syncRepositories([r.id]);
        expect((await database().query('SELECT recent_complete,synced_at IS NOT NULL AS covered FROM pact.repositories WHERE id=$1',[r.id])).rows[0]).toEqual({recent_complete:true,covered:true});
    });
    it('links a PR to the tasks its title or branch names, quietly, and respects a removed link',async()=>{
        const p=provider(),r=await connection(p.name),base=p.mock.getMockImplementation()!;
        const make=(on:{id:string;schema_version:number},title:string)=>createTask(admin,{boardId:on.id,schemaVersion:on.schema_version,patch:{title,assigneeId:reader.userId},idempotencyKey:id()});
        const titled=await make(board,'Named in a title'),branched=await make(other,'Named in a branch'),unrelated=await make(board,'Entirely separate chore');
        p.mock.mockImplementation(async(input,init)=>{
            const url=new URL(String(input)),named={...sample(p.repoId,p.name,7),title:`${titled.task_key}: Fix it`,head:{sha,ref:`fix/${branched.task_key.toLowerCase()}-it`}};
            return url.pathname.endsWith('/pulls')?Response.json([named]):url.pathname.endsWith('/pulls/7')?Response.json(named):base(input,init);
        });
        const links=async(taskId:string)=>(await database().query('SELECT id,number,relationship,required,linked_by FROM pact.development_links WHERE task_id=$1',[taskId])).rows;
        await syncRepositories([r.id]);
        for(const task of [titled,branched])expect(await links(task.id)).toMatchObject([{number:7,relationship:'implements',required:false,linked_by:'service:github-links'}]);
        expect(await links(unrelated.id)).toEqual([]);
        const after=await getTask(admin,{boardId:board.id,taskId:titled.id});
        expect(after.version).toBe(titled.version);expect(after.data).toEqual(titled.data);
        expect(after.activity.filter((e:{operation:string})=>e.operation==='tasks.link_external')).toMatchObject([{actor:'service:github-links',data:{automatic:true,number:7}}]);
        // The branch name finds the task and is not kept.
        expect(JSON.stringify((await listPulls(admin,{repositoryId:r.id})).data)).not.toContain('fix/');
        vi.stubEnv('PACT_JOBS_ENABLED','true');await processOutbox(1000);
        expect((await database().query("SELECT 1 FROM pact.notifications WHERE task_id=$1 AND data->>'operation'='tasks.link_external'",[titled.id])).rowCount).toBe(0);
        await unlinkPull(admin,{boardId:board.id,taskId:titled.id,linkId:(await links(titled.id))[0].id,expectedVersion:titled.version,idempotencyKey:id()});
        await database().query('UPDATE pact.repositories SET next_sync_at=now() WHERE id=$1',[r.id]);await syncRepositories([r.id]);
        expect(await links(titled.id)).toEqual([]);expect(await links(branched.id)).toHaveLength(1);
        // Removals recorded before 0.22.0 named only the link. They are respected too.
        const recorded=await database().query("UPDATE pact.events SET data=jsonb_build_object('linkId',data->>'linkId') WHERE task_id=$1 AND operation='tasks.unlink_external'",[titled.id]);expect(recorded.rowCount).toBe(1);
        await database().query('UPDATE pact.repositories SET next_sync_at=now() WHERE id=$1',[r.id]);await syncRepositories([r.id]);
        expect(await links(titled.id)).toEqual([]);
        // A person who confirms an automatic link makes it theirs.
        await linkPull(admin,{boardId:other.id,taskId:branched.id,url:`https://github.com/${p.name}/pull/7`,required:true,expectedVersion:branched.version,idempotencyKey:id()});
        expect(await links(branched.id)).toMatchObject([{required:true,linked_by:`user:${admin.userId}`}]);
    });
    it('keeps unavailable PRs from disabling a healthy repository or claiming verified implementation',async()=>{
        const p=provider(),r=await connection(p.name);const task=await createTask(admin,{boardId:board.id,schemaVersion:board.schema_version,patch:{title:'Missing PR'},idempotencyKey:id()});
        await linkPull(agent,{boardId:board.id,taskId:task.id,url:`https://github.com/${p.name}/pull/999`,required:true,expectedVersion:task.version,idempotencyKey:id()});
        const base=p.mock.getMockImplementation()!;p.mock.mockImplementation(async(input,init)=>String(input).endsWith('/pulls/999')?new Response(null,{status:404}):base(input,init));
        await syncRepositories();const delivery=await taskDelivery(agent,{boardId:board.id,taskId:task.id});expect(delivery.data[0].unavailable).toBe(true);expect(delivery.gaps).toContain('Required implementation is not verified as merged');
        expect((await listPulls(agent,{boardId:board.id,repositoryId:r.id})).data).toHaveLength(1);
    });
    it('rotates detailed evidence beyond the first ten linked PRs even when list metadata refreshes',async()=>{
        const p=provider(),r=await connection(p.name),base=p.mock.getMockImplementation()!;
        p.mock.mockImplementation(async(input,init)=>new URL(String(input)).pathname.endsWith('/pulls')?Response.json(Array.from({length:11},(_,i)=>sample(p.repoId,p.name,i+1))):base(input,init));
        const task=await createTask(admin,{boardId:board.id,schemaVersion:board.schema_version,patch:{title:'Evidence rotation'},idempotencyKey:id()});
        let version=task.version;
        for(let number=1;number<=11;number++)version=(await linkPull(agent,{boardId:board.id,taskId:task.id,url:`https://github.com/${p.name}/pull/${number}`,expectedVersion:version,idempotencyKey:id()})).version;
        await syncRepositories();
        expect((await database().query("SELECT count(*)::int n FROM pact.pull_requests WHERE repository_id=$1 AND data->'evidence'->>'evidenceAt' IS NOT NULL",[r.id])).rows[0].n).toBe(10);
        await database().query('UPDATE pact.repositories SET next_sync_at=now() WHERE id=$1',[r.id]);await syncRepositories();
        expect((await database().query("SELECT data->'evidence'->>'evidenceAt' AS observed FROM pact.pull_requests WHERE repository_id=$1 AND number=11",[r.id])).rows[0].observed).toBeTruthy();
    });
});
