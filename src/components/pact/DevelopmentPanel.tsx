"use client";
import { useEffect, useState } from 'react';
import { useGithubActivity } from './useGithubActivity';
import { Button } from '@/components/ui/button';
import { api, operationKey } from './api';
import { ListSkeleton } from './Loading';
import type { taskDelivery } from '@/modules/integrations/repositories';

type Delivery=Awaited<ReturnType<typeof taskDelivery>>;
export function DevelopmentPanel({boardId,taskId,version,editable,onChanged}:{boardId:string;taskId:string;version:number;editable:boolean;onChanged:()=>Promise<void>}){
    const [data,setData]=useState<Delivery>(),[error,setError]=useState(''),[url,setUrl]=useState(''),[required,setRequired]=useState(false),[relationship,setRelationship]=useState('implements'),[saving,setSaving]=useState(false),[reload,setReload]=useState(0);
    useGithubActivity(Boolean(data?.refreshing),setReload);
    useEffect(()=>{let active=true;setError('');void api<Delivery>('tasks.delivery',{boardId,taskId}).then(r=>{if(active)setData(r);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[boardId,taskId,version,reload]);
    const save=async(value:string,remove=false)=>{
        setSaving(true);setError('');
        try{await api(remove?'tasks.unlink_external':'tasks.link_external',remove?{boardId,taskId,linkId:value,expectedVersion:version,idempotencyKey:operationKey()}:{boardId,taskId,url:value,relationship,required,expectedVersion:version,idempotencyKey:operationKey()});await onChanged();if(!remove)setUrl('');setReload(n=>n+1);}catch(e){setError(e instanceof Error?e.message:'Could not save link');}finally{setSaving(false);}
    };
    return <section className="development-panel" aria-label="Development"><h3>Development</h3>
        <p className="muted">Linked code changes are implementation evidence. Deployment and human acceptance are verified separately.</p>
        {data?.refreshing&&<p role="status">Refreshing GitHub information. Showing saved information while it updates.</p>}
        {error&&<p role="alert">{error} <Button variant="outline" onClick={()=>setReload(n=>n+1)}>Retry</Button></p>}
        {!data&&!error?<ListSkeleton rows={2}/>:data&&<>
            {!data.data.length&&<p>No connected pull requests. Paste a PR URL below, or use External links for an unconnected repository.</p>}
            <div className="development-cards">{data.data.map((link,i)=><article className="development-card" key={link.linkId??i}>
                {link.unavailable?<><p>Repository information is unavailable. Ask an administrator to check sharing and access.</p>{editable&&<Button variant="outline" disabled={saving} onClick={()=>void save(link.linkId,true)}>Remove unavailable link</Button>}</>:<>
                    <a href={link.url} target="_blank" rel="noreferrer">{link.pull?.title??`Pull request #${link.number}`}</a>
                    <p className="muted">{link.pull?.repository??link.url?.split('/').slice(3,5).join('/')} · #{link.number}</p>
                    <div className="development-badges"><span>{link.pull?.state??'Awaiting verification'}</span><span>{link.freshness==='verified'?'Recently verified':link.freshness}</span><span>{link.required?'Required':'Related'} · {link.relationship}</span></div>
                    {link.verifiedAt&&<p className="muted">Last verified <time dateTime={link.verifiedAt}>{new Date(link.verifiedAt).toLocaleString()}</time></p>}
                    {link.pull?.evidence&&<div className="development-evidence"><p>Checks: {link.pull.evidence.checks.state}, {link.pull.evidence.checks.count} observed{!link.pull.evidence.checks.complete?', coverage incomplete':''}</p><p>Reviews: {link.pull.evidence.reviews?`${link.pull.evidence.reviews.approved} approvals on this revision; ${link.pull.evidence.reviews.changesRequested} requesting changes; ${link.pull.evidence.reviews.outdated} outdated approvals${link.pull.evidence.reviews.complete?'':'; coverage incomplete'}`:'not verified'}</p><p>Evidence observed: {new Date(link.pull.evidence.evidenceAt).toLocaleString()}. Check GitHub for required branch rules.</p><p>Deployments: {link.pull.evidence.deploymentCoverage==='not_connected'?'not connected':link.pull.evidence.deploymentCoverage==='unavailable'?'unavailable':'exact merge-commit observations only; later releases and current availability are not inferred'}</p>{link.pull.evidence.deployments.map((d:{environment:string;state:string;observedAt:string},n:number)=><p key={n}>{d.environment}: {d.state}, {new Date(d.observedAt).toLocaleString()}</p>)}</div>}
                    {editable&&<Button variant="outline" disabled={saving} onClick={()=>void save(link.linkId,true)}>Remove link</Button>}
                </>}
            </article>)}</div>
            {data.gaps.length>0&&<ul className="muted">{data.gaps.map(gap=><li key={gap}>{gap}</li>)}</ul>}
        </>}
        {editable&&<form className="pact-form" onSubmit={e=>{e.preventDefault();void save(url);}}>
            <label>Pull request URL<input type="url" required value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://github.com/owner/repository/pull/123"/></label>
            <label>Relationship<select value={relationship} onChange={e=>setRelationship(e.target.value)}>{['implements','supports','fixes','reverts'].map(r=><option key={r}>{r}</option>)}</select></label>
            <label><input type="checkbox" checked={required} onChange={e=>setRequired(e.target.checked)}/>Required implementation</label>
            <Button variant="outline" disabled={saving}>{saving?'Saving…':'Link pull request'}</Button>
        </form>}
    </section>;
}
