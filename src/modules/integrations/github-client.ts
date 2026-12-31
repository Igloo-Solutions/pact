import { createSign } from "node:crypto";
import { z } from "zod";

export class GithubError extends Error {
    constructor(public kind: "unavailable"|"access_lost"|"rate_limited"|"not_configured", public retrySeconds = 60) { super(kind); }
}
export const repositoryName = z.string().max(201).regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).refine(s=>!s.split('/').some(p=>p==='.'||p==='..'));
export function pullUrl(value:string) {
    const u=new URL(value);
    const m=u.pathname.match(/^\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d{0,8})\/?$/);
    if(u.origin!=="https://github.com"||u.username||u.password||u.search||u.hash||!m)throw new Error("Use a canonical github.com pull request URL");
    return {repository:repositoryName.parse(m[1]),number:Number(m[2]),url:`https://github.com/${m[1]}/pull/${m[2]}`};
}
export function githubConfigured(){return !!(process.env.GITHUB_APP_ID&&process.env.GITHUB_APP_PRIVATE_KEY);}
function jwt(){
    if(!githubConfigured())throw new GithubError("not_configured");
    const now=Math.floor(Date.now()/1000);
    const part=(v:unknown)=>Buffer.from(JSON.stringify(v)).toString('base64url');
    const data=`${part({alg:'RS256',typ:'JWT'})}.${part({iat:now-60,exp:now+540,iss:process.env.GITHUB_APP_ID})}`;
    return `${data}.${createSign('RSA-SHA256').update(data).sign(process.env.GITHUB_APP_PRIVATE_KEY!.replace(/\\n/g,'\n'),'base64url')}`;
}
async function request(path:string, token:string, body?:unknown):Promise<unknown>{
    if(!path.startsWith('/')||path.startsWith('//'))throw new GithubError('unavailable');
    let response:Response;
    try{response=await fetch(`https://api.github.com${path}`,{method:body?'POST':'GET',headers:{Accept:'application/vnd.github+json',Authorization:`Bearer ${token}`,'X-GitHub-Api-Version':'2026-03-10','User-Agent':'PACT',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(10000),redirect:'error',cache:'no-store'});}catch{throw new GithubError('unavailable');}
    if(response.status===429||(response.status===403&&(response.headers.get('x-ratelimit-remaining')==='0'||response.headers.has('retry-after')))){
        const delay=Number(response.headers.get('retry-after'))||Number(response.headers.get('x-ratelimit-reset'))-Date.now()/1000||60;
        throw new GithubError('rate_limited',Math.ceil(Math.min(86400,Math.max(60,delay))));
    }
    if([401,403,404].includes(response.status))throw new GithubError('access_lost');
    if(!response.ok)throw new GithubError('unavailable');
    const reader=response.body?.getReader();if(!reader)throw new GithubError('unavailable');
    const chunks:Uint8Array[]=[];let size=0;
    while(true){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.length;if(size>4_000_000){await reader.cancel();throw new GithubError('unavailable');}chunks.push(chunk.value);}
    try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw new GithubError('unavailable');}
}
const remoteRepo=z.object({id:z.number().int().positive().safe(),full_name:repositoryName});
export async function discoverRepository(name:string){
    const safe=repositoryName.parse(name);
    const installation=z.object({id:z.number().int().positive().safe(),permissions:z.record(z.string(),z.string())}).parse(await request(`/repos/${safe}/installation`,jwt()));
    const token=await installationToken(String(installation.id),undefined,installation.permissions,safe.split('/')[1]);
    const repo=remoteRepo.parse(await request(`/repos/${safe}`,token));
    return {repositoryId:String(repo.id),installationId:String(installation.id),fullName:repo.full_name,capabilities:installation.permissions};
}
export async function installationToken(installationId:string,repositoryId?:string,capabilities:Record<string,string>={},repositoryShortName?:string){
    if(!/^\d+$/.test(installationId)||repositoryId&&!/^\d+$/.test(repositoryId))throw new GithubError('unavailable');
    const permissions:Record<string,string>={metadata:'read',pull_requests:'read'};
    for(const p of ['checks','statuses','deployments'])if(capabilities[p])permissions[p]='read';
    const result=z.object({token:z.string().min(1),expires_at:z.string()}).parse(await request(`/app/installations/${installationId}/access_tokens`,jwt(),{permissions,...(repositoryId?{repository_ids:[Number(repositoryId)]}:repositoryShortName?{repositories:[repositoryShortName]}:{})}));
    return result.token;
}
export async function githubRead(path:string,token:string){return request(path,token);}
const sha=z.string().regex(/^[a-f0-9]{40,64}$/i);
const pull=z.object({number:z.number().int().positive(),title:z.string().max(2000),state:z.enum(['open','closed']),draft:z.boolean().optional(),merged_at:z.string().nullable(),updated_at:z.string().datetime(),html_url:z.string().url(),head:z.object({sha}),base:z.object({ref:z.string(),repo:remoteRepo}),merge_commit_sha:sha.nullable().optional()});
export function normalizePull(value:unknown,expectedRepositoryId:string){
    const p=pull.parse(value);
    if(String(p.base.repo.id)!==expectedRepositoryId)throw new GithubError('access_lost');
    const canonical=`https://github.com/${p.base.repo.full_name}/pull/${p.number}`;
    if(p.html_url!==canonical)throw new GithubError('unavailable');
    return {number:p.number,title:p.title,url:canonical,repository:p.base.repo.full_name,state:p.merged_at?'merged':p.draft&&p.state==='open'?'draft':p.state,mergedAt:p.merged_at,updatedAt:p.updated_at,headSha:p.head.sha,mergeSha:p.merged_at?p.merge_commit_sha??null:null,base:p.base.ref};
}
/** The branch a pull request comes from. Read to find the task it names; never stored or shown. */
export function headBranch(value:unknown){return z.object({head:z.object({ref:z.string().max(1000)})}).safeParse(value).data?.head.ref??null;}
export type PullSummary=ReturnType<typeof normalizePull>;
