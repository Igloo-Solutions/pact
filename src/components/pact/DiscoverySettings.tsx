"use client";
import { useEffect,useState } from "react";
import { Button } from "@/components/ui/button";
import { api,operationKey } from "./api";
export function DiscoverySettings(){
    const [version,setVersion]=useState(0),[rows,setRows]=useState<{name:string;related:string}[]>([]),[message,setMessage]=useState("");
    useEffect(()=>{void api<{version:number;component_links:Record<string,string[]>}>("context.settings").then(r=>{setVersion(r.version);setRows(Object.entries(r.component_links).map(([name,related])=>({name,related:related.join(", ")})));}).catch(e=>setMessage(e.message));},[]);
    return <details><summary>Context discovery relationships</summary><p>When someone selects a component in a task briefing, also look for requirements in its related components. This changes discovery, not requirement approval or scope.</p>
        <form className="pact-form" onSubmit={async e=>{e.preventDefault();setMessage("");try{const links:Record<string,string[]>=Object.create(null);for(const row of rows){if(!row.name.trim())throw new Error("Name every component or remove its row");if(Object.hasOwn(links,row.name.trim()))throw new Error("Component names must be unique");links[row.name.trim()]=row.related.split(",").map(s=>s.trim()).filter(Boolean);}const r=await api<{version:number}>("context.configure",{componentLinks:links,expectedVersion:version,idempotencyKey:operationKey()});setVersion(r.version);setMessage("Discovery relationships saved.");}catch(e){setMessage(e instanceof Error?e.message:"Save failed");}}}>
            {rows.map((row,i)=><fieldset key={i}><label>Component<input required value={row.name} onChange={e=>setRows(rows.map((r,j)=>j===i?{...r,name:e.target.value}:r))}/></label><label>Related components<input value={row.related} onChange={e=>setRows(rows.map((r,j)=>j===i?{...r,related:e.target.value}:r))} placeholder="Comma-separated names"/></label><Button type="button" variant="outline" onClick={()=>setRows(rows.filter((_,j)=>i!==j))}>Remove component</Button></fieldset>)}
            <Button type="button" variant="outline" onClick={()=>setRows([...rows,{name:"",related:""}])}>Add component</Button><Button variant="outline" disabled={!version}>Save discovery relationships</Button><p role="status">{message}</p>
        </form>
    </details>;
}
