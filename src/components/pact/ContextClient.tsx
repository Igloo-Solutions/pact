"use client";
import { PageHeader } from "./PageHeader";
import { useSearchParams } from "next/navigation";
import { paramFlag, paramNumber, paramOne, useViewParams } from "@/lib/view-params";
import { ListSkeleton, LoadingStatus } from "./Loading";
import { useOperation } from "./useOperation";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { paletteSwatch } from "@/lib/board-colors";
import { ArrowLeft, ArrowDownUp, ChevronDown, CircleDot, LayoutGrid, MoreHorizontal, Rows3, RefreshCw, Search, Tag, X } from "lucide-react";
import { MarkdownDoc } from "@/components/MarkdownDoc";
import { Badge } from "@/components/ui/badge";
import { DocRow } from "./DocRow";
import { DocCard } from "./DocCard";
import { excerptFromMarkdown, withoutOwnTitle } from "@/lib/markdown-text";
import { classificationHint, classificationLabel, formatDate, proposalKindLabel, proposalStateLabel, revisionLabel } from "@/lib/labels";
import { useCallback,useEffect,useState,useMemo } from "react";
import { useWorkspace } from "./workspace-data";
import { api,operationKey,SaveError } from "./api";
import { changesFromText } from "@/lib/document-changes";
import { DocumentPreflightReview, useDocumentPreflight } from "./DocumentPreflight";
import { RenameDocument } from "./RenameDocument";

