import { githubActivity } from "@/lib/github-activity";
import { receiveGithub } from "@/modules/integrations/github";
import { outsideProxy } from "@/lib/route-policy";
export const runtime="nodejs";
async function handlePost(request:Request) {
    try{return await githubActivity(() => receiveGithub(request));}catch{return Response.json({error:"Event could not be accepted"},{status:503});}
}

export const POST = outsideProxy(handlePost);
