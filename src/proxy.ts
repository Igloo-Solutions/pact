import { NextResponse, type NextRequest } from "next/server";
import { applicationHeaders, hostRefusal } from "@/lib/route-policy";
// Navigation only. Every data read authenticates at the server.
export function proxy(request: NextRequest) {
    const refused = hostRefusal(request, request.nextUrl.pathname);
    if (refused) return refused;
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-wiki-return-path", request.nextUrl.pathname + request.nextUrl.search);
    // Next.js reads the nonce for its own scripts from this request header; the layouts read x-nonce for theirs.
    const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
    const headers = applicationHeaders(request.nextUrl.pathname, nonce), policy = headers.find(([name]) => name === "Content-Security-Policy")?.[1];
    requestHeaders.delete("content-security-policy-report-only");
    if (policy) { requestHeaders.set("content-security-policy", policy); requestHeaders.set("x-nonce", nonce); }
    else { requestHeaders.delete("content-security-policy"); requestHeaders.delete("x-nonce"); }
    const response = NextResponse.next({ request: { headers: requestHeaders } });
    for (const [name, value] of headers) response.headers.set(name, value);
    return response;
}
// Not on routes that accept a request body. For a non-GET, non-HEAD request the proxy matches, Next.js
// copies the body as it arrives (holding up to experimental.proxyClientMaxBodySize) and does not route the
// request on until the whole upload has arrived, so the route could not refuse it before it arrived. Those routes
// are wrapped in outsideProxy (src/lib/route-policy.ts), which applies this proxy's host rule and headers.
// src/proxy.test.ts fails when a route file with a non-GET handler is matched here or left unwrapped.
export const config = {
    matcher: ["/((?!_next/static|_next/image|favicon.ico|health|mcp$|api/(?:pact|admin|github|inbound-email)$|api/users(?:/[^/]+)?$|api/v1/api-keys(?:/[^/]+)?$|api/attachments/[^/]+$|api/pocs/[^/]+/checkin$|api/pocs/[^/]+/versions/[^/]+/preview$|api/tasks/[^/]+/[^/]+/attachments$).*)"],
};