import { ChangePeople, ReviewCase } from "./ReviewCase";
type DocumentRef={recordId:string;slug:string;title:string;revision:number;category:string|null;archived?:boolean};
export { actorName, personName } from "./people";
export type { AgentRow, Change, Member, People, Proposal } from "./people";
import { actorName, personName, type Change, type Diff, type People, type Proposal } from "./people";
type Related={recordId:string;title:string;category:string|null;excerpt:string;termsMatched:number;termsTotal:number};
type Source={excerpt?:string;current_revision:number;id:string;revision:number;retired?:boolean;title:string;body:string;content_hash:string;created_at?:string;provenance:{originPath:string;conversionMethod:string};documents:DocumentRef[]};
type RecordDoc={excerpt?:string;applicability?:{scope:string|null;components:string[]};id:string;slug:string;title:string;category:string|null;revision:number;metadata_version:number;selected_revision:number;revision_created_at?:string|null;body:string|null;classification:string|null;conflicted:boolean;pending_review:number;archived_at?:string|null;archived_reason?:string|null;merged_into?:string|null;merged_into_title?:string|null;originals?:{sourceId:string;title:string;created_at:string;origin:string}[];metadata_history?:{id:string;actor:string;created_at:string;data:{before:{title:string};after:{title:string}}}[]};
type DuplicateMatch={sourceId:string;title:string;capturedAt:string;originPath:string;identical:boolean;documents:DocumentRef[]};
const UNCATEGORIZED="Uncategorized";
const PAGE=200;
/** The one label a reader needs: is this the wording to rely on, and is anything about to change it. */
function documentStatus(r:{classification:string|null;pending_review:number;selected_revision:number;revision:number}){
    if(r.pending_review>0&&r.selected_revision===r.revision)return "under review";
    return r.classification;
}
export function ContextClient({area,embedded=false}:{area:"sources"|"records"|"review"|"changes";embedded?:boolean}) {
    const routeParams=useSearchParams();
    const selectedId=routeParams.get("id");
    const [error,setError]=useState(""),{members,allAgents:agents,me}=useWorkspace();
    // The list a reader came from is part of the address too, so closing a document returns to it.
    const [,setParams]=useViewParams();
    const search=routeParams.get("q")??"", offset=paramNumber(routeParams,"from"), history=paramFlag(routeParams,"history"), showArchived=paramFlag(routeParams,"archived");
    const sort=paramOne(routeParams,"sort",["title","recent"] as const,"title");
    const setSearch=(value:string)=>setParams({q:value,from:null});
    const setOffset=(value:number)=>setParams({from:value||null});
    const setHistory=(value:boolean)=>setParams({history:value,from:null});
    const setShowArchived=(value:boolean)=>setParams({archived:value,from:null});
    const setSort=(value:"title"|"recent")=>setParams({sort:value==="title"?null:value,from:null});
    const people:People={members,agents};
    const [categories,setCategories]=useState<string[]>([]);
    const limit=area==="records"?PAGE:50;
    const {data:loadedItems,error:readError,loading,load}=useOperation<(Source|RecordDoc|Proposal|Change)[]>("context.read",{area,summary:!selectedId,search,offset,limit,...(selectedId?{}:{excerptLength:800}),id:selectedId??undefined,revision:routeParams.has("revision")?Number(routeParams.get("revision")):undefined,history:area==="sources"?false:history,...(area==="records"?{sort,archived:showArchived}:{})},search?250:0);
    const items=useMemo(()=>loadedItems??[],[loadedItems]);
    const readCategories=useCallback(()=>{if(area==="records"||area==="sources")void api<{category:string|null}[]>("context.categories").then(rows=>setCategories(rows.map(r=>r.category).filter((c):c is string=>!!c))).catch(()=>{});},[area]);
    useEffect(()=>readCategories(),[readCategories]);
    // Categories change only when something here is written, so a search or another page does not read them again.
    const reload=async()=>{await load();readCategories();};
    const act=async(operation:string,input:unknown)=>{try{await api(operation,input);await reload();}catch(e){setError(e instanceof Error?e.message:"Operation failed");}};
    const canEdit=me.role!=="reader";
    const backHref=area==="records"?"/knowledge":area==="sources"?"/sources":"/decisions";
    const backLabel=area==="records"?"All documents":area==="sources"?"All sources":"All changes";
    const heading=area==="records"?"Wiki":area==="review"?"Pending review":area==="sources"?"Sources":"Applied";
    const intro=area==="records"?"The current agreed wording of each project document, organized by topic. Open a document to read it, see its earlier versions and where it came from.":area==="sources"?"The originals: files, transcripts and notes exactly as they were captured. A source never changes. Once it becomes a document, updates happen on the document.":area==="review"?"Proposed wording waiting for agreement. Compare the current and proposed text before recording a decision.":"Changes that have been agreed and applied, newest first.";
    // While a selected item loads, the previous list is still in state; never render that list as full pages.
    const visible=selectedId?items.filter(item=>(item as {id:string}).id===selectedId):items;
    const Wrapper=embedded?"div":"main";
    return <Wrapper className={embedded?"context-area":"pact-page"}>{selectedId?<a className="back-link" href={backHref}><ArrowLeft size={15} aria-hidden="true" />{backLabel}</a>:!embedded&&<PageHeader title={heading} lede={intro} />}<p role="alert">{error||readError}</p>{readError&&<Button variant="outline" onClick={()=>void load()}>Retry</Button>}{loading&&loadedItems&&<LoadingStatus label="Updating..."/>}{!selectedId&&area!=="records"&&<div className="board-toolbar-row"><label className="board-search"><Search size={14} aria-hidden="true" /><input type="search" aria-label="Search" placeholder={area==="review"?"Search pending changes":area==="sources"?"Search sources":area==="changes"?"Search applied changes":"Search documents"} value={search} onChange={e=>{setSearch(e.target.value);setOffset(0);}}/></label><Button variant="outline" size="sm" onClick={()=>void load()} aria-label="Refresh" title="Refresh"><RefreshCw size={14} /></Button>{area==="review"&&<label className="board-inline"><input type="checkbox" checked={history} onChange={e=>{setHistory(e.target.checked);setOffset(0);}}/>Include closed cases</label>}</div>}
        {area==="sources"&&!selectedId&&canEdit&&<CaptureForm categories={categories} onDone={reload}/>}
        {!loading&&!readError&&visible.length===0&&area!=="records"&&<p className="empty-state">{area==="sources"?search?<>No sources match. <button type="button" className="link-button" onClick={()=>setSearch("")}>Clear the search</button></>:offset>0?<>There are no sources this far back. <button type="button" className="link-button" onClick={()=>setOffset(0)}>Go to the newest</button></>:`Nothing has been captured yet.${canEdit?" Capture the first source above.":""}`:area==="review"?"Nothing is waiting for review.":"No approved changes have been applied yet."}</p>}
        {loading&&!loadedItems&&(area!=="records"||selectedId)&&<ListSkeleton detail={!!selectedId}/>}
        {area==="records"&&!selectedId?<DocumentGroups failed={!!readError} loading={loading&&!loadedItems} records={items as RecordDoc[]} searching={!!search} search={search} setSearch={value=>{setSearch(value);setOffset(0);}} sort={sort} setSort={setSort} history={history} setHistory={value=>{setHistory(value);setOffset(0);}} showArchived={showArchived} setShowArchived={value=>{setShowArchived(value);setOffset(0);}} reload={()=>void load()}/>:(()=>{const listMode=!selectedId&&(area==="sources"||area==="review");const rendered=visible.map(item=>{
            if(area==="sources"){const s=item as Source;if(!selectedId)return <DocRow key={`${s.id}:${s.revision}`} href={`/sources?id=${s.id}`} title={s.title} badge="Source" badgeHint={classificationHint("evidence")} meta={[s.created_at?`Captured ${formatDate(s.created_at)}`:null]} excerpt={`From ${s.provenance.originPath}. ${excerptFromMarkdown(s.excerpt??s.body,140)}`} links={s.documents.length?s.documents.map(d=>({href:`/knowledge?id=${d.recordId}`,label:`${d.archived?"Archived document":"Informs"}: ${d.title}`})):undefined} notice={s.documents.length?undefined:<p className="doc-row-note">Source only</p>}/>;return <SourceDocument key={`${s.id}:${s.revision}`} source={s} canEdit={canEdit} categories={categories} act={act}/>;}
            if(area==="records"){const r=item as RecordDoc;return <RecordDocument key={r.id} record={r} canEdit={canEdit} categories={categories} act={act} reload={reload} people={people}/>;}
            if(area==="changes"){const c=item as Change;return <article className="review-case" key={c.id}><div className="record-metadata"><Badge variant="outline">Approved</Badge><span>Version {c.revision} applied {formatDate(c.created_at,true)}</span>{c.evidence?.approvers?.length?<span>Agreed by {c.evidence.approvers.map(id=>personName(people,id)).join(", ")}</span>:null}</div><h2><a href={`/knowledge?id=${c.record_id}&revision=${c.revision}`}>{c.title}</a></h2><a href={`/knowledge?id=${c.record_id}&revision=${c.revision}`}>Read the approved wording</a>{canEdit&&<QueueDecisionTask change={c}/>}<details><summary>Technical reference</summary><p>Decision receipt <code>{c.id}</code></p></details></article>;}
            const p=item as Proposal;if(!selectedId){const onRevision=(v:Proposal["votes"][number])=>v.revision===p.revision&&v.policy_revision===p.policy_revision&&v.base_revision===p.base_revision;const awaiting=p.approvers.filter(user=>!p.votes.some(v=>v.user_id===user&&onRevision(v)&&v.decision==="approve")).length;const objections=p.votes.filter(v=>onRevision(v)&&v.decision==="object").length;return <DocRow key={p.id} href={`/decisions?id=${p.id}`} title={p.title} badge={proposalStateLabel(p.state)} meta={[p.provenance?"Uploaded update":proposalKindLabel(p.kind),`Wording version ${p.revision}`,p.review_on?`Review ${formatDate(p.review_on)}`:null]} excerpt={`${p.rationale?`${p.rationale} `:""}${p.provenance?`From ${p.provenance.originPath}. `:""}Next: ${p.next_action}. ${p.state==="applied"?"Applied.":p.approvers.length===0?"Waiting for an administrator to name the deciders.":awaiting===0?"All required approvals recorded.":`${awaiting} of ${p.approvers.length} approvals outstanding.`}`} notice={<>{objections>0&&<p role="alert" className="doc-row-alert">{objections} objection{objections===1?"":"s"} on this revision</p>}<ChangePeople proposal={p} people={people}/></>}/>;}return <ReviewCase key={p.id} proposal={p} members={members} people={people} me={me} act={act} reload={load}/>;
        });return listMode&&rendered.length?<ol className="doc-list">{rendered}</ol>:rendered;})()}{!selectedId&&(offset>0||items.length>=limit)&&<div className="board-toolbar"><Button variant="outline" disabled={offset===0} onClick={()=>setOffset(Math.max(0,offset-limit))}>Previous</Button><span>Results {offset+1}–{offset+items.length}</span><Button variant="outline" disabled={items.length<limit} onClick={()=>setOffset(offset+limit)}>Next</Button></div>}</Wrapper>;
}

