"use client";
import { useEffect, useState } from 'react';
import { GitBranch, MoreHorizontal, RefreshCw, Unplug } from 'lucide-react';
import { useGithubActivity } from './useGithubActivity';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { CheckRow, ConfirmDialog, Field, Segmented, SettingsSection } from '@/components/settings/kit';
import { api, operationKey } from './api';
import { ListSkeleton } from './Loading';
type Connection={id:string;full_name:string;version:number;enabled:boolean;freshness:string;synced_at:string|null;history_complete:boolean;recent_complete:boolean};
type Connections={refreshing:boolean;configured:boolean;syncEnabled:boolean;data:Connection[]};
type PullPage={refreshing:boolean;data:{number:number;title:string;url:string;state:string;freshness:string;verifiedAt:string;tasks:{id:string;task_key:string;title:string;board_id:string}[]}[];hasMore:boolean;historyComplete:boolean;freshness:string};
const STATES=[{value:'all',label:'All'},{value:'open',label:'Open'},{value:'draft',label:'Draft'},{value:'merged',label:'Merged'},{value:'closed',label:'Closed'}] as const;
const PAGE=100;
const sentence=(value:string)=>value.charAt(0).toUpperCase()+value.slice(1);
/** Repositories belong to the project, so this lists them all. A boardId is passed only where the
 *  surrounding page is about one board, and then only to scope the tasks shown beside a pull request. */
