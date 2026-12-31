"use client";
import { PageHeader } from "./PageHeader";
import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowRight, CircleAlert, CircleHelp, GitPullRequest, Globe } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useViewParams } from "@/lib/view-params";
import type { ArchitectureResult } from "@/modules/context/architecture";
import { ARCHITECTURE_FENCE, inEnvironment } from "@/lib/architecture-block";
import { api, operationKey } from "./api";
import { ListSkeleton } from "./Loading";
import { useWorkspace } from "./workspace-data";
import { useOperation } from "./useOperation";

type Ready = Extract<ArchitectureResult, { state: "ready" }>;
type DocumentRow = { id: string; title: string; archived_at?: string | null };
const formatDay = (day: string) => new Date(`${day.slice(0, 10)}T00:00:00`).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

/** What the project is built from, where each part runs and how the parts connect: one environment at a time, grouped by
 *  the company that hosts it. The words come from one reviewed document; PACT adds only what it can check itself. */
export function ArchitectureClient() {
    const { data, error, loading, load } = useOperation<ArchitectureResult>("context.architecture", {});
    const admin = useWorkspace().me.role === "admin";
    return <main className="pact-page architecture-page">
        <PageHeader title="Architecture" lede={data?.state === "ready" ? data.summary : "What this project is built from, where each part runs and how the parts connect."} />
        {error && <p role="alert">{error} <Button variant="outline" size="xs" onClick={() => void load()}>Try again</Button></p>}
        {loading && !data && <ListSkeleton rows={4} />}
        {data?.state === "ready" && <ArchitectureMapView data={data} />}
        {data?.state === "invalid" && <section className="arch-notice" role="alert" aria-label="The map cannot be read"><CircleAlert size={16} aria-hidden="true" /><div>
            <strong>The map in <Link href={data.document.href}>{data.document.title}</Link> cannot be read</strong>
            <ul>{data.problems.map(p => <li key={p}>{p}</li>)}</ul><p>Propose a correction to that document. This page comes back once it is applied.</p>
        </div></section>}
        {data?.state === "unconfigured" && <Start template={data.template} admin={admin} />}
        {data && admin && <ChooseDocument key={data.settingsVersion} current={data.state === "unconfigured" ? null : { id: data.document.recordId, title: data.document.title }} version={data.settingsVersion} onSaved={load} />}
    </main>;
}