/** One toolbar filter: the same dropdown the task board uses, ticked values and a count. */
function ChoiceFilter({label,icon,options,selected,onChange}:{label:string;icon:React.ReactNode;options:{id:string;label:string;count:number;swatch?:string}[];selected:string[];onChange:(values:string[])=>void}) {
    if(!options.length)return null;
    return <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" className={selected.length?"is-active":undefined}>{icon}{label}{selected.length?<span className="filter-count">{selected.length}</span>:null}<ChevronDown size={14} className="opacity-60" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent className="min-w-56">
            <DropdownMenuLabel>{label}</DropdownMenuLabel>
            {options.map(o=><DropdownMenuCheckboxItem key={o.id} checked={selected.includes(o.id)} onSelect={e=>e.preventDefault()} onCheckedChange={on=>onChange(on?[...selected,o.id]:selected.filter(v=>v!==o.id))}>{o.swatch&&<span className="filter-swatch" style={{background:o.swatch}} aria-hidden="true" />}{o.label}<span className="muted"> {o.count}</span></DropdownMenuCheckboxItem>)}
            {selected.length>0&&<><DropdownMenuSeparator /><DropdownMenuItem onSelect={()=>onChange([])}><X size={14} />Clear {label.toLowerCase()}</DropdownMenuItem></>}
        </DropdownMenuContent>
    </DropdownMenu>;
}

