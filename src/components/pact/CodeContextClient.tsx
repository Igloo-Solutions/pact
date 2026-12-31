"use client";
import { PageHeader } from "./PageHeader";

import { paramFlag, paramNumber, useViewParams } from "@/lib/view-params";
import { useEffect,useState,useRef } from "react";
import { Button } from "@/components/ui/button";
import { api,operationKey } from "./api";
import type { Board } from "@/modules/tasks/service";
import type { CodeGraph } from "@/modules/context/code";
type Snapshot={id:string;repository:string;commit_hash:string;tool_version:string;created_at:string};
const PAGE=50;
export function CodeContextClient(){
    const requestVersion=useRef(0);
    const [params,setParams]=useViewParams();const requestedBoard=params.get("boardId"),requestedSnapshot=params.get("snapshotId");
    const history=paramFlag(params,"history"), offset=paramNumber(params,"from");
    const setHistory=(value:boolean)=>setParams({history:value,from:null});
    const setOffset=(value:number)=>setParams({from:value||null});
    const [changedPaths,setChangedPaths]=useState("");
    const boardId=params.get("boardId")??"";
    const [boards,setBoards]=useState<Board[]>([]),[items,setItems]=useState<Snapshot[]>([]),[more,setMore]=useState(false),[error,setError]=useState(""),[input,setInput]=useState(""),[revision,setRevision]=useState(0),[expectedCommit,setExpectedCommit]=useState("");
    const [selected,setSelected]=useState<Snapshot&{graph:CodeGraph;currentSnapshotId:string;isLatestSnapshot:boolean;staleRecords:unknown[];record_refs:{recordId:string;revision:number}[];commitMatches:boolean|null;note:string;impact:{changedNodeIds:string[];affectedNodeIds:string[];unmappedPaths:string[];note:string};coverage:{paths:string[];failures:string[];complete:boolean}}|null>(null);
    const [filter,setFilter]=useState(""),[focused,setFocused]=useState("");
    useEffect(()=>{void api<Board[]>("boards.list").then(r=>{setBoards(r);if(!r.some(b=>b.id===requestedBoard))setParams({boardId:r[0]?.id??null});}).catch(e=>setError(e.message));},[requestedBoard]);
    useEffect(()=>{if(!boardId)return;let active=true;requestVersion.current++;setItems([]);setSelected(null);void api<{data:Snapshot[];hasMore:boolean}>("code.list",{boardId,offset,history,limit:PAGE}).then(r=>{if(active){setItems(r.data);setMore(r.hasMore);setError("");}}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[boardId,offset,revision,history]);
    const open=async(snapshotId:string)=>{const version=++requestVersion.current;setError("");setSelected(null);try{const result=await api<NonNullable<typeof selected>>("code.get",{boardId,snapshotId,changedPaths:changedPaths.split(",").map(p=>p.trim()).filter(Boolean),...(expectedCommit?{expectedCommit}:{})});if(version===requestVersion.current){setSelected(result);setFocused("");}}catch(e){if(version===requestVersion.current)setError(e instanceof Error?e.message:"Snapshot unavailable");}};
    useEffect(()=>{if(boardId&&requestedSnapshot)void open(requestedSnapshot);},[boardId,requestedSnapshot]);
    const neighbors=new Set(selected?.graph.edges.filter(e=>e.source===focused||e.target===focused).flatMap(e=>[e.source,e.target])??[]);
    const visible=selected?.graph.nodes.filter(n=>(!focused||n.id===focused||neighbors.has(n.id))&&`${n.name} ${n.summary} ${n.filePath??""}`.toLowerCase().includes(filter.toLowerCase()))??[];
    return <main className="pact-page"><PageHeader title="Code context" lede={<>Explore a repository analysis at an exact commit. Code explanations and record links are unreviewed evidence. <a href="/context-guide">Read the workflow guide</a>.</>} />
        <label>Board<select value={boardId} onChange={e=>setParams({boardId:e.target.value,snapshotId:null,from:null})}>{boards.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label><p role="alert">{error}</p>
        <details><summary>Import a prepared analysis</summary><p>Prepare a bounded Understand-Anything graph with the repository's code-context command. Paste its JSON here. Imports retain earlier snapshots and never execute project files.</p>
            <form onSubmit={async e=>{e.preventDefault();try{const parsed=JSON.parse(input);await api("code.import",{...parsed,boardId,idempotencyKey:operationKey()});setInput("");setRevision(revision+1);}catch(e){setError(e instanceof Error?e.message:"Import failed");}}} className="pact-form"><label>Prepared graph JSON<textarea required rows={7} value={input} onChange={e=>setInput(e.target.value)}/></label><Button variant="outline" disabled={!boardId}>Import snapshot</Button></form></details>
        <label>Changed repository paths<input value={changedPaths} onChange={e=>{requestVersion.current++;setChangedPaths(e.target.value);setSelected(null);}} placeholder="Optional comma-separated file paths"/></label><label>Compare with a verified repository commit<input value={expectedCommit} onChange={e=>{requestVersion.current++;setExpectedCommit(e.target.value);setSelected(null);}} placeholder="Optional full commit hash"/></label>
        <label><input type="checkbox" checked={history} onChange={e=>{setHistory(e.target.checked);setOffset(0);}}/>Include older snapshots</label><p>Latest imported snapshot per repository by default. Import time does not establish the current repository commit.</p>
        {!items.length&&<p>No snapshots on this page. PACT works without a code integration.</p>}<ul>{items.map(s=><li key={s.id}><Button variant="outline" onClick={()=>setParams({snapshotId:s.id},{history:"push"})}>{s.repository} · {s.commit_hash.slice(0,12)}</Button></li>)}</ul>
        <div className="board-toolbar"><Button variant="outline" disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-PAGE))}>Previous snapshots</Button><Button variant="outline" disabled={!more} onClick={()=>setOffset(offset+PAGE)}>Next snapshots</Button></div>
        {selected&&<section><h2>Snapshot {selected.commit_hash.slice(0,12)}</h2><p>{selected.isLatestSnapshot?"Latest imported snapshot":"Historical snapshot"}</p>{!selected.isLatestSnapshot&&<Button variant="outline" onClick={()=>void open(selected.currentSnapshotId)}>Open latest imported snapshot</Button>}<p>{selected.note}</p><p>Commit comparison: {selected.commitMatches===null?"not checked":selected.commitMatches?"matches supplied commit":"different commit; analysis may be stale"}</p><p>Coverage: {selected.coverage.complete?"reported complete within listed paths":"partial"} · {selected.coverage.paths.join(", ")}</p>{selected.coverage.failures.map((f,i)=><p key={i}>Analysis gap: {f}</p>)}{selected.staleRecords.length>0&&<p role="alert">{selected.staleRecords.length} linked record revisions have changed. Review their current requirements.</p>}
            <h3>Associated requirement revisions</h3>{selected.record_refs.length?<ul>{selected.record_refs.map(r=><li key={`${r.recordId}:${r.revision}`}><a href={`/knowledge?id=${r.recordId}&revision=${r.revision}`}>Record {r.recordId}, revision {r.revision}</a></li>)}</ul>:<p>No requirement associations were supplied.</p>}
            <p>{selected.impact.note}</p><p>{selected.impact.changedNodeIds.length} changed nodes, {selected.impact.affectedNodeIds.length} possibly affected neighbors.</p>{selected.impact.unmappedPaths.length>0&&<p>Paths absent from this analysis: {selected.impact.unmappedPaths.join(", ")}</p>}<label>Find a component<input value={filter} onChange={e=>setFilter(e.target.value)}/></label>{focused&&<Button variant="outline" onClick={()=>setFocused("")}>Show all components</Button>}
            <div className="discovery-results">{visible.slice(0,100).map(n=><article key={n.id} className="discovery-card"><h3>{n.name}</h3>{selected.impact.changedNodeIds.includes(n.id)?<strong>Changed file</strong>:selected.impact.affectedNodeIds.includes(n.id)?<strong>Possibly affected</strong>:null}<p>{n.type} · {n.filePath??"No file path"}{n.lineRange?` · lines ${n.lineRange.join(" to ")}`:""}</p><p>{n.summary}</p><Button variant="outline" onClick={()=>setFocused(n.id)}>Focus on connections</Button></article>)}</div>{visible.length>100&&<p>Showing 100 of {visible.length} components. Narrow the search.</p>}
            {focused&&<ul>{selected.graph.edges.filter(e=>e.source===focused||e.target===focused).map((e,i)=><li key={i}>{e.source} {e.type} {e.target} · {e.direction}</li>)}</ul>}
        </section>}
    </main>;
}
