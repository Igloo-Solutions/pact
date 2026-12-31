import { githubActivity } from "@/lib/github-activity";
import { removalOf, removalMessage } from "@/modules/removed-operations";
import { z } from "zod";
import { rateLimit } from "@/modules/rate-limit";
import { authenticateRequest } from "@/lib/authenticate";
import { operations, operationError, errorStatus } from "@/modules/operations";
import { assertCsrfSafe } from "@/lib/security";
import { outsideProxy } from "@/lib/route-policy";
import { JSON_BODY_LIMIT, readBoundedBytes, RequestTooLargeError } from "@/lib/request-body";
export const runtime="nodejs";
async function handlePost(request:Request) {
    const headers={"Cache-Control":"private, no-store"};
    const started=Date.now();let operation:string|undefined;
    try {
        assertCsrfSafe(request);
        const actor=await authenticateRequest(request);
        if(!actor)return Response.json({error:{code:"UNAUTHENTICATED",message:"Sign in to continue"}},{status:401,headers});
        await rateLimit(actor);
        if(!request.body)return Response.json({error:{code:"VALIDATION_ERROR",message:"Body required"}},{status:422,headers});
        let raw:Buffer;
        try{raw=await readBoundedBytes(request,JSON_BODY_LIMIT);}catch(error){if(error instanceof RequestTooLargeError)return new Response("Body too large",{status:413,headers});throw error;}
        const body=z.object({operation:z.string(),input:z.unknown().optional()}).strict().parse(JSON.parse(raw.toString("utf8")));
        const handler=typeof body.operation==="string"&&Object.hasOwn(operations,body.operation)?operations[body.operation]:undefined;
        if(!handler){
            // A withdrawn operation is not a typo, and says so rather than leaving the caller to guess.
            const removal=removalOf(body.operation);
            if(removal)return Response.json({error:{code:"GONE",message:removalMessage(body.operation,removal),removedOn:removal.removedOn,replacement:removal.replacement}},{status:410,headers});
            return Response.json({error:{code:"NOT_FOUND",message:"Unknown operation"}},{status:404,headers});
        }
        operation=body.operation;
        const data=await githubActivity(() => handler(actor,body.input??{},request.signal)),durationMs=Date.now()-started;
        if(durationMs>=2000&&operation!=="agents.inbox")console.warn(JSON.stringify({event:"operation.slow",operation,durationMs}));
        return Response.json({data},{headers});
    } catch(error) {const result=operationError(error,{operation,durationMs:Date.now()-started});return Response.json({error:result},{status:errorStatus[result.code]??503,headers});}
}

export const POST = outsideProxy(handlePost);