/** The wiki view: the task board's toolbar, then documents grouped under their reading category. */
function DocumentGroups({records:all,searching,search,setSearch,sort,setSort,history,setHistory,showArchived,setShowArchived,reload,loading,failed}:{
    records:RecordDoc[];searching:boolean;search:string;setSearch:(value:string)=>void;sort:"title"|"recent";setSort:(value:"title"|"recent")=>void;
    history:boolean;setHistory:(value:boolean)=>void;showArchived:boolean;setShowArchived:(value:boolean)=>void;reload:()=>void;loading?:boolean;failed?:boolean;
}) {
    const [params,setParams]=useViewParams();
    // Tiles are the reading default; the row list stays for anyone scanning a long category.
    const view=paramOne(params,"view",["cards","list"] as const,"cards");
    const chosen=(name:string)=>(params.get(name)??"").split(",").map(v=>v.trim()).filter(Boolean);
    const chosenCategories=chosen("category"), chosenStatuses=chosen("status");
    const setChosen=(name:string,values:string[])=>setParams({[name]:values.length?values.join(","):null});
    const setView=(value:"cards"|"list")=>setParams({view:value==="cards"?null:value});
    const [collapsed,setCollapsed]=useState<Set<string>>(new Set());
    const statusOf=(r:RecordDoc)=>r.archived_at?"archived":documentStatus(r)??"unclassified";
    const categoryOf=(r:RecordDoc)=>r.category??UNCATEGORIZED;
    const statusLabel=(value:string)=>value==="archived"?"Archived":classificationLabel(value);
    const byName=(a:string,b:string)=>a===UNCATEGORIZED?1:b===UNCATEGORIZED?-1:a.localeCompare(b);
    const allCategories=[...new Set(all.map(categoryOf))].sort(byName);
    const allStatuses=[...new Set(all.map(statusOf))].sort();
    const records=all.filter(r=>(!chosenCategories.length||chosenCategories.includes(categoryOf(r)))&&(!chosenStatuses.length||chosenStatuses.includes(statusOf(r))));
    const groups=new Map<string,RecordDoc[]>();
    for(const r of records){const key=categoryOf(r);groups.set(key,[...(groups.get(key)??[]),r]);}
    const names=[...groups.keys()].sort(byName);
    const toggle=(name:string,open:boolean)=>setCollapsed(current=>{const next=new Set(current);if(open)next.delete(name);else next.add(name);return next;});
    // Everything narrowing the list is shown as a removable chip, exactly as on the board.
    const chips:{key:string;label:string;clear:()=>void}[]=[
        ...chosenCategories.map(value=>({key:`category:${value}`,label:`Category: ${value}`,clear:()=>setChosen("category",chosenCategories.filter(v=>v!==value))})),
        ...chosenStatuses.map(value=>({key:`status:${value}`,label:`Status: ${statusLabel(value)}`,clear:()=>setChosen("status",chosenStatuses.filter(v=>v!==value))})),
    ];
    if(search)chips.push({key:"search",label:`Search: ${search}`,clear:()=>setSearch("")});
    if(history)chips.push({key:"history",label:"Earlier versions shown",clear:()=>setHistory(false)});
    if(showArchived)chips.push({key:"archived",label:"Archived included",clear:()=>setShowArchived(false)});
    // One description of a document, rendered either as a tile or as a row.
    const describe=(r:RecordDoc)=>{const state=r.archived_at?"archived":documentStatus(r);return {
        key:`${r.id}:${r.selected_revision}`,
        href:`/knowledge?id=${r.id}${r.selected_revision&&r.selected_revision!==r.revision?`&revision=${r.selected_revision}`:""}`,
        title:r.title,
        badge:state==="archived"?"Archived":classificationLabel(state),
        badgeHint:state==="archived"?(r.archived_reason??"Archived"):classificationHint(state),
        current:r.selected_revision===r.revision&&!r.archived_at,
        meta:[revisionLabel(r.selected_revision,r.revision),r.revision_created_at?formatDate(r.revision_created_at):null],
        excerpt:excerptFromMarkdown(r.excerpt??r.body,160,r.title)||"Awaiting a reviewed baseline.",
        conflicted:r.conflicted,
    };};
    return <div className="doc-groups">
        <section className="board-tools" aria-label="Wiki tools">
            <div className="board-toolbar-row">
                <label className="board-search"><Search size={14} aria-hidden="true" /><input type="search" aria-label="Search documents" placeholder="Search documents" value={search} onChange={e=>setSearch(e.target.value)}/></label>
                <ChoiceFilter label="Category" icon={<Tag size={14} />} selected={chosenCategories} onChange={values=>setChosen("category",values)}
                    options={allCategories.map(name=>({id:name,label:name,count:all.filter(r=>categoryOf(r)===name).length,swatch:paletteSwatch(name).bg}))}/>
                <ChoiceFilter label="Status" icon={<CircleDot size={14} />} selected={chosenStatuses} onChange={values=>setChosen("status",values)}
                    options={allStatuses.map(value=>({id:value,label:statusLabel(value),count:all.filter(r=>statusOf(r)===value).length}))}/>
                <span className="board-toolbar-spacer" />
                <Select value={sort} onValueChange={value=>setSort(value as "title"|"recent")}>
                    <SelectTrigger aria-label="Sort documents" size="sm"><ArrowDownUp size={14} /><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="title">Name</SelectItem><SelectItem value="recent">Recently updated</SelectItem></SelectContent>
                </Select>
                <Button variant="outline" size="sm" aria-label="Tiles" title="Tiles" className={view==="cards"?"is-active":undefined} onClick={()=>setView("cards")}><LayoutGrid size={15} /></Button>
                <Button variant="outline" size="sm" aria-label="List" title="List" className={view==="list"?"is-active":undefined} onClick={()=>setView("list")}><Rows3 size={15} /></Button>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="outline" size="sm" aria-label="More actions" title="More actions"><MoreHorizontal size={15} /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuLabel>Show</DropdownMenuLabel>
                        <DropdownMenuCheckboxItem checked={history} onSelect={e=>e.preventDefault()} onCheckedChange={setHistory}>Earlier versions</DropdownMenuCheckboxItem>
                        <DropdownMenuCheckboxItem checked={showArchived} onSelect={e=>e.preventDefault()} onCheckedChange={setShowArchived}>Archived documents</DropdownMenuCheckboxItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={()=>setCollapsed(new Set())}>Expand all categories</DropdownMenuItem>
                        <DropdownMenuItem onSelect={()=>setCollapsed(new Set(names))}>Collapse all categories</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={()=>reload()}><RefreshCw size={14} />Reload</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            {chips.length>0&&<div className="filter-chips" aria-label="Active filters">
                {chips.map(chip=><span key={chip.key} className="filter-chip">{chip.label}<button type="button" aria-label={`Remove ${chip.label}`} onClick={chip.clear}><X size={12} /></button></span>)}
                <Button variant="ghost" size="sm" onClick={()=>{setChosen("category",[]);setChosen("status",[]);setSearch("");setHistory(false);setShowArchived(false);}}>Clear all</Button>
            </div>}
        </section>
        {loading&&<ListSkeleton cards={view==="cards"} rows={6}/>}
        {!loading&&!failed&&!all.length&&<p className="empty-state">{search?"No documents match.":"No documents yet. Capture a source to begin."}</p>}
        {!!all.length&&!records.length&&<p className="empty-state">No documents match these filters.</p>}
        {names.map(name=><details className="doc-group" key={name} open={searching||!collapsed.has(name)} onToggle={e=>{if(!searching)toggle(name,e.currentTarget.open);}}><summary><h2 id={`category-${slugify(name)}`}><span className="doc-group-swatch" style={{background:paletteSwatch(name).bg}} aria-hidden="true" />{name}<span>{groups.get(name)!.length}</span></h2></summary>
            {view==="cards"
                ?<ul className="doc-cards">{groups.get(name)!.map(r=>{const d=describe(r);return <DocCard key={d.key} href={d.href} title={d.title} badge={d.badge} badgeHint={d.badgeHint} current={d.current} meta={d.meta} excerpt={d.excerpt} alert={d.conflicted?"Unresolved conflict":undefined}/>;})}</ul>
                :<ol className="doc-list">{groups.get(name)!.map(r=>{const d=describe(r);return <DocRow key={d.key} href={d.href} title={d.title} badge={d.badge} badgeHint={d.badgeHint} current={d.current} meta={d.meta} excerpt={d.excerpt} notice={d.conflicted?<p role="alert" className="doc-row-alert">Unresolved conflict</p>:undefined}/>;})}</ol>}
        </details>)}</div>;
}
const slugify=(value:string)=>value.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");

