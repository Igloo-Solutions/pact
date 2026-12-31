import { isPreviewHost, requestHost } from "@/modules/pocs/preview-origin";
import { publicOrigin } from "@/lib/env";

/** The response policy `src/proxy.ts` applies, shared with the routes it does not run on.
 *
 *  For a non-GET, non-HEAD request the proxy matches, Next.js copies the body as it arrives, holding up
 *  to `proxyClientMaxBodySize` in memory, and does not route the request on until the whole upload has
 *  arrived, so a route could not refuse an unauthenticated or oversized upload before it had. Every route that accepts a body is therefore left out of the proxy matcher and wrapped in
 *  `outsideProxy`, which applies the same host rule and headers while the route reads its own body:
 *  credentials and declared size first, then the stream against the route's limit. */

const PREVIEW_ONLY = "This address serves POC previews only.";
const refusalHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

/** Artifact routes supply their own stricter, sandboxed content policies. */
const ownsFramingPolicy = (pathname: string) =>
    pathname.startsWith("/api/poc-preview/") || pathname.startsWith("/artifacts/") || /^\/api\/pocs\/[^/]+\/versions\/[^/]+\/files\//.test(pathname);

/** What a page may run: the scripts Next.js marked with this request's nonce and what those load. Markup that
 *  slipped into a page, an inline handler or a `javascript:` link cannot run. React needs `eval` in development only. */
const scriptRule = (nonce: string) => `script-src 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}; form-action 'self'; `;

/** The proxy's response headers for a path. They take precedence over a route's own values. A page gets a nonce;
 *  a route outside the proxy has none and returns data, not a page. */
export function applicationHeaders(pathname: string, nonce?: string): [string, string][] {
    const headers: [string, string][] = [
        ["Cache-Control", "private, no-store"],
        ["X-Content-Type-Options", "nosniff"],
        ["Referrer-Policy", "strict-origin-when-cross-origin"],
        ["Permissions-Policy", "camera=(), microphone=(), geolocation=()"],
    ];
    if (new URL(publicOrigin()).protocol === "https:") headers.push(["Strict-Transport-Security", "max-age=31536000"]);
    if (!ownsFramingPolicy(pathname)) headers.push(["Content-Security-Policy", `${nonce ? scriptRule(nonce) : ""}frame-ancestors 'self'; object-src 'none'; base-uri 'self'`], ["X-Frame-Options", "SAMEORIGIN"]);
    return headers;
}

/** The preview hostname serves POC files and nothing else, so no PACT page, API or cookie exists there.
 *  With `urlFallback`, a request without a Host header (a direct call or a test; Next.js always sends
 *  one to a route) is judged by its URL, as the email intake route has done. */
export function hostRefusal(request: Request, pathname: string, urlFallback = false): Response | null {
    const host = !urlFallback || request.headers.has("host") || request.headers.has("x-forwarded-host") ? requestHost(request.headers) : new URL(request.url).host.toLowerCase();
    if (!host) return new Response("Invalid request host.", { status: 400, headers: refusalHeaders });
    if (isPreviewHost(host) && !pathname.startsWith("/api/poc-preview/")) return new Response(PREVIEW_ONLY, { status: 404, headers: refusalHeaders });
    return null;
}

/** Wraps a route handler that `src/proxy.ts` does not run on. The handler is not called for a refused
 *  host, and its response leaves with the proxy's headers. The handler must read its own body against
 *  a limit, after it has checked the request's credentials and declared length. */
export function outsideProxy<Args extends unknown[]>(handler: (request: Request, ...args: Args) => Promise<Response>) {
    return async (request: Request, ...args: Args): Promise<Response> => {
        const { pathname } = new URL(request.url);
        const refused = hostRefusal(request, pathname, true);
        if (refused) return refused;
        const response = await handler(request, ...args);
        const headers = new Headers(response.headers);
        for (const [name, value] of applicationHeaders(pathname)) headers.set(name, value);
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    };
}
