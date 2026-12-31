"use client";
import { Button } from "@/components/ui/button";
import { ExternalLink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PocEmbedRef } from "@/lib/poc-embeds";

// Each open or reload asks for a fresh, version-scoped preview link.
export async function pocPreviewUrl(pocId: string, version: number, page?: string) {
    const response = await fetch(`/api/pocs/${pocId}/versions/${version}/preview${page ? `?page=${encodeURIComponent(page)}` : ""}`, { method: "POST" });
    const body = await response.json().catch(() => ({}));
    if (response.status === 401) throw new Error("Sign in to view this POC.");
    if (response.status === 403 || response.status === 404) throw new Error("This POC version is not available to you. It may be on a board you cannot read.");
    if (!response.ok) throw new Error(body.error?.message ?? "Preview unavailable");
    return body.url as string;
}

/** Open the prototype itself in a new window: no PACT chrome around it, and on its own origin
 *  where it may use browser storage. The window opens first so the browser keeps it, then
 *  follows the preview link once PACT issues one. */
export async function openPocWindow(pocId: string, version: number, page?: string | null) {
    const opened = window.open("", "_blank");
    if (!opened) throw new Error("Your browser blocked the new window. Allow pop-ups for PACT, then try again.");
    opened.opener = null;
    try { opened.location.replace(await pocPreviewUrl(pocId, version, page ?? undefined)); } catch (error) { opened.close(); throw error; }
}

export function CopyPocLink({ pocId, version, page }: { pocId: string; version: number; page?: string | null }) {
    const [message, setMessage] = useState("");
    return <><Button variant="outline" onClick={async () => {
        const url = new URL("/pocs", window.location.origin);
        url.search = new URLSearchParams({ poc: pocId, version: String(version), ...(page ? { page } : {}) }).toString();
        try { await navigator.clipboard.writeText(url.href); setMessage("PACT link copied. Recipients need access to this POC."); }
        catch { setMessage(`Copy this PACT link: ${url.href}`); }
    }}>Copy PACT link</Button><span role="status">{message}</span></>;
}

/** "create-listing-01-what-you-can-list.html" reads as "Create listing 01 what you can list". */
export function pageLabel(path: string) {
    const name = path.split("/").at(-1)!.replace(/\.html?$/i, "").replace(/[-_]+/g, " ").trim();
    return name ? name[0].toUpperCase() + name.slice(1) : path;
}

// A preview served from its own hostname is already isolated from PACT, so it keeps its storage.
const isOwnOrigin = (url: string) => url.startsWith("http") && new URL(url).origin !== window.location.origin;

export function PocPreviewFrame({ title, url, style }: { title: string; url: string; style?: React.CSSProperties }) {
    const ownOrigin = isOwnOrigin(url);
    return <iframe title={title} sandbox={ownOrigin ? "allow-scripts allow-same-origin" : "allow-scripts"} referrerPolicy="no-referrer" src={url} style={{ width: "100%", height: "65vh", border: "1px solid currentColor", background: "white", ...style }} />;
}

export type Device = "desktop" | "tablet" | "phone";
export const deviceWidths: Record<Device, number | null> = { desktop: null, tablet: 834, phone: 390 };

/** A live, scaled-down render of one page, loaded only once it scrolls into view. */
export function PocThumbnail({ pocId, version, page, title }: { pocId: string; version: number; page?: string | null; title: string }) {
    const box = useRef<HTMLDivElement>(null), [url, setUrl] = useState(""), [failed, setFailed] = useState(false), [scale, setScale] = useState(0);
    useEffect(() => {
        const element = box.current; if (!element) return;
        const resize = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / 1280)); resize.observe(element);
        const visible = new IntersectionObserver(([entry]) => { if (!entry.isIntersecting) return; visible.disconnect(); pocPreviewUrl(pocId, version, page ?? undefined).then(setUrl, () => setFailed(true)); }, { rootMargin: "200px" });
        visible.observe(element);
        return () => { resize.disconnect(); visible.disconnect(); };
    }, [pocId, version, page]);
    return <div ref={box} className="poc-thumb" aria-hidden="true">
        {url && scale > 0 ? <iframe title={`${title} thumbnail`} tabIndex={-1} sandbox={isOwnOrigin(url) ? "allow-scripts allow-same-origin" : "allow-scripts"} referrerPolicy="no-referrer" src={url} loading="lazy" style={{ width: 1280, height: 800, transform: `scale(${scale})` }} /> : <span>{failed ? "Preview unavailable" : "Loading preview…"}</span>}
    </div>;
}

export function PocEmbed({ label, pocId, version, page }: PocEmbedRef) {
    const [url, setUrl] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
    const show = async () => { setBusy(true); setError(""); try { setUrl(await pocPreviewUrl(pocId, version, page)); } catch (e) { setUrl(""); setError(e instanceof Error ? e.message : "Preview unavailable"); } finally { setBusy(false); } };
    return <section className="poc-embed" aria-label={`${label}, POC version ${version}`}>
        <header><div><strong>{label}</strong><span>POC version {version}{page ? ` · ${page}` : ""}</span></div><div className="board-toolbar">{url && <Button variant="outline" onClick={() => setUrl("")}>Hide</Button>}<Button variant="outline" disabled={busy} onClick={() => void show()}>{busy ? "Opening…" : url ? "Reload preview" : "Show preview"}</Button><Button variant="outline" onClick={() => openPocWindow(pocId, version, page).catch(e => setError(e instanceof Error ? e.message : "Preview unavailable"))}><ExternalLink aria-hidden size={12} />Open in new window</Button><a href={`/pocs?poc=${pocId}&version=${version}`}>Open in POCs</a></div></header>
        {error && <p role="alert">{error}</p>}
        <CopyPocLink pocId={pocId} version={version} page={page} />
        {url && <><PocPreviewFrame key={url} title={`${label} version ${version}`} url={url} /><p className="poc-embed-note">Preview access lasts one hour. Use Reload preview to renew it. Copy PACT link gives each recipient access through their own sign-in.</p></>}
    </section>;
}