/** One document: current wording first, then where it came from, how to update it, and its history. */
function RecordDocument({record:r,canEdit,categories,act,reload,people}:{record:RecordDoc;canEdit:boolean;categories:string[];act:(op:string,input:unknown)=>Promise<void>;reload:()=>Promise<void>;people:People}) {
    const status=documentStatus(r);
    return <article className="review-case knowledge-document"><div className="record-metadata"><Badge variant="outline" title={classificationHint(status)}>{classificationLabel(status)}</Badge><span>{revisionLabel(r.selected_revision,r.revision)}</span>{r.revision_created_at&&<span>{r.classification==="approved"?"Approved":"Recorded"} {formatDate(r.revision_created_at)}</span>}{r.category&&<span>{r.category}</span>}</div><h1>{r.title}</h1>
        {r.selected_revision>0&&r.selected_revision!==r.revision&&<p role="status" className="version-notice">You are reading earlier version {r.selected_revision}, kept for history. <a href={`/knowledge?id=${r.id}`}>Read the current version {r.revision}</a>.</p>}
        {r.archived_at&&<p role="status" className="version-notice archived-notice">This document is archived and no longer part of the wiki. {r.archived_reason} {r.merged_into&&<a href={`/knowledge?id=${r.merged_into}`}>Read {r.merged_into_title??"the document that replaced it"}</a>}</p>}
        {r.pending_review>0&&<p role="status" className="version-notice">{r.pending_review===1?"A change to this document is":`${r.pending_review} changes to this document are`} waiting to be decided. <a href="/decisions">Open the decisions</a>.</p>}
        {r.selected_revision>0&&r.applicability&&(r.applicability.scope||r.applicability.components?.length>0)&&<p className="document-scope">Applies to: {r.applicability.scope??"all scopes"}{r.applicability.components?.length?`. Components: ${r.applicability.components.join(", ")}`:""}</p>}
        {r.conflicted&&<p role="alert">An unresolved conflict affects this document. Two positions are recorded and no resolution has been agreed.</p>}
        <div className="context-body"><MarkdownDoc markdown={r.body?withoutOwnTitle(r.body,r.title):"No approved wording exists yet."}/></div>
        <nav className="record-document-footer" aria-label="Document actions">{r.selected_revision>0&&<><a href={`/explore?kind=record&id=${r.id}&revision=${r.selected_revision}`}>Relationships and impact</a><a href={`/learn?kind=record&id=${r.id}&revision=${r.selected_revision}`}>Guided walkthrough</a></>}<a href="/decisions">Propose a change</a></nav>
        {r.originals&&r.originals.length>0&&<section className="document-origins"><h2>Original sources</h2><p>What this document was built from. The originals never change, and the document carries the versions.</p><ul>{r.originals.map(o=><li key={o.sourceId}><a href={`/sources?id=${o.sourceId}`}>{o.title}</a><span>Captured {formatDate(o.created_at)} from {o.origin}</span></li>)}</ul></section>}
        {(canEdit||!!r.metadata_history?.length)&&<section className="doc-manage" aria-label="Manage this document">
        {canEdit&&!r.archived_at&&r.selected_revision>0&&r.selected_revision===r.revision&&<UpdateDocumentForm record={r}/>}
        {canEdit&&<RenameDocument record={r} reload={reload}/>}
        {!!r.metadata_history?.length&&<details className="document-update"><summary>Title history</summary><ul>{r.metadata_history.map(entry=><li key={entry.id}>{entry.data.before.title} → {entry.data.after.title}. Changed by {actorName(people,entry.actor)} on {formatDate(entry.created_at,true)}.</li>)}</ul></details>}
        {canEdit&&!r.archived_at&&<CategoryForm record={r} categories={categories} act={act}/>}
        {canEdit&&<ArchiveForm record={r} act={act}/>}
        </section>}
        <RevisionHistory area="records" id={r.id} selected={r.selected_revision} open/><details className="technical-reference"><summary>Technical reference</summary><code>{r.id}</code></details></article>;
}

