import { z } from 'zod';
import { GithubError, githubRead, type PullSummary } from './github-client';

export type GithubEvidence={
    checks:{state:'unknown'|'pending'|'failed'|'passed';count:number;complete:boolean};
    reviews:{approved:number;changesRequested:number;outdated:number;complete:boolean}|null;
    deployments:{environment:string;state:string;sha:string;observedAt:string;url:string|null}[];
    deploymentCoverage:'not_connected'|'exact_commit_only'|'unavailable';
    evidenceAt:string;
};
const safeUrl=(value:unknown)=>{try{const u=new URL(String(value));return u.protocol==='https:'&&!u.username&&!u.password?u.toString():null;}catch{return null;}};
/** Summaries are observations, not branch-protection or acceptance decisions. */
export async function readEvidence(pull:PullSummary,token:string,capabilities:Record<string,string>):Promise<GithubEvidence>{
    const result:GithubEvidence={checks:{state:'unknown',count:0,complete:false},reviews:null,deployments:[],deploymentCoverage:capabilities.deployments?'exact_commit_only':'not_connected',evidenceAt:new Date().toISOString()};
    const root=`/repos/${pull.repository}`;
    const states:string[]=[];let checkComplete=true,checkSources=0;
    if(capabilities.checks)try{
        const runs=z.object({total_count:z.number(),check_runs:z.array(z.object({status:z.string(),conclusion:z.string().nullable()})).max(100)}).parse(await githubRead(`${root}/commits/${pull.headSha}/check-runs?per_page=100&filter=latest`,token));
        checkSources++;checkComplete&&=runs.total_count<=runs.check_runs.length;
        states.push(...runs.check_runs.map(r=>r.status!=='completed'?'pending':['success','neutral','skipped'].includes(r.conclusion??'')?'passed':'failed'));
    }catch(e){if(e instanceof GithubError&&e.kind==='rate_limited')throw e;checkComplete=false;}
    if(capabilities.statuses)try{
        const statuses=z.object({total_count:z.number(),statuses:z.array(z.object({state:z.string()})).max(100)}).parse(await githubRead(`${root}/commits/${pull.headSha}/status?per_page=100`,token));
        checkSources++;checkComplete&&=statuses.total_count<=statuses.statuses.length;
        states.push(...statuses.statuses.map(s=>s.state==='success'?'passed':['failure','error'].includes(s.state)?'failed':'pending'));
    }catch(e){if(e instanceof GithubError&&e.kind==='rate_limited')throw e;checkComplete=false;}
    const complete=checkComplete&&checkSources===2;
    result.checks={state:states.includes('failed')?'failed':states.includes('pending')?'pending':states.length&&complete?'passed':'unknown',count:states.length,complete};
    try{
        const reviews=z.array(z.object({user:z.object({id:z.number()}).nullable(),state:z.string(),commit_id:z.string().nullable()})).max(100).parse(await githubRead(`${root}/pulls/${pull.number}/reviews?per_page=100`,token));
        const latest=new Map<number,typeof reviews[number]>();
        for(const review of reviews)if(review.user&&['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(review.state))latest.set(review.user.id,review);
        const values=[...latest.values()];result.reviews={approved:values.filter(r=>r.commit_id===pull.headSha&&r.state==='APPROVED').length,changesRequested:values.filter(r=>r.state==='CHANGES_REQUESTED').length,outdated:values.filter(r=>r.commit_id!==pull.headSha&&r.state==='APPROVED').length,complete:reviews.length<100};
    }catch(e){if(e instanceof GithubError&&e.kind==='rate_limited')throw e;/* Missing evidence stays unknown. */}
    if(capabilities.deployments&&pull.mergeSha)try{
        const deployments=z.array(z.object({id:z.number().int().positive().safe(),environment:z.string().max(500),sha:z.string()})).max(10).parse(await githubRead(`${root}/deployments?sha=${pull.mergeSha}&per_page=10`,token));
        for(const d of deployments.slice(0,3)){
            if(d.sha!==pull.mergeSha)continue;
            const statuses=z.array(z.object({state:z.string().max(100),created_at:z.string().datetime(),environment_url:z.string().nullable().optional()})).max(1).parse(await githubRead(`${root}/deployments/${d.id}/statuses?per_page=1`,token));
            if(statuses[0])result.deployments.push({environment:d.environment,state:statuses[0].state,sha:d.sha,observedAt:statuses[0].created_at,url:safeUrl(statuses[0].environment_url)});
        }
    }catch(e){if(e instanceof GithubError&&e.kind==='rate_limited')throw e;result.deploymentCoverage='unavailable';}
    return result;
}
