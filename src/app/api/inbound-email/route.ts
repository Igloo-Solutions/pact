import { receiveInboundEmail } from "@/modules/inbound-email/http";
import { outsideProxy } from "@/lib/route-policy";

export const runtime = "nodejs";
/** Signed inbound email intake. See docs/INBOUND-EMAIL.md for the contract and the mailbox-side forwarder. */
async function handlePost(request: Request) {
    try { return await receiveInboundEmail(request); }
    catch { return Response.json({ error: { code: "DEPENDENCY_UNAVAILABLE", message: "The message could not be accepted; send it again" } }, { status: 503, headers: { "Cache-Control": "private, no-store" } }); }
}

export const POST = outsideProxy(handlePost);