/** Edit the seeded master, then review checked line changes before proposing its next revision. */
function UpdateDocumentForm({record:r}:{record:RecordDoc}) {
    const [body,setBody]=useState(r.body??""),[origin,setOrigin]=useState(""),[rationale,setRationale]=useState(""),[removalReason,setRemovalReason]=useState(""),[message,setMessage]=useState<React.ReactNode>(""),[busy,setBusy]=useState(false);
    const changes=changesFromText(r.body??"",body);
    const review=useDocumentPreflight({documentMode:"amend",recordId:r.id,baseRevision:r.revision,changes,...(removalReason.trim()?{removalReason}: {})});
    const submit=async(e:React.FormEvent)=>{e.preventDefault();if(!review.current||!review.result?.allowed)return;setBusy(true);setMessage("");try{const proposal=await api<{id:string;diff:Diff}>("context.update",{recordId:r.id,expectedRevision:r.revision,changes,rationale,...(removalReason.trim()?{removalReason}: {}),provenance:{originPath:origin,type:"document",conversionMethod:"Checked line edits to the master"},idempotencyKey:operationKey()});setMessage(<>Sent for a decision: {proposal.diff.linesAdded} lines added, {proposal.diff.linesRemoved} removed. <a href={`/decisions?id=${proposal.id}`}>Open the decision</a>.</>);}catch(err){setMessage(err instanceof Error?err.message:"Update failed");}finally{setBusy(false);}};
    return <details className="document-update"><summary>Update this document</summary><form className="pact-form" onSubmit={submit}><p>Edit {r.title} at baseline revision {r.revision}. Only the changed lines go to review; its other text stays in the master.</p><label>Where the update came from<input required value={origin} onChange={e=>setOrigin(e.target.value)} placeholder="File name, email, meeting or link"/></label><label>Why this update<textarea required rows={3} value={rationale} onChange={e=>setRationale(e.target.value)} placeholder="What changed in the material and why the document should follow it"/></label><label>Edit the master document<textarea required rows={16} value={body} onChange={e=>setBody(e.target.value)}/></label><DocumentPreflightReview review={review} baseline={r.body??""} removalReason={removalReason} onRemovalReason={setRemovalReason}/><Button variant="outline" disabled={busy||!review.current||!review.result?.allowed}>Send to review</Button><p role="status">{message}</p></form></details>;
}

/** Archiving hides a document from the wiki without deleting any version. Used when its content moved elsewhere or it never needed to be a document. */
function ArchiveForm({record:r,act}:{record:RecordDoc;act:(op:string,input:unknown)=>Promise<void>}) {
    const [reason,setReason]=useState(""),[mergedInto,setMergedInto]=useState("");
    if(r.archived_at)return <form className="pact-form category-form" onSubmit={async e=>{e.preventDefault();await act("context.archive",{recordId:r.id,expectedMetadataVersion:r.metadata_version,archived:false,reason:"Restored to the wiki",idempotencyKey:operationKey()});}}><Button variant="outline" size="sm">Restore this document to the wiki</Button></form>;
    return <details className="document-update"><summary>Archive this document</summary><form className="pact-form" onSubmit={async e=>{e.preventDefault();await act("context.archive",{recordId:r.id,expectedMetadataVersion:r.metadata_version,reason,mergedInto:mergedInto.trim()||null,idempotencyKey:operationKey()});}}><p>Archive a document when its information now lives in another document, or when it should only ever have been a source. Nothing is deleted: every version and its sources stay readable by link.</p><label>Reason shown to readers<input required value={reason} onChange={e=>setReason(e.target.value)} placeholder="For example: merged into Brand guidelines"/></label><label>Replacement document ID, if its content moved<input value={mergedInto} onChange={e=>setMergedInto(e.target.value)} placeholder="Optional"/></label><Button variant="outline">Archive</Button></form></details>;
}

/** Reading organization only. Any editor can regroup a document; approval is untouched. */
function CategoryForm({record:r,categories,act}:{record:RecordDoc;categories:string[];act:(op:string,input:unknown)=>Promise<void>}) {
    const [value,setValue]=useState(r.category??"");
    useEffect(()=>{setValue(r.category??"");},[r.category]);
    return <details className="document-update"><summary>Change the category</summary><form className="pact-form category-form" onSubmit={async e=>{e.preventDefault();await act("context.organize",{recordId:r.id,expectedMetadataVersion:r.metadata_version,category:value.trim()||null,idempotencyKey:operationKey()});}}><label>Category<input list="document-categories" value={value} onChange={e=>setValue(e.target.value)} placeholder="Choose or type a new category"/></label><datalist id="document-categories">{categories.map(c=><option key={c} value={c}/>)}</datalist><Button variant="outline" size="sm" disabled={(r.category??"")===value.trim()}>Save category</Button></form></details>;
}

