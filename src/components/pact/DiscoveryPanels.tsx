"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "./api";
import type { DiscoveryItem, GraphResult } from "@/modules/context/discovery";
import type { Focus } from "@/modules/context/contracts";
import { classificationHint, classificationLabel } from "@/lib/labels";

export function ContextCard({item}:{item:DiscoveryItem}) {
    return <article className="discovery-card"><div className="record-metadata"><span title={classificationHint(item.classification)}>{classificationLabel(item.classification)}</span><span>{item.current?`Version ${item.revision}`:`Earlier version ${item.revision}`}</span></div>
        <Link href={item.href}><h3>{item.title}</h3></Link>{item.conflicted&&<p role="alert">Unresolved conflict. Review the competing positions.</p>}<p>{item.excerpt}</p>
        {item.applicability?.scope&&<p>Scope: {item.applicability.scope}</p>}
        {item.applicability?.components?.length>0&&<p>Components: {item.applicability.components.join(", ")}</p>}
    </article>;
}
export function BriefingPanel({boardId,taskId,version}:{boardId:string;taskId:string;version:number}) {
    const [scope,setScope]=useState(""),[components,setComponents]=useState(""),[error,setError]=useState("");
    const [data,setData]=useState<{pinned:DiscoveryItem[];relevant:DiscoveryItem[];updates:DiscoveryItem[];evidence:DiscoveryItem[];review:DiscoveryItem[];gaps:string[];generatedAt:string}|null>(null);
    useEffect(()=>{let active=true;setData(null);setError("");const timer=setTimeout(()=>void api<NonNullable<typeof data>>("context.briefing",{boardId,taskId,scope:scope||null,components:components.split(",").map(s=>s.trim()).filter(Boolean)})
        .then(r=>{if(active)setData(r);}).catch(e=>{if(active)setError(e.message);}),250);return()=>{active=false;clearTimeout(timer);};},[boardId,taskId,version,scope,components]);
    return <section className="context-briefing"><h3>Context for this task</h3><p>Task pins stay at their chosen revisions. Newer decisions require explicit adoption.</p>
        <div className="discovery-controls"><label>Work scope<select value={scope} onChange={e=>setScope(e.target.value)}><option value="">Unspecified</option><option value="prototype">Prototype</option><option value="production">Production</option></select></label>
        <label>Discover components<input value={components} onChange={e=>setComponents(e.target.value)} placeholder="Comma-separated component names"/></label></div>
        <p role="alert">{error}</p>{!data&&!error&&<p role="status">Preparing context...</p>}{data&&<>
            {data.gaps.length>0&&<aside className="discovery-notice"><h4>Before relying on this context</h4><ul>{data.gaps.map((g,i)=><li key={i}>{g}</li>)}</ul></aside>}
            {([['Pinned requirements',data.pinned],['Related approved context',data.relevant],['Newer revisions available',data.updates],['Evidence',data.evidence],['Open review',data.review]] as [string,DiscoveryItem[]][]).map(([label,items])=><details key={label} open={label==='Pinned requirements'}><summary>{label} ({items.length})</summary>{items.length?items.map(item=><ContextCard key={`${item.kind}:${item.id}:${item.revision}`} item={item}/>):<p>No items in this section.</p>}</details>)}
            <small>Checked {new Date(data.generatedAt).toLocaleString()}</small>
        </>}
        <p><Link href={`/explore?kind=task&id=${taskId}&boardId=${boardId}`}>Explore relationships</Link> · <Link href={`/learn?kind=task&id=${taskId}&boardId=${boardId}`}>Walk through this task</Link></p>
    </section>;
}
export function RelationshipPanel({target}:{target:Focus}) {
    const [data,setData]=useState<GraphResult|null>(null),[error,setError]=useState(""),[limit,setLimit]=useState(20),[graph,setGraph]=useState(false);
    const encoded=JSON.stringify(target);
    useEffect(()=>{let active=true;setData(null);setError("");void api<GraphResult>("context.related",{focus:JSON.parse(encoded),limit}).then(r=>{if(active)setData(r);}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[encoded,limit]);
    const key=(n:DiscoveryItem)=>`${n.kind}:${n.id}:${n.revision}`;
    return <section className="relationship-panel"><h2>Relationships and impact</h2><p>These links explain possible impact. Changing a requirement does not update linked tasks automatically.</p><p role="alert">{error}</p>
        {!data&&!error&&<p role="status">Loading relationships...</p>}{data&&<>
            <Button variant="outline" onClick={()=>setGraph(!graph)} aria-pressed={graph}>{graph?"Hide graph":"Show graph"}</Button>
            {graph&&<div className="relationship-graph"><svg viewBox={`0 0 700 ${Math.max(220,data.nodes.length*75)}`} role="img" aria-label="Relationship diagram. The complete labeled connections follow below.">
                {data.edges.map((e,i)=>{const from=data.nodes.findIndex(n=>key(n)===e.from),to=data.nodes.findIndex(n=>key(n)===e.to);return <path key={i} d={`M 330 ${from*75+35} C 640 ${from*75+35},640 ${to*75+35},330 ${to*75+35}`} fill="none" stroke="currentColor" opacity=".25"/>;})}
                {data.nodes.map((n,i)=><g key={key(n)}><rect x="10" y={i*75+8} width="320" height="54" rx="8" fill="hsl(var(--background))" stroke="currentColor"/><text x="24" y={i*75+30} fill="currentColor">{n.title.slice(0,36)}</text><text x="24" y={i*75+49} fill="currentColor" fontSize="11">{classificationLabel(n.classification)} · version {n.revision}</text></g>)}
            </svg></div>}
            <ul className="relationship-edges">{data.edges.map((e,i)=><li key={i}><strong>{data.nodes.find(n=>key(n)===e.from)?.title}</strong> {e.kind.replaceAll("_"," ")} <strong>{data.nodes.find(n=>key(n)===e.to)?.title}</strong><p>{e.explanation}</p></li>)}</ul>
            {!data.edges.length&&<p>No recorded relationships found.</p>}
            <div className="discovery-results">{data.nodes.map(item=><div key={key(item)}><ContextCard item={item}/>{["record","source"].includes(item.kind)&&<Link href={`/explore?kind=${item.kind}&id=${item.id}&revision=${item.revision}`}>Explore this item's neighbors</Link>}</div>)}</div>
            {data.gaps.map((g,i)=><p role="status" key={i}>{g}</p>)}{data.hasMore&&<p>More relationships exist. {limit<100?<Button variant="outline" onClick={()=>setLimit(100)}>Load up to 100 items</Button>:"Select a neighboring item to narrow the view."}</p>}
        </>}
    </section>;
}