function ArchitectureMapView({ data }: { data: Ready }) {
    const [params, setParams] = useViewParams();
    const wanted = params.get("environment"), environment = data.environments.find(e => e.id === wanted) ?? data.environments[0];
    const name = useMemo(() => new Map(data.components.map(c => [c.id, c.name])), [data.components]);
    const evidence = useMemo(() => new Map(data.repositories?.map(r => [r.repository.toLowerCase(), r])), [data.repositories]);
    const { placements: here, connections, homeless, notInEnvironment } = inEnvironment(data, environment.id);
    // Two environments may share a name; the id then tells them apart.
    const label = (e: Ready["environments"][number]) => data.environments.filter(x => x.name.toLowerCase() === e.name.toLowerCase()).length > 1 ? `${e.name} (${e.id})` : e.name;
    const providers = [...new Set(here.map(p => p.provider))];
    const part = (id: string, placements: Ready["placements"], first: boolean) => {
        const c = data.components.find(x => x.id === id)!;
        const uses = connections.filter(x => x.from === id), usedBy = connections.filter(x => x.to === id);
        return <li key={id} id={first ? `part-${id}` : undefined} className="arch-part">
            <div className="arch-what"><h3>{c.name}</h3>{c.kind && <span className="arch-kind">{c.kind}</span>}<p>{c.purpose}</p></div>
            <div className="arch-where">{placements.map((p, i) => <div key={i}>
                {(p.resource || p.region) && <p>{[p.resource, p.region].filter(Boolean).join(", ")}</p>}
                {p.hostnames.map(h => <p key={h} className="arch-host"><Globe size={12} aria-hidden="true" /><code>{h}</code></p>)}
                {p.note && <p className="muted">{p.note}</p>}
            </div>)}
                {c.repositories.map(r => { const e = evidence.get(r.repository.toLowerCase()); return <p key={r.repository} className="arch-repo"><GitPullRequest size={12} aria-hidden="true" /><span><a href={`https://github.com/${r.repository}`} rel="noreferrer">{r.repository}</a>{r.paths.length > 0 && <> in <code>{r.paths.join(", ")}</code></>}{data.githubConfigured && e && !e.connected && <span className="muted"> (not connected)</span>}</span></p>; })}
            </div>
            <div className="arch-links">
                {uses.length > 0 && <dl><dt>Uses</dt>{uses.map((x, i) => <dd key={i}><a href={`#part-${x.to}`}>{name.get(x.to)}</a>: <span>{x.purpose}</span></dd>)}</dl>}
                {usedBy.length > 0 && <dl><dt>Used by</dt>{usedBy.map((x, i) => <dd key={i}><a href={`#part-${x.from}`}>{name.get(x.from)}</a></dd>)}</dl>}
            </div>
        </li>;
    };
    const group = (title: string, ids: string[], note?: string) => <section key={note ? "no-home" : `host-${title}`} className="arch-group" aria-label={title}>
        <h2>{title}<span className="tab-count">{ids.length}</span></h2>{note && <p className="muted">{note}</p>}
        <ul>{ids.map(id => part(id, note ? [] : here.filter(p => p.component === id && p.provider === title), note ? true : here.find(p => p.component === id)?.provider === title))}</ul></section>;
    return <>
        <p className="arch-source">From <Link href={data.document.href}>{data.document.title}</Link>, version {data.document.revision}. Checked {formatDay(data.verifiedOn)} by {data.maintainer}.{data.document.openDecisions > 0 ? ` ${data.document.openDecisions === 1 ? "A change is" : `${data.document.openDecisions} changes are`} waiting to be decided.` : ""}</p>
        {(data.gaps.length > 0 || data.unknowns.length > 0) && <section className="arch-notice" aria-label="Check before relying on this"><CircleAlert size={16} aria-hidden="true" /><div>
            {data.gaps.length > 0 && <><strong>Check before relying on this</strong><ul>{[...new Set(data.gaps)].map(g => <li key={g}>{g}</li>)}</ul></>}
            {data.unknowns.length > 0 && <><strong>Not known yet</strong><ul>{data.unknowns.map(u => <li key={u}>{u}</li>)}</ul></>}
        </div></section>}
        {data.environments.length > 1 && <div className="arch-environments" role="group" aria-label="Environment">{data.environments.map(e => <button key={e.id} type="button" aria-pressed={e.id === environment.id} onClick={() => setParams({ environment: e.id === data.environments[0].id ? null : e.id })}>{label(e)}</button>)}</div>}
        {(environment.purpose || data.environments.length === 1) && <p className="arch-purpose">{data.environments.length > 1 ? environment.purpose : <><strong>{environment.name}</strong>{environment.purpose && `: ${environment.purpose}`}</>}</p>}
        {here.length === 0 && <p className="empty-state">The map does not place anything in {label(environment)} yet.</p>}
        {providers.map(p => group(p, [...new Set(here.filter(x => x.provider === p).map(x => x.component))]))}
        {homeless.length > 0 && group("Home not recorded", homeless.map(c => c.id), "The map names these parts without saying where they run.")}
        {notInEnvironment.length > 0 && <p className="muted arch-elsewhere">Not in {label(environment)}: {notInEnvironment.join(", ")}.</p>}
        {data.documents.length > 0 && <section className="arch-documents" aria-label="Documents it cites"><h2>Read more</h2><ul>{data.documents.map((d, i) => <li key={i}>{d.href ? <Link href={d.href}>{d.title}</Link> : <span>A document that is not in PACT</span>}{d.about && <span className="muted"> {d.about}</span>}{d.status === "superseded" && <span className="muted"> (has changed since this map was written)</span>}{d.status === "archived" && <span className="muted"> (archived)</span>}{d.status === "missing" && d.href && <span className="muted"> (the cited version is not in PACT)</span>}</li>)}</ul></section>}
        <p className="muted arch-foot">This is what the team recorded. PACT does not check the running systems.</p>
    </>;
}

