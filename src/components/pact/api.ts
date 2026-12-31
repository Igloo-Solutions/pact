export class SaveError extends Error {
    constructor(message:string,public code:string,public details?:unknown){super(message);}
}
/** Changing a board, a member or an agent changes the lists every page starts from, so those are read again. */
const changesWorkspace=new Set(["boards.create","boards.configure","agents.save","teams.save"]);
const workspaceListeners=new Set<()=>void>();
/** For a write that does not go through `api`. */
export const workspaceChanged=()=>{for(const listener of workspaceListeners)listener();};
export const onWorkspaceWrite=(listener:()=>void)=>{workspaceListeners.add(listener);return()=>{workspaceListeners.delete(listener);};};
const pending=new Map<string,{key:string;createdAt:number}>();
export async function api<T=unknown>(operation:string,input:unknown={},signal?:AbortSignal):Promise<T> {
    let fingerprint:string|undefined;
    if(input&&typeof input==="object"&&"idempotencyKey" in input){
        const data=input as Record<string,unknown>;
        fingerprint=JSON.stringify({operation,...data,idempotencyKey:undefined});
        const previous=pending.get(fingerprint);
        if(previous&&Date.now()-previous.createdAt<86400000)input={...data,idempotencyKey:previous.key};
        else pending.set(fingerprint,{key:String(data.idempotencyKey),createdAt:Date.now()});
    }
    const response=await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input}),signal});
    const result=await response.json();
    if(!response.ok || result.error){if(fingerprint&&response.status<500)pending.delete(fingerprint);throw new SaveError(result.error?.message??"Request failed",result.error?.code??"DEPENDENCY_UNAVAILABLE",result.error?.details);}
    if(fingerprint)pending.delete(fingerprint);
    if(changesWorkspace.has(operation))workspaceChanged();
    return result.data as T;
}
export const operationKey=()=>crypto.randomUUID();
