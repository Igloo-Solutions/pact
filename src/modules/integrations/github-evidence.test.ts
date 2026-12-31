import { afterEach,it,expect,vi } from 'vitest';
import { readEvidence } from './github-evidence';
const p={number:1,title:'Synthetic',url:'https://github.com/test/repo/pull/1',repository:'test/repo',state:'merged',mergedAt:'2026-09-01T00:00:00Z',updatedAt:'2026-09-01T00:00:00Z',headSha:'a'.repeat(40),mergeSha:'b'.repeat(40),base:'main'};
afterEach(()=>vi.unstubAllGlobals());
it('does not treat partial checks, old approvals or another revision deployment as acceptance',async()=>{
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
        if(url.includes('check-runs'))return Response.json({total_count:101,check_runs:[{status:'completed',conclusion:'success'}]});
        if(url.includes('/status?'))return Response.json({total_count:1,statuses:[{state:'success'}]});
        if(url.includes('/reviews'))return Response.json([{user:{id:1},state:'APPROVED',commit_id:'c'.repeat(40)}]);
        if(url.includes('/deployments?'))return Response.json([{id:1,environment:'production',sha:'d'.repeat(40)}]);
        throw Error('Unexpected URL');
    }));
    const r=await readEvidence(p,'synthetic',{checks:'read',statuses:'read',deployments:'read'});
    expect(r.checks).toMatchObject({state:'unknown',complete:false});expect(r.reviews).toMatchObject({approved:0,outdated:1});expect(r.deployments).toEqual([]);expect(r.deploymentCoverage).toBe('exact_commit_only');
});
it('reports check failure despite incomplete coverage and keeps deployments separate',async()=>{
    vi.stubGlobal('fetch',vi.fn(async(url:string)=>{
        if(url.includes('check-runs'))return Response.json({total_count:1,check_runs:[{status:'completed',conclusion:'failure'}]});
        if(url.includes('/reviews'))return Response.json([]);throw Error('Unexpected URL');
    }));
    const r=await readEvidence(p,'synthetic',{checks:'read'});expect(r.checks.state).toBe('failed');expect(r.checks.complete).toBe(false);expect(r.deploymentCoverage).toBe('not_connected');
});
it('propagates secondary rate limits so reconciliation backs off',async()=>{
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(null,{status:403,headers:{'retry-after':'180'}})));
    await expect(readEvidence(p,'synthetic',{checks:'read'})).rejects.toMatchObject({kind:'rate_limited',retrySeconds:180});
});
