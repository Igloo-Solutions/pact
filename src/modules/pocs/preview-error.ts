import { publicOrigin } from "@/lib/env";
import { operationError, errorStatus } from "../operations";
import { privateHeaders } from "./http";
import { PreviewExpiredError } from "./preview";
import { safePath } from "./archive";

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/** Document navigations get recovery UI; scripts, assets and API clients retain JSON errors. */
export function previewError(request: Request, error: unknown, path?: string[]) {
    const result = operationError(error), status = errorStatus[result.code] ?? 503;
    const headers = { ...privateHeaders, Vary: "Accept, Sec-Fetch-Dest" };
    const destination = request.headers.get("sec-fetch-dest");
    const document = destination === "document" || destination === "iframe" || (!destination && request.headers.get("accept")?.includes("text/html"));
    if (!document) return Response.json({ error: result }, { status, headers });

    const expired = error instanceof PreviewExpiredError;
    const recovery = new URL("/pocs", publicOrigin());
    if (expired) {
        recovery.searchParams.set("poc", error.preview.pocId);
        recovery.searchParams.set("version", String(error.preview.revision));
        try { if (path?.length) recovery.searchParams.set("page", safePath(path.join("/"))); } catch { /* Invalid paths return to the version's start page. */ }
    }
    const title = expired ? "This preview link has expired" : "This preview is unavailable";
    const message = expired
        ? "Preview links last one hour to limit access if a link is forwarded. Open this version again in PACT to continue. Sign in if asked."
        : "Open the POC in PACT to check your access and get a fresh preview link. Sign in if asked.";
    // Embedded prototypes cannot open windows through their sandbox. Keep that boundary;
    // their existing PACT toolbar renews access outside the frame.
    const action = destination === "iframe"
        ? "<p>Use <strong>Reload</strong> or <strong>Reload preview</strong> above this preview to try again.</p>"
        : `<a href="${escapeHtml(recovery.href)}" target="_blank" rel="noopener noreferrer">${expired ? "Reopen in PACT" : "Open POCs in PACT"}</a>`;
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} &middot; PACT</title><style>body{margin:0;background:#f5f5f4;color:#1c1917;font:17px/1.6 system-ui,sans-serif}main{max-width:34rem;margin:10vh auto;padding:24px}h1{font-size:1.8rem;line-height:1.2}a{display:inline-block;background:#1c1917;color:white;padding:12px 20px;border-radius:8px;text-decoration:none}a:focus-visible{outline:3px solid #2563eb;outline-offset:4px}small{display:block;margin-top:24px;overflow-wrap:anywhere}</style></head><body><main><p>PACT preview</p><h1>${title}</h1><p>${message}</p>${action}<p>For a link you can bookmark or share, use Copy PACT link in the POC viewer. Each person opens it with their own access.</p><small>Reference: ${escapeHtml(result.correlationId)}</small></main></body></html>`;
    return new Response(html, { status, headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self' ${publicOrigin()}` } });
}
