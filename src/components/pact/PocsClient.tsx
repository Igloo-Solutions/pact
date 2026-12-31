"use client";
import { PageHeader } from "./PageHeader";
import { ListSkeleton } from "./Loading";
import { useOperation } from "./useOperation";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Download, ExternalLink, Monitor, Pencil, Plus, RotateCw, Smartphone, Tablet, Upload, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspace } from "./workspace-data";
import { api, operationKey } from "./api";
import { CopyPocLink, deviceWidths, openPocWindow, pageLabel, PocPreviewFrame, pocPreviewUrl, PocThumbnail, type Device } from "./PocEmbed";
import { formatDate } from "@/lib/labels";
import { paramNumber, useViewParams } from "@/lib/view-params";
import type { PocSummary, PocVersionSummary, Poc } from "@/modules/pocs/service";
type Listing = { data: PocSummary[]; nextOffset: number | null; boards: { id: string; name: string; archived: boolean }[]; storageReady: boolean };
type Detail = Poc & { board_name: string; versions: PocVersionSummary[]; nextOffset: number | null };

const size = (bytes: number | string | null) => { const n = Number(bytes ?? 0); return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`; };
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const readLocation = () => { const params = new URLSearchParams(window.location.search); return { poc: params.get("poc"), version: params.get("version") ? Number(params.get("version")) : null, page: params.get("page") }; };

export function PocsClient() {
    const [viewParams, setViewParams] = useViewParams();
    const { role } = useWorkspace().me;
    const search = viewParams.get("q") ?? "", offset = paramNumber(viewParams, "from");
    const setSearch = (value: string) => setViewParams({ q: value, from: null });
    const setOffset = (value: number) => setViewParams({ from: value || null });
    const [location, setLocation] = useState<ReturnType<typeof readLocation>>({ poc: null, version: null, page: null }), [creating, setCreating] = useState(false);
    const { data: listing, error: readError, loading, load } = useOperation<Listing>("pocs.list", { search, offset }, search ? 250 : 0);
    const lastListing = useRef<Listing | undefined>(undefined);
    if (listing) lastListing.current = listing;
    const metadata = listing ?? lastListing.current;
    // Wiki embeds link here as /pocs?poc=<id>&version=<n>; back and forward move between the gallery and a POC.
    useEffect(() => { const sync = () => setLocation(readLocation()); sync(); window.addEventListener("popstate", sync); return () => window.removeEventListener("popstate", sync); }, []);
    const go = (pocId: string | null) => { setViewParams({ poc: pocId, version: null, page: null }, { history: "push" }); setLocation(readLocation()); window.scrollTo(0, 0); };
    const editor = role !== "reader";
    if (location.poc) return <main className="pact-page poc-page"><PocDetail key={location.poc} pocId={location.poc} initialVersion={location.version} initialPage={location.page} editor={editor} storageReady={!!listing?.storageReady} archived={(boardId: string) => !!listing?.boards.find(board => board.id === boardId)?.archived} back={() => { go(null); void load(); }} /></main>;
    return <main className="pact-page poc-page">
        <PageHeader title="POCs" lede="Working prototypes, shown exactly as they were checked in. Open one to click through its pages, or open it in its own window." actions={editor && <Button onClick={() => setCreating(!creating)} aria-expanded={creating}><Plus aria-hidden />New POC</Button>} />
        <p role="alert">{readError}</p>{readError && <Button variant="outline" onClick={()=>void load()}>Retry</Button>}{listing && !listing.storageReady && <p role="status">File storage is not configured. An administrator must connect the private storage before uploading or downloading POCs.</p>}
        {creating && metadata && <CreatePoc boards={metadata.boards.filter(board => !board.archived)} cancel={() => setCreating(false)} created={id => { setCreating(false); go(id); }} />}
        <div className="board-toolbar-row poc-tools"><label className="board-search board-search-wide"><Search size={14} aria-hidden="true" /><input type="search" aria-label="Find a POC" value={search} placeholder="Search POCs" onChange={e => setSearch(e.target.value)} /></label></div>
        {loading && !listing && <ListSkeleton cards rows={6}/>}
        {!loading && !readError && listing?.data.length === 0 && <p className="poc-empty">{search ? "No POCs match that title." : "No POCs yet."}</p>}
        <ul className="poc-grid">{listing?.data.map(poc => <li key={poc.id}><a className="poc-card" href={`/pocs?poc=${poc.id}`} onClick={e => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); go(poc.id); }}>
            {poc.current_revision && poc.entrypoint ? <PocThumbnail pocId={poc.id} version={poc.current_revision} page={poc.entrypoint} title={poc.title} /> : <div className="poc-thumb" aria-hidden="true"><span>{poc.current_revision ? "Source only, no preview" : "Nothing checked in yet"}</span></div>}
            <div className="poc-card-body"><strong>{poc.title}</strong><span>{poc.board_name}{poc.current_revision ? `, version ${poc.current_revision}` : ""}</span>{poc.current_revision > 0 && <span>{plural(poc.page_count, "page")}, {size(poc.total_bytes)}. Updated {formatDate(poc.updated_at)}{poc.actor_name ? ` by ${poc.actor_name}` : ""}</span>}</div>
        </a></li>)}</ul>
        {(offset > 0 || listing?.nextOffset != null) && <div className="board-toolbar"><Button variant="outline" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 50))}>Previous POCs</Button><Button variant="outline" disabled={listing?.nextOffset == null} onClick={() => setOffset(listing!.nextOffset!)}>Next POCs</Button></div>}
        <AgentNotes />
    </main>;
}

function CreatePoc({ boards, cancel, created }: { boards: Listing["boards"]; cancel: () => void; created: (id: string) => void }) {
    const [boardId, setBoardId] = useState(boards[0]?.id ?? ""), [title, setTitle] = useState(""), [description, setDescription] = useState(""), [error, setError] = useState("");
    return <form className="pact-form" onSubmit={async e => { e.preventDefault(); try { created((await api<Poc>("pocs.create", { boardId, title, description, idempotencyKey: operationKey() })).id); } catch (e) { setError(e instanceof Error ? e.message : "Cannot create POC"); } }}>
        <h2>New POC</h2><p role="alert">{error}</p>
        <label>Board<select required value={boardId} onChange={e => setBoardId(e.target.value)}>{boards.map(board => <option key={board.id} value={board.id}>{board.name}</option>)}</select></label>
        <label>POC title<input required value={title} onChange={e => setTitle(e.target.value)} /></label>
        <label>Description<textarea value={description} onChange={e => setDescription(e.target.value)} /></label>
        <div className="board-toolbar"><Button disabled={!boardId}>Create POC</Button><Button type="button" variant="outline" onClick={cancel}>Cancel</Button></div>
    </form>;
}

function PocDetail({ pocId, initialVersion, initialPage, editor, storageReady, archived, back }: { pocId: string; initialVersion: number | null; initialPage: string | null; editor: boolean; storageReady: boolean; archived: (boardId: string) => boolean; back: () => void }) {
    const [poc, setPoc] = useState<Detail>(), [error, setError] = useState(""), [revision, setRevision] = useState(initialVersion), [page, setPage] = useState(initialPage), [checkingIn, setCheckingIn] = useState(false), [editing, setEditing] = useState(false);
    const load = useCallback(async () => {
        const detail = await api<Detail>("pocs.get", { pocId });
        // A pinned link may name a version older than the first history page.
        if (initialVersion && initialVersion < detail.current_revision && !detail.versions.some(item => item.revision === initialVersion)) {
            const older = await api<Detail>("pocs.get", { pocId, offset: detail.current_revision - initialVersion });
            const pinned = older.versions.find(item => item.revision === initialVersion);
            if (pinned) detail.versions.push(pinned);
        }
        setPoc(detail); return detail;
    }, [pocId, initialVersion]);
    useEffect(() => { void load().catch(e => setError(e instanceof Error ? e.message : "Cannot open POC")); }, [load]);
    const version = poc?.versions.find(item => item.revision === (revision ?? poc.current_revision));
    const current = page && version?.pages.includes(page) ? page : version?.entrypoint ?? null;
    // Keep the address shareable: it always names the version and page on screen.
    useEffect(() => { if (!version) return; const params = new URLSearchParams({ poc: pocId, version: String(version.revision), ...(current ? { page: current } : {}) }); window.history.replaceState(null, "", `/pocs?${params}`); }, [pocId, version, current]);
    const choose = (next: number) => { setRevision(next); setPage(null); };
    return <>
        <button type="button" className="back-link" onClick={back}><ArrowLeft size={15} aria-hidden />All POCs</button>
        <p role="alert">{error}</p>
        {!poc && !error && <ListSkeleton detail />}
        {poc && <>
            <PageHeader title={poc.title} meta={poc.board_name} lede={poc.description || undefined} actions={<>
                    {version && current && <Button onClick={() => openPocWindow(poc.id, version.revision, current).catch(e => setError(e instanceof Error ? e.message : "Cannot open the POC"))}><ExternalLink aria-hidden />Open in new window</Button>}
                    {version && <Button asChild variant="outline"><a href={`/api/pocs/${poc.id}/versions/${version.revision}/archive`}><Download aria-hidden />Download version {version.revision}</a></Button>}
                    {editor && !archived(poc.board_id) && <Button variant="outline" aria-expanded={editing} onClick={() => setEditing(!editing)}><Pencil aria-hidden />Edit details</Button>}
                    {editor && !archived(poc.board_id) && <Button variant="outline" aria-expanded={checkingIn} onClick={() => setCheckingIn(!checkingIn)}><Upload aria-hidden />Check in new version</Button>}
                </>}>
                {version && <p className="poc-meta">Version {version.revision}{version.revision === poc.current_revision ? " (current)" : ` of ${poc.current_revision}`}, checked in {formatDate(version.created_at)} by {version.actor_name}. {plural(version.pages.length, "page")}, {plural(version.file_count, "file")}, {size(version.total_bytes)}</p>}
            </PageHeader>
            {editing && <EditDetails poc={poc} done={async () => { setEditing(false); await load(); }} cancel={() => setEditing(false)} />}
            {checkingIn && <CheckIn poc={poc} storageReady={storageReady} done={async () => { setCheckingIn(false); const detail = await load(); choose(detail.current_revision); }} cancel={() => setCheckingIn(false)} />}
            {!version && <p className="poc-empty">Nothing is checked in yet. Build the project locally, then check in its ZIP.</p>}
            {version && (current ? <div className={`poc-workbench${version.pages.length > 1 ? "" : " single"}`}>
                {version.pages.length > 1 && <nav className="poc-pages" aria-label="Pages"><h2>Pages <span>{version.pages.length}</span></h2><ul>{version.pages.map(path => <li key={path}><button type="button" aria-current={path === current ? "page" : undefined} onClick={() => setPage(path)} title={path}>{pageLabel(path)}{path === version.entrypoint && <em>Start</em>}</button></li>)}</ul></nav>}
                <PocStage pocId={poc.id} version={version.revision} page={current} title={`${poc.title} version ${version.revision}`} />
            </div> : <p className="poc-empty">Version {version.revision} was checked in as source only, without a page to show. Download it to see the files.</p>)}
            <section className="poc-versions" aria-label="Versions"><h2>Versions</h2><ol>{poc.versions.map(item => <li key={item.revision} className={item.revision === version?.revision ? "selected" : undefined}>
                <div><h3>Version {item.revision}</h3><p>{item.summary}</p><span>{formatDate(item.created_at)} by {item.actor_name}. {plural(item.pages.length, "page")}, {size(item.total_bytes)}</span></div>
                <div className="board-toolbar">{item.revision === version?.revision ? <span className="poc-showing">Showing</span> : <Button variant="outline" onClick={() => choose(item.revision)}>View version {item.revision}</Button>}<a href={`/api/pocs/${poc.id}/versions/${item.revision}/archive`}>Download version {item.revision}</a></div>
            </li>)}</ol>{poc.nextOffset !== null && <Button variant="outline" onClick={async () => { const more = await api<Detail>("pocs.get", { pocId: poc.id, offset: poc.nextOffset }); setPoc({ ...poc, versions: [...poc.versions, ...more.versions.filter(item => !poc.versions.some(held => held.revision === item.revision))].sort((a, b) => b.revision - a.revision), nextOffset: more.nextOffset }); }}>Older versions</Button>}</section>
            <AgentNotes />
        </>}
    </>;
}

/** One page of one version at a chosen device width. */
export function PocStage({ pocId, version, page, title, fill }: { pocId: string; version: number; page: string; title: string; fill?: boolean }) {
    const [url, setUrl] = useState(""), [error, setError] = useState(""), [device, setDevice] = useState<Device>("desktop");
    const open = useCallback(async () => { setError(""); try { setUrl(await pocPreviewUrl(pocId, version, page)); } catch (e) { setUrl(""); setError(e instanceof Error ? e.message : "Preview unavailable"); } }, [pocId, version, page]);
    useEffect(() => { void open(); }, [open]);
    const width = deviceWidths[device];
    return <section className={`poc-stage${fill ? " fill" : ""}`} aria-label="Preview">
        <div className="poc-stage-bar"><strong title={page}>{pageLabel(page)}</strong>
            <div className="view-tabs" role="group" aria-label="Screen size">{([["desktop", Monitor], ["tablet", Tablet], ["phone", Smartphone]] as const).map(([name, Icon]) => <Button key={name} variant="outline" size="sm" aria-pressed={device === name} onClick={() => setDevice(name)}><Icon aria-hidden />{name[0].toUpperCase() + name.slice(1)}</Button>)}</div>
            <Button variant="ghost" size="sm" onClick={() => void open()}><RotateCw aria-hidden />Reload</Button>
            <CopyPocLink pocId={pocId} version={version} page={page} />
            <Button variant="ghost" size="sm" onClick={() => openPocWindow(pocId, version, page).catch(e => setError(e instanceof Error ? e.message : "Cannot open the page"))}><ExternalLink aria-hidden />Open page in new window</Button>
        </div>
        {error && <p role="alert">{error}</p>}
        <p className="poc-embed-note">Preview access lasts one hour. Reload renews it. Use Copy PACT link to share this version and page with someone who has access.</p>
        <div className="poc-stage-canvas">{url && <PocPreviewFrame key={url} title={title} url={url} style={{ width: width ?? "100%", height: "100%", border: 0 }} />}</div>
    </section>;
}

/** Title and description only, through pocs.update. The files and versions are untouched. */
function EditDetails({ poc, done, cancel }: { poc: Detail; done: () => Promise<void>; cancel: () => void }) {
    const [title, setTitle] = useState(poc.title), [description, setDescription] = useState(poc.description), [error, setError] = useState(""), [busy, setBusy] = useState(false);
    // One key per edit, so a retried save after a dropped response replays rather than conflicting.
    const [attempt, setAttempt] = useState<{ body: string; key: string }>();
    return <form className="pact-form poc-checkin" onSubmit={async e => {
        e.preventDefault(); setBusy(true); setError("");
        try {
            const body = JSON.stringify({ title, description, version: poc.metadata_version });
            const key = attempt?.body === body ? attempt.key : operationKey(); setAttempt({ body, key });
            await api("pocs.update", { pocId: poc.id, expectedMetadataVersion: poc.metadata_version, title, description, idempotencyKey: key });
            await done();
        } catch (e) { setError(e instanceof Error ? e.message : "Cannot save the POC details"); } finally { setBusy(false); }
    }}>
        <h2>Edit details</h2>
        <p>Change the title and description. The checked-in files and versions stay as they are.</p>
        <p role="alert">{error}</p>
        <label>POC title<input required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} /></label>
        <label>Description<textarea maxLength={5000} rows={6} value={description} onChange={e => setDescription(e.target.value)} /></label>
        <div className="board-toolbar"><Button disabled={busy || !title.trim()}>{busy ? "Saving…" : "Save details"}</Button><Button type="button" variant="outline" onClick={cancel}>Cancel</Button></div>
    </form>;
}

function CheckIn({ poc, storageReady, done, cancel }: { poc: Detail; storageReady: boolean; done: () => Promise<void>; cancel: () => void }) {
    const [file, setFile] = useState<File>(), [summary, setSummary] = useState(""), [entrypoint, setEntrypoint] = useState(""), [base, setBase] = useState(String(poc.current_revision)), [error, setError] = useState(""), [busy, setBusy] = useState(false);
    const [retry, setRetry] = useState<{ file: File; query: string; key: string }>();
    return <form className="pact-form poc-checkin" onSubmit={async e => {
        e.preventDefault(); if (!file) return; setBusy(true); setError("");
        try {
            const query = new URLSearchParams({ summary, base }); if (entrypoint.trim()) query.set("entrypoint", entrypoint.trim());
            const key = retry?.file === file && retry.query === query.toString() ? retry.key : operationKey(); setRetry({ file, query: query.toString(), key });
            const response = await fetch(`/api/pocs/${poc.id}/checkin?${query}`, { method: "POST", headers: { "Content-Type": "application/zip", "Idempotency-Key": key }, body: file });
            const body = await response.json().catch(() => ({})); if (!response.ok) throw new Error(body.error?.message ?? "Check-in failed");
            await done();
        } catch (e) { setError(e instanceof Error ? e.message : "Check-in failed"); } finally { setBusy(false); }
    }}>
        <h2>Check in a new version</h2>
        <p>Upload the whole project as a ZIP. PACT stores and shows every file exactly as uploaded and adds nothing to it. Up to 25 MB zipped, 100 MB unzipped and 2,000 files.</p>
        <p role="alert">{error}</p>
        <label>Complete POC ZIP<input type="file" accept=".zip,application/zip" required onChange={e => setFile(e.target.files?.[0])} /></label>
        <label>What changed?<input required value={summary} onChange={e => setSummary(e.target.value)} /></label>
        <label>Start page (optional)<input value={entrypoint} placeholder="index.html, or the first page if there is none" onChange={e => setEntrypoint(e.target.value)} /></label>
        <label>Version you started from<input type="number" min={0} required value={base} onChange={e => setBase(e.target.value)} /></label>
        <div className="board-toolbar"><Button disabled={busy || !file || !storageReady}>{busy ? "Checking in…" : "Check in"}</Button><Button type="button" variant="outline" onClick={cancel}>Cancel</Button></div>
    </form>;
}

function AgentNotes() {
    return <details className="poc-agent-notes"><summary>For agents: checkout and check-in</summary><p>Use pocs.list, pocs.get and pocs.checkout to find a POC and its download path. Transfer complete ZIPs over authenticated HTTP; do not edit individual POC files through MCP. Upload only the project's own files: PACT needs no index page, manifest or metadata file, and adds none. Downloads contain exactly the checked-in files, with the version in the X-PACT-Revision header. Check in with base set to the version you started from, or 0 for a new POC.</p><p>There are no locks or approval queue. If someone checks in first, download their version and reconcile locally. Checking in never approves wiki changes.</p></details>;
}