/** One frozen original. It can become a document once; after that it is only a reference. */
function SourceDocument({source:s,canEdit,categories,act}:{source:Source;canEdit:boolean;categories:string[];act:(op:string,input:unknown)=>Promise<void>}) {
    const [category,setCategory]=useState("");
    const [newDocumentReason,setNewDocumentReason]=useState("");
    const [comparedRecords,setComparedRecords]=useState<{recordId:string;revision:number}[]>([]);
    const review=useDocumentPreflight({documentMode:"new",baseRevision:0,title:s.title,body:s.body,newDocumentReason:newDocumentReason.trim()||undefined,comparedRecords});
    return <article className="review-case knowledge-document"><div className="record-metadata"><Badge variant="outline" title={classificationHint("evidence")}>Source</Badge>{s.created_at&&<span>Captured {formatDate(s.created_at)}</span>}</div><h1>{s.title}</h1>
        {s.revision>1?<p role="status" className="version-notice">This is a retained earlier upload kept for history. <a href={`/sources?id=${s.id}`}>Read the original</a>; current wording lives in the document.</p>:<p role="status" className="version-notice">This is the original as captured. Sources never change. {s.documents.length?"Updates and versions live in the documents it informs.":"It can stay a source only, inform changes to existing documents, or become a document of its own."}</p>}
        <p className="document-scope">From: {s.provenance.originPath}</p>
        <section className="document-origins"><h2>Documents this source informs</h2>{s.documents.length?<ul>{s.documents.map(d=><li key={d.recordId}><a href={`/knowledge?id=${d.recordId}`}>{d.title}</a><span>{d.archived?"Archived":d.revision?`Version ${d.revision}`:"Awaiting first version"}{d.category?`, ${d.category}`:""}</span></li>)}</ul>:canEdit?<form className="pact-form category-form" onSubmit={async e=>{e.preventDefault();if(!review.current||!review.result?.allowed)return;await act("context.promote",{sourceId:s.id,category:category.trim()||undefined,newDocumentReason,comparedRecords,idempotencyKey:operationKey()});}}><p>No document cites this source yet. Most sources, such as meetings, calls and status notes, should stay sources and inform changes to existing documents. Create a document only when nothing in the wiki should own this content.</p><label>Category<input list="document-categories" value={category} onChange={e=>setCategory(e.target.value)} placeholder="Optional"/></label><datalist id="document-categories">{categories.map(c=><option key={c} value={c}/>)}</datalist><label>Why this is a distinct subject<textarea required rows={3} value={newDocumentReason} onChange={e=>setNewDocumentReason(e.target.value)}/></label><DocumentPreflightReview review={review} baseline={null} comparedRecords={comparedRecords} onCompare={(recordId,revision,checked,reference)=>setComparedRecords(previous=>[...previous.filter(ref=>ref.recordId!==recordId),...(checked?[reference??{recordId,revision}]:[])])}/><Button variant="outline" size="sm" disabled={!review.current||!review.result?.allowed}>Create document from this source</Button></form>:<p>No document has been created from this source yet.</p>}</section>
        <div className="context-body"><MarkdownDoc markdown={withoutOwnTitle(s.body,s.title)}/></div>
        <details className="technical-reference"><summary>Provenance and technical reference</summary><p>{s.provenance.conversionMethod}</p><p>Content hash <code>{s.content_hash}</code></p><p>Source reference <code>{s.id}</code></p></details></article>;
}

/** Capturing a source. If the material already exists, the person decides: update its document or keep a separate source. */
function CaptureForm({categories,onDone}:{categories:string[];onDone:()=>Promise<void>}) {
    const [title,setTitle]=useState(""),[body,setBody]=useState(""),[origin,setOrigin]=useState(""),[category,setCategory]=useState(""),[createDocument,setCreateDocument]=useState(false);
    const [newDocumentReason,setNewDocumentReason]=useState("");
    const [comparedRecords,setComparedRecords]=useState<{recordId:string;revision:number}[]>([]);
    const review=useDocumentPreflight({documentMode:"new",baseRevision:0,title,body,newDocumentReason:newDocumentReason.trim()||undefined,comparedRecords});
    const [related,setRelated]=useState<{sourceId:string;items:Related[]}|null>(null),[checked,setChecked]=useState<Related[]|null>(null);
    const check=async()=>{if(!title||!body)return;try{const result=await api<{related:Related[]}>("context.intake",{title,body,originPath:origin||undefined});setChecked(result.related);}catch{setChecked(null);}};
    const [duplicates,setDuplicates]=useState<DuplicateMatch[]|null>(null),[message,setMessage]=useState<React.ReactNode>(""),[busy,setBusy]=useState(false);
    const provenance={originPath:origin,type:"document",conversionMethod:"User-supplied text; original bytes not retained"};
    const reset=()=>{setTitle("");setBody("");setOrigin("");setCategory("");setDuplicates(null);};
    const capture=async(duplicate:"check"|"new-source")=>{if(createDocument&&(!review.current||!review.result?.allowed))return;setBusy(true);setMessage("");try{const result=await api<{id:string;related:Related[];document?:{id:string;title:string}}>("context.capture",{title,body,provenance,category:category.trim()||undefined,createDocument,...(createDocument?{newDocumentReason,comparedRecords}:{}),duplicate,idempotencyKey:operationKey()});setMessage(result.document?<>Captured. <a href={`/knowledge?id=${result.document.id}`}>Open the new document</a>.</>:<>Captured as a source. <a href={`/sources?id=${result.id}`}>Open it</a>.</>);setRelated(result.related.length?{sourceId:result.id,items:result.related}:null);setChecked(null);reset();await onDone();}catch(err){if(err instanceof SaveError&&err.code==="DUPLICATE_SOURCE"){setDuplicates((err.details as {matches:DuplicateMatch[]}).matches);}else setMessage(err instanceof Error?err.message:"Capture failed");}finally{setBusy(false);}};
    const updateDocument=(d:DocumentRef)=>{setMessage(<>Amend the existing master <a href={`/knowledge?id=${d.recordId}`}>{d.title}</a> using its document editor. Review the changed lines before sending it for a decision.</>);};
    return <details className="capture-source"><summary>Capture a source</summary><form className="pact-form" onSubmit={e=>{e.preventDefault();void capture("check");}}><p>Paste the full text of a file, transcript or note. It is stored once, exactly as given, and never edited. Check what the wiki already covers before deciding whether this needs a document of its own.</p><label>Title<input value={title} required onChange={e=>setTitle(e.target.value)}/></label><label>Origin or meeting reference<input value={origin} required onChange={e=>setOrigin(e.target.value)}/></label><label>Full source text<textarea rows={12} value={body} required onChange={e=>setBody(e.target.value)}/></label><Button type="button" variant="outline" size="sm" onClick={()=>void check()} disabled={!title||!body}>Check what the wiki already covers</Button>{checked&&<RelatedList items={checked} empty="Nothing in the wiki overlaps with this text."/>}<fieldset><legend>What should this become?</legend><label><input type="radio" name="capture-kind" checked={!createDocument} onChange={()=>setCreateDocument(false)}/>Source only. It informs changes to existing documents. Use this for meetings, calls, chats and status notes.</label><label><input type="radio" name="capture-kind" checked={createDocument} onChange={()=>setCreateDocument(true)}/>A new document. Nothing in the wiki should own this content.</label></fieldset>{createDocument&&<><label>Category<input list="capture-categories" value={category} onChange={e=>setCategory(e.target.value)} placeholder="Optional"/></label><datalist id="capture-categories">{categories.map(c=><option key={c} value={c}/>)}</datalist></>}{createDocument&&<><label>Why this is a distinct subject<textarea required rows={3} value={newDocumentReason} onChange={e=>setNewDocumentReason(e.target.value)}/></label><DocumentPreflightReview review={review} baseline={null} comparedRecords={comparedRecords} onCompare={(recordId,revision,checked,reference)=>setComparedRecords(previous=>[...previous.filter(ref=>ref.recordId!==recordId),...(checked?[reference??{recordId,revision}]:[])])}/></>}<Button variant="outline" disabled={busy||createDocument&&(!review.current||!review.result?.allowed)}>Capture</Button><p role="status">{message}</p>{related&&<div className="duplicate-prompt"><h3>Documents this source may need to update</h3><p>These documents cover the same ground. Open each one, compare, and use Update this document or propose a change citing <a href={`/sources?id=${related.sourceId}`}>the new source</a>.</p><RelatedList items={related.items} empty=""/></div>}</form>
        {duplicates&&<div className="duplicate-prompt" role="alertdialog" aria-label="This material may already exist"><h3>This looks like material PACT already holds</h3><p>Sources never change. If this is a newer version, update the document instead so the differences go to review. Save a separate source only if it is genuinely different material.</p><ul>{duplicates.map(m=><li key={m.sourceId}><strong>{m.title}</strong><span> · captured {formatDate(m.capturedAt)} · from {m.originPath}{m.identical?" · identical text":""}</span>{m.documents.length?<ul>{m.documents.map(d=><li key={d.recordId}>{d.title}{d.revision?` (version ${d.revision})`:""} <Button variant="outline" size="sm" disabled={busy||m.identical||!d.revision} onClick={()=>void updateDocument(d)}>Update this document</Button></li>)}</ul>:<p>No document has been created from that source yet. <a href={`/sources?id=${m.sourceId}`}>Open it</a> to create one, or save this as a separate source.</p>}</li>)}</ul><div className="board-toolbar"><Button variant="outline" disabled={busy} onClick={()=>void capture("new-source")}>Save as a separate source</Button><Button variant="outline" disabled={busy} onClick={()=>setDuplicates(null)}>Cancel</Button></div></div>}</details>;
}

