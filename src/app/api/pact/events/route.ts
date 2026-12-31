import { authenticateRequest } from "@/lib/authenticate";
import { rateLimit } from "@/modules/rate-limit";
import { operations, operationError, errorStatus } from "@/modules/operations";
import { sseFrame } from "@/modules/tasks/feed";
import { fail } from "@/modules/db";
import { acquireStream, releaseStream, renewStream } from "@/modules/stream-leases";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const pollMs=2000, heartbeatMs=15000, maxStreamMs=10*60*1000;
export async function GET(request:Request) {
    const headers={"Cache-Control":"private, no-store","Content-Type":"text/event-stream","Connection":"keep-alive","X-Accel-Buffering":"no"};
    const initialActor=await authenticateRequest(request);
    if(!initialActor)return Response.json({error:{code:"UNAUTHENTICATED",message:"Sign in to continue"}},{status:401,headers:{"Cache-Control":"private, no-store"}});
    let actor=initialActor;
    const url=new URL(request.url),lastEventId=request.headers.get("last-event-id");
    const base={boardId:url.searchParams.get("boardId")??"",taskId:url.searchParams.get("taskId")||undefined,agentsOnly:url.searchParams.get("agentsOnly")==="true",limit:1};
    let after=Number(lastEventId??url.searchParams.get("after")??0),lease:string;
    try { await rateLimit(actor); await operations["tasks.events"](actor,{...base,after,limit:1}); lease=await acquireStream(actor); }
    catch(error){const result=operationError(error);return Response.json({error:result},{status:errorStatus[result.code]??503,headers:{"Cache-Control":"private, no-store","Retry-After":"5"}});}
    const encoder=new TextEncoder(),started=Date.now();let lastBeat=started,lastRenewed=started,closed=false;
    let queued:{seq:number}[]=[];let authenticatedAt=0;let progress=Date.now();let watchdog:ReturnType<typeof setInterval>|undefined;
    let controller:ReadableStreamDefaultController<Uint8Array>;
    let wake:(()=>void)|undefined;
    const cleanup=async()=>{if(closed)return;closed=true;if(watchdog)clearInterval(watchdog);wake?.();request.signal.removeEventListener("abort",abort);await releaseStream(lease).catch(error=>operationError(error));};
    const stop=async()=>{if(!closed){try{controller.close();}catch{/* canceled */}await cleanup();}};
    const abort=()=>{void stop();};
    const stream=new ReadableStream<Uint8Array>({
        start(value){controller=value;request.signal.addEventListener("abort",abort,{once:true});if(request.signal.aborted){void stop();return;}controller.enqueue(encoder.encode("retry: 3000\n\n"+sseFrame("ready",{boardId:base.boardId,cursor:after},after)));},
        async pull(){
            while(!closed){
            progress=Date.now();
            try{
                if(Date.now()-started>=maxStreamMs){controller.enqueue(encoder.encode(sseFrame("end",{cursor:after},after)));await stop();return;}
                if(Date.now()-lastRenewed>=30000){if(!await renewStream(lease)){await stop();return;}lastRenewed=Date.now();}
                if(!queued.length){
                    // Each fetch is one event, sent at once; the operation reads documentation access live as it runs, so an
                    // event is cut for the grants the reader holds when it is sent. The session or key itself is checked
                    // again once per poll interval, so catching up on many events does not re-authenticate for each one.
                    if(Date.now()-authenticatedAt>=pollMs){const current=await authenticateRequest(request);if(!current)fail("UNAUTHENTICATED","Live session ended");actor=current;authenticatedAt=Date.now();}
                    const page=await operations["tasks.events"](actor,{...base,after}) as {data:{seq:number}[];cursor:number};
                    if(closed)return;queued=page.data;
                }
                const item=queued.shift();
                if(item){
                    const frame=encoder.encode(sseFrame("tasks.event",item,item.seq));
                    if(frame.byteLength>1024*1024){controller.enqueue(encoder.encode(sseFrame("resync",{reason:"Refresh the activity page"})));await stop();return;}
                    controller.enqueue(frame);after=item.seq;lastBeat=Date.now();return;
                }else{
                    if(Date.now()-lastBeat>=heartbeatMs){controller.enqueue(encoder.encode(": heartbeat\n\n"));lastBeat=Date.now();return;}
                    await new Promise<void>(resolve=>{const timer=setTimeout(()=>{wake=undefined;resolve();},pollMs);wake=()=>{clearTimeout(timer);wake=undefined;resolve();};if(closed)wake();});
                }
            }catch(error){if(!closed){controller.enqueue(encoder.encode(sseFrame("error",operationError(error,{operation:"tasks.events"}))));await stop();}}
            }
        },
        async cancel(){await cleanup();},
    },{highWaterMark:0,size:chunk=>chunk.byteLength});
    if(!closed)watchdog=setInterval(()=>{if(Date.now()-progress>45000)void stop();},15000);
    return new Response(stream,{headers});
}
