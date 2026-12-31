"use client";
import { PageHeader } from "./PageHeader";

import { paramFlag, paramNumber, useViewParams } from "@/lib/view-params";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Search } from "lucide-react";
import { api } from "./api";
import { RelationshipPanel } from "./DiscoveryPanels";
import { DocRow } from "./DocRow";
import { ListSkeleton } from "./Loading";
import { classificationHint, classificationLabel } from "@/lib/labels";
import type { DiscoveryItem } from "@/modules/context/discovery";
import type { Focus } from "@/modules/context/contracts";

const PAGE=50;
export function DiscoverClient({mode="search"}:{mode?:"search"|"explore"|"learn"}) {
    // The search itself is the address: typing, filtering or paging all keep the link true.
    const [params,setParams]=useViewParams();
    const query=params.get("q")??"", filter=params.get("include")??"knowledge", history=paramFlag(params,"history"), offset=paramNumber(params,"from");
    const setQuery=(value:string)=>setParams({q:value,from:null});
    const setFilter=(value:string)=>setParams({include:value==="knowledge"?null:value,from:null});
    const setHistory=(value:boolean)=>setParams({history:value,from:null});
    const setOffset=(value:number)=>setParams({from:value||null});
    const [data,setData]=useState<{data:DiscoveryItem[];hasMore:boolean}|null>(null),[error,setError]=useState("");
    const target:Focus|undefined=params.get("id")?{kind:(params.get("kind")??"record") as Focus["kind"],id:params.get("id")!,...(params.get("revision")?{revision:Number(params.get("revision"))}:{}),...(params.get("boardId")?{boardId:params.get("boardId")!}:{})}:undefined;
    // Only typing waits for a pause. A link, a filter or another page is a finished request and goes at once.
    const typing=useRef(false), reading=!target;
    useEffect(()=>{if(!reading)return;let active=true;const wait=typing.current?200:0;typing.current=false;setData(null);setError("");const timer=setTimeout(()=>void api<NonNullable<typeof data>>("context.search",{query,filter,history,offset,limit:PAGE}).then(r=>{if(active)setData(r);}).catch(e=>{if(active)setError(e.message);}),wait);return()=>{active=false;clearTimeout(timer);};},[query,filter,history,offset,reading]);
    const heading=target?(mode==="learn"?"Guided walkthrough":"Relationships and impact"):"Search";
    return <main className="pact-page"><PageHeader title={heading} lede={target?mode==="learn"?"A step-by-step reading of this item and everything linked to it.":"What this item cites, what cites it, and which tasks depend on it.":"Search documents and source material by topic, phrase or title. Open any result to read it, see what it is linked to, or take a guided walkthrough."} />
        {target&&mode==="explore"?<RelationshipPanel key={JSON.stringify(target)} target={target}/>:target&&mode==="learn"?<Tour target={target}/>:<>
            <div className="board-toolbar-row discovery-controls"><label className="board-search board-search-wide"><Search size={14} aria-hidden="true" /><input type="search" autoFocus aria-label="Search text" value={query} onChange={e=>{typing.current=true;setQuery(e.target.value);setOffset(0);}} placeholder="Topic, phrase or title"/></label>
                <Select value={filter} onValueChange={v=>{setFilter(v);setOffset(0);}}><SelectTrigger aria-label="Include" size="sm"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="knowledge">Documents</SelectItem><SelectItem value="all">Documents and source material</SelectItem><SelectItem value="approved">Approved documents only</SelectItem><SelectItem value="legacy">Imported documents only</SelectItem><SelectItem value="evidence">Source material only</SelectItem></SelectContent></Select>
                <label className="board-inline"><input type="checkbox" checked={history} onChange={e=>{setHistory(e.target.checked);setOffset(0);}}/>Include earlier versions</label></div>
            <p role="alert">{error}</p>{!data&&!error&&<ListSkeleton/>}{data&&<><ol className="doc-list">{data.data.map(item=><DocRow key={`${item.kind}:${item.id}:${item.revision}`} href={item.href} title={item.title} badge={classificationLabel(item.classification)} badgeHint={classificationHint(item.classification)} current={item.current} meta={[item.current?`Version ${item.revision}`:`Earlier version ${item.revision}`,item.applicability?.scope?`Scope: ${item.applicability.scope}`:null,item.applicability?.components?.length?`Components: ${item.applicability.components.join(", ")}`:null]} excerpt={item.excerpt} notice={item.conflicted?<p role="alert" className="doc-row-alert">Unresolved conflict. Review the competing positions.</p>:undefined} links={[{href:`/explore?kind=${item.kind}&id=${item.id}&revision=${item.revision}`,label:"Relationships and impact"},{href:`/learn?kind=${item.kind}&id=${item.id}&revision=${item.revision}`,label:"Guided walkthrough"}]}/>)}</ol>{!data.data.length&&<p>No results. Try a shorter phrase, include source material, or include earlier versions. A missing result does not prove the information does not exist.</p>}
                <div className="board-toolbar"><Button variant="outline" disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-PAGE))}>Previous results</Button><span>Page {Math.floor(offset/PAGE)+1}</span><Button variant="outline" disabled={!data.hasMore} onClick={()=>setOffset(offset+PAGE)}>Next results</Button></div></>}
        </>}
    </main>;
}
function Tour({target}:{target:Focus}) {
    const [params,setParams]=useViewParams();
    const detail=params.get("detail")??"overview", step=paramNumber(params,"step");
    const setDetail=(value:string)=>setParams({detail:value==="overview"?null:value,step:null});
    const setStep=(value:number)=>setParams({step:value||null});
    const [error,setError]=useState("");
    const [data,setData]=useState<{steps:{title:string;classification:string;explanation:string;citation:string;revision:number;reference?:string;relationships?:{kind:string;explanation:string}[]}[];gaps:string[];hasMore:boolean;note:string;contentHash:string}|null>(null);
    const encoded=JSON.stringify(target);
    useEffect(()=>{let active=true;setData(null);setError("");void api<NonNullable<typeof data>>("context.tour",{focus:JSON.parse(encoded),detail}).then(r=>{if(active)setData(r);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[encoded,detail]);
    const current=data?.steps[step];
    return <section><div className="board-toolbar-row"><Select value={detail} onValueChange={setDetail}><SelectTrigger aria-label="Level of detail" size="sm"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="overview">Overview</SelectItem><SelectItem value="technical">Technical references</SelectItem></SelectContent></Select></div><p role="alert">{error}</p>{!data&&!error&&<p role="status">Preparing walkthrough...</p>}
        {data&&<><p>{data.note}</p>{current?<article className="discovery-card" aria-live="polite"><p>Step {step+1} of {data.steps.length} · {current.classification}</p><h2>{current.title}</h2><p>{current.explanation}</p><Link href={current.citation}>Read full revision {current.revision}</Link>{current.reference&&<p><code>{current.reference}</code></p>}{current.relationships?.map((r,i)=><p key={i}>{r.kind}: {r.explanation}</p>)}</article>:<p>No readable steps found.</p>}
            <div className="board-toolbar"><Button variant="outline" disabled={!step} onClick={()=>setStep(step-1)}>Previous step</Button><Button variant="outline" disabled={step>=data.steps.length-1} onClick={()=>setStep(step+1)}>Next step</Button></div>
            {data.gaps.map((g,i)=><p key={i}>{g}</p>)}{data.hasMore&&<p>This walkthrough is limited to 60 related items. Explore neighbors for more.</p>}
        </>}
    </section>;
}
