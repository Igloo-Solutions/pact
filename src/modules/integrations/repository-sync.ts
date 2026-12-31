import { readEvidence, type GithubEvidence } from './github-evidence';
import type { PullSummary } from './github-client';
import { z } from 'zod';
import { database, transaction, id } from '../db';
import { githubConfigured, GithubError, githubRead, headBranch, installationToken, normalizePull } from './github-client';
import { type Repository, expireRepositoryDeliveries } from './repositories';
import { GITHUB_LINKS_SERVICE, linkNamedTasks, taskKeysIn } from './pull-links';

type Claimed=Repository&{lease_id:string;sync_request_version:string;recent_page:number;recent_from:Date|string|null};
/** Pages of recently updated PRs read in one pass: the newest, then up to two more of a catch-up that is still running. */
const RECENT_PAGES=3;
/** The most pages a first synchronization walks. Older work is the history traversal's, which reports its own coverage. */
const FIRST_SYNC_PAGES=20;
/** One bounded batch, run after an activity response or by the daily recovery command. */
export async function syncRepositories(repositoryIds?:string[]){
    if(process.env.PACT_GITHUB_SYNC_ENABLED!=='true'||!githubConfigured())return {disabled:true};
    let processed=0,attempted=0;
    for(let n=0;n<5;n++){
        const repo=await transaction(async tx=>{
            const candidate=(await tx.query(`SELECT r.* FROM pact.repositories r JOIN users u ON u.id::text=r.owner_id
                WHERE r.enabled AND NOT COALESCE(u.disabled,false) AND u.role='admin'
                AND ($1::uuid[] IS NULL OR r.id=ANY($1::uuid[]))
                AND r.next_sync_at<=now() AND (r.lease_until IS NULL OR r.lease_until<now())
                ORDER BY r.next_sync_at,r.id FOR UPDATE OF r SKIP LOCKED LIMIT 1`,[repositoryIds??null])).rows[0];
            if(!candidate)return null;
            const lease=id();await tx.query("UPDATE pact.repositories SET lease_id=$2,lease_until=now()+interval '5 minutes' WHERE id=$1",[candidate.id,lease]);
            return {...candidate,lease_id:lease} as Claimed;
        },3);
        if(!repo)break;
        attempted++;
        try{await syncOne(repo);processed++;}
        catch(error){
            const kind=error instanceof GithubError?error.kind:'unavailable';
            const retry=error instanceof GithubError?error.retrySeconds:60;
            await database().query(`UPDATE pact.repositories SET error=$3,failures=failures+1,lease_id=null,lease_until=null,
                next_sync_at=now()+make_interval(secs=>GREATEST($4,LEAST(3600,60*power(2,LEAST(failures,6)))::int))
                WHERE id=$1 AND lease_id=$2`,[repo.id,repo.lease_id,kind,retry]);
        }
    }
    await expireRepositoryDeliveries();return {processed,attempted};
}
async function syncOne(repo:Claimed){
    const observedFrom=new Date().toISOString();
    const token=await installationToken(repo.installation_id,repo.repository_id,repo.capabilities);
    const remote=z.object({id:z.number().safe(),full_name:z.string()}).parse(await githubRead(`/repositories/${repo.repository_id}`,token));
    if(String(remote.id)!==repo.repository_id)throw new GithubError('access_lost');
    // GitHub supplies the current name, but it still must pass path validation before use.
    const {repositoryName}=await import('./github-client');
    const name=repositoryName.parse(remote.full_name);
    const summaries=new Map<number,PullSummary & {evidence?:GithubEvidence}>(),named=new Map<number,string[]>();
    const take=(raw:unknown)=>{
        const p=normalizePull(raw,repo.repository_id);summaries.set(p.number,p);
        const keys=taskKeysIn(p.title,headBranch(raw));if(keys.length)named.set(p.number,keys);
        return p;
    };
    // Newest updates first, back to the last moment this repository was fully covered. One pass reads a bounded number of
    // pages. When that is not enough the next pass continues from the page it reached: restarting at the top would read
    // the same pages forever once more PRs changed than one pass holds, and the repository would never be current again.
    // An update moves a PR to the top and pushes the rest down, so continuing can repeat PRs but not skip them.
    const covered=repo.synced_at?new Date(repo.synced_at).getTime()-60000:null;
    const readRecent=async(page:number)=>{
        const batch=z.array(z.unknown()).max(100).parse(await githubRead(`/repos/${name}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=${page}`,token)).map(take);
        return batch.length<100||covered!==null&&new Date(batch[batch.length-1].updatedAt).getTime()<covered;
    };
    let recentComplete=await readRecent(1),recentFrom=observedFrom,recentPage=1;
    if(!recentComplete){
        if(repo.recent_from&&repo.recent_page>1)recentFrom=new Date(repo.recent_from).toISOString();
        recentPage=repo.recent_from?Math.max(2,repo.recent_page):2;
        for(let read=1;!recentComplete&&read<RECENT_PAGES;read++)recentComplete=await readRecent(recentPage++)||covered===null&&recentPage>FIRST_SYNC_PAGES;
    }
    // A catch-up vouches only for the time it began. What changed while it ran is picked up by the pass after it.
    const continues=!recentComplete||recentFrom!==observedFrom;
    let historyPage=repo.history_page,historyComplete=repo.history_complete;
    if(!historyComplete && historyPage<=20){
        // Historical coverage is a bounded creation-order traversal, independent of changing update order.
        const historical=z.array(z.unknown()).max(100).parse(await githubRead(`/repos/${name}/pulls?state=all&sort=created&direction=asc&per_page=100&page=${historyPage}`,token));
        historical.forEach(take);
        historyComplete=historical.length<100;
        // Limit automatic backfill to 2,000 PRs. Explicitly report incomplete coverage at the limit.
        historyPage=Math.min(21,historyPage+1);
    }
    // Always refresh linked PRs, including old PRs outside the history window. Oldest verified first prevents starvation.
    // Links people made keep their own ten places, so the many links made from task keys never slow down their evidence.
    const links=(await database().query(`SELECT number FROM (SELECT number,automatic,verified,row_number() OVER(PARTITION BY automatic ORDER BY verified NULLS FIRST,number) AS place FROM (
        SELECT l.number,bool_and(l.linked_by=$2) AS automatic,min(COALESCE(p.data->'evidence'->>'evidenceAt',p.data->>'unavailableAt')::timestamptz) AS verified FROM pact.development_links l
        JOIN pact.tasks t ON t.id=l.task_id
        LEFT JOIN pact.pull_requests p ON p.repository_id=l.repository_id AND p.number=l.number
        WHERE l.repository_id=$1 AND NOT t.archived GROUP BY l.number) linked) ranked
        WHERE place<=CASE WHEN automatic THEN 5 ELSE 10 END ORDER BY automatic,place`,[repo.id,`service:${GITHUB_LINKS_SERVICE}`])).rows;
    const unavailableNumbers:number[]=[];
    const started=Date.now();
    for(const link of links){
        if(Date.now()-started>120000)break;
        try{
            const p=normalizePull(await githubRead(`/repos/${name}/pulls/${link.number}`,token),repo.repository_id);
            summaries.set(p.number,{...p,evidence:await readEvidence(p,token,repo.capabilities)});
        }catch(e){if(e instanceof GithubError&&e.kind==='access_lost'){summaries.delete(link.number);unavailableNumbers.push(link.number);}else throw e;}
    }
    await linkNamedTasks(repo,named);
    await transaction(async tx=>{
        const valid=(await tx.query(`SELECT r.id FROM pact.repositories r JOIN users u ON u.id::text=r.owner_id WHERE r.id=$1 AND r.lease_id=$2 AND r.version=$3 AND r.enabled AND NOT COALESCE(u.disabled,false) AND u.role='admin' FOR UPDATE OF r`,[repo.id,repo.lease_id,repo.version])).rowCount;
        if(!valid)return;
        for(const number of unavailableNumbers)await tx.query(`INSERT INTO pact.pull_requests(repository_id,number,data,provider_updated_at) VALUES($1,$2,jsonb_build_object('unavailable',true,'unavailableAt',now()),'1970-01-01') ON CONFLICT(repository_id,number) DO UPDATE SET data=excluded.data,provider_updated_at=excluded.provider_updated_at,verified_at=now()`,[repo.id,number]);
        for(const p of summaries.values())await tx.query(`INSERT INTO pact.pull_requests(repository_id,number,data,provider_updated_at) VALUES($1,$2,$3,$4)
            ON CONFLICT(repository_id,number) DO UPDATE SET data=CASE WHEN excluded.data ? 'evidence' THEN excluded.data WHEN pact.pull_requests.data->>'headSha'=excluded.data->>'headSha' THEN excluded.data || jsonb_build_object('evidence',pact.pull_requests.data->'evidence') ELSE excluded.data END,provider_updated_at=excluded.provider_updated_at,verified_at=now()
            WHERE pact.pull_requests.provider_updated_at<=excluded.provider_updated_at`,[repo.id,p.number,JSON.stringify(p),p.updatedAt]);
        await tx.query(`UPDATE pact.repositories SET full_name=$3,synced_at=CASE WHEN $6 THEN $7::timestamptz ELSE synced_at END,error=null,failures=0,lease_id=null,lease_until=null,
            history_page=$4,history_complete=$5,recent_complete=$6,recent_page=$9,recent_from=$10,sync_checked_at=now(),
            next_sync_at=CASE WHEN sync_request_version<>$8 OR $11 THEN now() ELSE now()+interval '23 hours' END
            WHERE id=$1 AND lease_id=$2`,[repo.id,repo.lease_id,name,historyPage,historyComplete,recentComplete,recentFrom,repo.sync_request_version,recentComplete?1:recentPage,recentComplete?null:recentFrom,continues]);
    });
}
