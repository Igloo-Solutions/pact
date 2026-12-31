import { githubActivity } from "@/lib/github-activity";
import { handleMcpRequest } from "@/lib/mcp-http";
import { outsideProxy } from "@/lib/route-policy";

export const runtime = "nodejs";

async function handleGet(request: Request) {
    return githubActivity(() => handleMcpRequest(request));
}

async function handlePost(request: Request) {
    return githubActivity(() => handleMcpRequest(request));
}

async function handleDelete(request: Request) {
    return githubActivity(() => handleMcpRequest(request));
}

async function handleOptions(request: Request) {
    return githubActivity(() => handleMcpRequest(request));
}

export const GET = outsideProxy(handleGet);
export const POST = outsideProxy(handlePost);
export const DELETE = outsideProxy(handleDelete);
export const OPTIONS = outsideProxy(handleOptions);