/** Nobody has written the map: what it is for and how to begin, with the block to copy. */
function Start({ template, admin }: { template: string; admin: boolean }) {
    const [copied, setCopied] = useState("");
    const prompt = `Write this project's architecture map for PACT. Look through the repositories, hosting and settings you can reach, and list as unknowns anything you could not confirm. Never include passwords, keys or connection strings. Propose a document that explains the architecture in plain words and contains this block, filled in with what you found:\n\n${template}`;
    return <section className="arch-start" aria-label="Start the map">
        <h2><CircleHelp size={16} aria-hidden="true" />Nobody has written the map yet</h2>
        <p>Once it exists, people see it here and agents read all of it in one call, so nobody has to ask where something runs or which repository it lives in. It is an ordinary document: reviewed, versioned and changed like the rest of the wiki.</p>
        <ol>
            <li>Give an agent the prompt below. It looks at the code and hosting it can reach and proposes the document.</li>
            <li>Read the proposal and decide it, like any other document.</li>
            <li>{admin ? "Choose that document at the bottom of this page." : "Ask an administrator to choose that document on this page."}</li>
        </ol>
        <Button onClick={() => void navigator.clipboard.writeText(prompt).then(() => { setCopied("Copied"); window.setTimeout(() => setCopied(""), 1600); }, () => setCopied("Copying was blocked. Open the prompt below and copy it."))}>{copied === "Copied" ? copied : "Copy the prompt"}</Button>
        {copied && copied !== "Copied" && <p role="status">{copied}</p>}
        <details><summary>See the prompt</summary><pre>{prompt}</pre></details>
    </section>;
}

function ChooseDocument({ current, version, onSaved }: { current: { id: string; title: string } | null; version: number; onSaved: () => Promise<void> }) {
    const [documents, setDocuments] = useState<DocumentRow[] | null>(null), [picked, setPicked] = useState(current?.id ?? ""), [busy, setBusy] = useState(false), [error, setError] = useState("");
    // Only a document that holds a map can be chosen, so only those are listed, however large the wiki is.
    const read = () => { if (!documents) void api<DocumentRow[]>("context.read", { area: "records", summary: true, limit: 200, sort: "title", search: "```" + ARCHITECTURE_FENCE }).then(setDocuments).catch(() => setError("The documents could not be read. Reload the page and try again.")); };
    const save = async () => {
        setBusy(true); setError("");
        try { await api("instance.set_architecture", { recordId: picked || null, expectedVersion: version, idempotencyKey: operationKey() }); await onSaved(); }
        catch (e) { setError(e instanceof Error ? e.message : "That did not go through."); } finally { setBusy(false); }
    };
    return <details className="arch-choose" onToggle={e => { if (e.currentTarget.open) read(); }}>
        <summary>{current ? "Use a different document" : "Choose the document that holds the map"}</summary>
        <form onSubmit={e => { e.preventDefault(); void save(); }}>
            <label htmlFor="arch-document">Document</label>
            <select id="arch-document" value={picked} disabled={!documents || busy} onChange={e => setPicked(e.target.value)}>
                <option value="">{documents ? "None" : "Loading documents..."}</option>{current && documents && !documents.some(d => d.id === current.id) && <option value={current.id}>{current.title} (in use)</option>}{documents?.map(d => <option key={d.id} value={d.id}>{d.title}</option>)}
            </select>
            <Button type="submit" variant="outline" disabled={busy || !documents || picked === (current?.id ?? "")}>{picked ? "Use this document" : "Use no document"}<ArrowRight size={14} aria-hidden="true" /></Button>
        </form>
        {!current && documents?.length === 0 && <p className="muted">No document holds a map yet. One appears here once its wording is approved.</p>}
        {error && <p role="alert">{error}</p>}
    </details>;
}