function RelatedList({items,empty}:{items:Related[];empty:string}) {
    if(!items.length)return empty?<p className="doc-row-note">{empty}</p>:null;
    return <ul className="related-list">{items.map(item=><li key={item.recordId}><a href={`/knowledge?id=${item.recordId}`} target="_blank" rel="noreferrer">{item.title}</a><span> · {item.category??UNCATEGORIZED} · shares {item.termsMatched} of {item.termsTotal} key terms</span><p>{excerptFromMarkdown(item.excerpt,220)}</p></li>)}</ul>;
}

import { QueueDecisionTask } from "./QueueDecisionTask";
export { QueueDecisionTask };

/** Every version of a document is kept. Sources have no versions: they are captured once. */
function RevisionHistory({area,id,selected,open:initiallyOpen=false}:{area:"records";id:string;selected?:number;open?:boolean}) {
    const [open,setOpen]=useState(initiallyOpen),[offset,setOffset]=useState(0),[rows,setRows]=useState<RecordDoc[]|null>(null),[error,setError]=useState("");
    useEffect(()=>{if(!open)return;let active=true;setRows(null);void api<RecordDoc[]>("context.read",{area,id,history:true,limit:50,offset}).then(r=>{if(active)setRows(r);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[open,area,id,offset]);
    return <details className="version-history" open={initiallyOpen} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Version history</summary><p>Rely on the current version. Earlier ones are kept, and stay linked where a task pinned them.</p><p role="alert">{error}</p>{open&&!rows&&!error&&<p role="status">Loading versions...</p>}<ol className="version-list">{(rows??[]).map(r=>{const revision=r.selected_revision;return <li key={revision} aria-current={revision===selected?"page":undefined}><a href={`/knowledge?id=${id}&revision=${revision}`}>Version {revision}</a><span>{revision===r.revision?"Current":"Earlier"}{r.revision_created_at?`, ${classificationLabel(r.classification).toLowerCase()} ${formatDate(r.revision_created_at)}`:""}</span></li>;})}</ol>{rows&&(offset>0||rows.length>=50)&&<div className="board-toolbar"><Button variant="outline" disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-50))}>Newer versions</Button><Button variant="outline" disabled={rows.length<50} onClick={()=>setOffset(offset+50)}>Older versions</Button></div>}</details>;
}