export function RepositorySettings({boardId,admin=true}:{boardId?:string;admin?:boolean}){
    const [connections,setConnections]=useState<Connections>(),[error,setError]=useState(''),[repository,setRepository]=useState(''),[shared,setShared]=useState(false),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0),[selected,setSelected]=useState(''),[state,setState]=useState<(typeof STATES)[number]['value']>('all'),[offset,setOffset]=useState(0),[pulls,setPulls]=useState<PullPage>(),[poll,setPoll]=useState(0),[leaving,setLeaving]=useState<Connection|null>(null);
    useGithubActivity(Boolean(connections?.refreshing||pulls?.refreshing),setPoll);
    useEffect(()=>{let active=true;setError('');void api<Connections>('repositories.list',boardId?{boardId}:{}).then(r=>{if(active)setConnections(r);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[boardId,revision,poll]);
    useEffect(()=>{let active=true;if(selected)void api<PullPage>('pull_requests.list',{...(boardId?{boardId}:{}),repositoryId:selected,state,offset,limit:PAGE}).then(r=>{if(active)setPulls(r);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[boardId,selected,state,offset,poll,revision]);
    const run=async(operation:string,input:unknown)=>{setBusy(true);setError('');try{await api(operation,input);if(operation==='repositories.connect'){setRepository('');setShared(false);}if(operation==='repositories.disconnect'){setSelected('');setPulls(undefined);}setRevision(n=>n+1);}catch(e){setError(e instanceof Error?e.message:'That did not work. Try again.');}finally{setBusy(false);}};
    const ready=!!connections?.configured&&connections.syncEnabled;
    const list=connections&&<>
        {!connections.data.length&&<div className="empty-panel"><GitBranch/><strong>No repositories are connected</strong><p>{admin?'Connect one below and its pull requests show up on the tasks they work on.':'A task can still link to any pull request by its address.'}</p></div>}
        {!!connections.data.length&&<ul className="repo-list">{connections.data.map(r=><li key={r.id}>
            <span className="agent-mark"><GitBranch/></span>
            <div><strong>{r.full_name}</strong><small>{sentence(r.freshness)}{r.synced_at&&<>, last read {new Date(r.synced_at).toLocaleString('en-US',{dateStyle:'medium',timeStyle:'short'})}</>}</small>{!(r.history_complete&&r.recent_complete)&&<small>Older pull requests are still being read.</small>}</div>
            <Button size="sm" variant="outline" disabled={!r.enabled} aria-expanded={selected===r.id} onClick={()=>{if(selected!==r.id){setSelected(r.id);setPulls(undefined);}setOffset(0);}}>Browse pull requests</Button>
            {admin&&<DropdownMenu><DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={`Actions for ${r.full_name}`}><MoreHorizontal/></Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="row-menu"><DropdownMenuItem disabled={busy||!r.enabled} onSelect={()=>void run('repositories.refresh',{repositoryId:r.id})}><RefreshCw/>Read it again now</DropdownMenuItem><DropdownMenuItem className="is-danger" disabled={busy} onSelect={()=>setLeaving(r)}><Unplug/>Disconnect</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}
        </li>)}</ul>}
        {selected&&<section className="repo-pulls" aria-label="Repository pull requests"><header><h2>Pull requests</h2><Segmented name="pull-state" label="State" value={state} onChange={value=>{setState(value);setOffset(0);}} options={STATES}/></header>
            {!pulls?<ListSkeleton/>:<>{!pulls.historyComplete&&<p className="form-note">Older pull requests are still being read, so one missing here may still exist.</p>}{!pulls.data.length&&<p className="form-note">No pull requests in this view.</p>}
                <ul className="pull-list">{pulls.data.map(p=><li key={p.number}><a href={p.url} target="_blank" rel="noreferrer">#{p.number} {p.title}</a><span className="state-tag">{sentence(p.state)}</span>{p.tasks?.length?<ul>{p.tasks.map(t=><li key={t.id}><a href={`/tasks?boardId=${t.board_id??boardId??''}&taskId=${t.id}`}>{t.task_key}: {t.title}</a></li>)}</ul>:<small>No linked tasks</small>}</li>)}</ul>
                {(offset>0||pulls.hasMore)&&<div className="set-actions"><Button size="sm" variant="outline" disabled={!offset} onClick={()=>setOffset(n=>Math.max(0,n-PAGE))}>Previous</Button><Button size="sm" variant="outline" disabled={!pulls.hasMore} onClick={()=>setOffset(n=>n+PAGE)}>Next</Button></div>}</>}
        </section>}
    </>;
    return <div className="repository-settings">
        {error&&<p role="alert">{error} <Button size="sm" variant="outline" onClick={()=>setRevision(n=>n+1)}>Retry</Button></p>}
        {!connections&&!error&&<ListSkeleton rows={2}/>}
        {connections?.refreshing&&<p className="form-note" role="status">Refreshing GitHub information. Showing saved information while it updates.</p>}
        {connections&&(admin?<>
            {!ready&&<SettingsSection title="Set up a GitHub App" description="The App lets PACT read the repositories you pick. It cannot edit code, merge or deploy.">
                <ul className="check-list"><li className={connections.configured?'is-done':undefined}><strong>{connections.configured?'The App is configured':'The App is not configured'}</strong></li><li className={connections.syncEnabled?'is-done':undefined}><strong>{connections.syncEnabled?'Reading from GitHub is on':'Reading from GitHub is off'}</strong></li></ul>
                <ol className="how-to"><li>Create an App in <a href="https://github.com/settings/apps" target="_blank" rel="noreferrer">GitHub Developer settings</a> with read access to Metadata and Pull requests.</li><li>Send its webhooks to this instance&apos;s <code>/api/github</code> address, for pull requests and installation changes.</li><li>Install the App on the repositories you want, then give its App ID and private key to whoever runs this instance. Never put the key in a task, document or chat.</li><li>They set <code>GITHUB_APP_ID</code>, <code>GITHUB_APP_PRIVATE_KEY</code>, <code>GITHUB_WEBHOOK_SECRET</code> and <code>PACT_GITHUB_SYNC_ENABLED=true</code>, and schedule the repository worker.</li></ol>
            </SettingsSection>}
            <SettingsSection title="Repositories" description="A connected repository belongs to the whole project, so a task on any board can link to its pull requests.">
                {list}
                <form className="connect-form" onSubmit={e=>{e.preventDefault();void run('repositories.connect',{repository,shareMetadata:shared,idempotencyKey:operationKey()});}}>
                    <Field label="Connect a repository" hint={ready?undefined:'Finish the App setup first.'}><input required placeholder="owner/repository" disabled={!ready} value={repository} onChange={e=>setRepository(e.target.value)}/></Field>
                    <CheckRow required disabled={!ready} checked={shared} onChange={e=>setShared(e.target.checked)} label="Show its pull request titles to everyone here" hint="Everyone who can read this project sees them, and so do their agents."/>
                    <div className="set-actions"><Button disabled={busy||!ready||!repository.trim()||!shared}>Connect repository</Button></div>
                </form>
            </SettingsSection>
        </>:list)}
        <ConfirmDialog open={!!leaving} title={`Disconnect ${leaving?.full_name}?`} confirmLabel="Disconnect" busyLabel="Disconnecting..." onOpenChange={open=>{if(!open)setLeaving(null);}} onConfirm={async()=>{await run('repositories.disconnect',{repositoryId:leaving!.id,expectedVersion:leaving!.version,idempotencyKey:operationKey()});setLeaving(null);}}><p>Tasks linked to its pull requests stop showing their state. Nothing changes on GitHub.</p></ConfirmDialog>
    </div>;
}
