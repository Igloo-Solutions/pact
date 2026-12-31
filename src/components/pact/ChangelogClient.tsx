"use client";
import { PageHeader } from "./PageHeader";
import { useCallback, useEffect, useRef, useState } from "react";
import { ListSkeleton } from "./Loading";
import { useSearchParams } from "next/navigation";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CHANGE_LABELS, type ReleasePage } from "@/modules/releases/catalog";
import { api } from "./api";

export function ChangelogClient() {
    const version = useSearchParams().get("version");
    const [page, setPage] = useState<ReleasePage | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState("");
    const generation = useRef(0);
    const load = useCallback(async (offset = 0) => {
        const request = ++generation.current; setLoading(true);
        try {
            const result = await api<ReleasePage>("releases.list", { ...(version ? { version } : {}), offset });
            if (generation.current === request) {
                setPage(current => offset && current ? { ...result, data: [...current.data, ...result.data] } : result); setError("");
            }
        } catch (e) { if (generation.current === request) setError(e instanceof Error ? e.message : "Could not load the changelog"); }
        finally { if (generation.current === request) setLoading(false); }
    }, [version]);
    useEffect(() => { setPage(null); void load(); return () => { generation.current++; }; }, [load]);
    return <main className="pact-page changelog-page"><PageHeader title="Changelog" lede={<>What changed in PACT.{page && <> This workspace is running version <strong>{page.currentVersion}</strong>{page.currentCommit && <>, build <code>{page.currentCommit}</code></>}.</>}</>} />
        {version && <p><a href="/changelog">View all versions</a></p>}
        {error && <p role="alert" className="notification-error">{error} <Button variant="outline" onClick={() => void load()}>Retry</Button></p>}
        {!page && loading && <ListSkeleton />}
        {page && !page.data.length && <p>No release notes for this version.</p>}
        {page?.data.map(release => <article className="changelog-entry" key={release.version} id={`version-${release.version}`}>
            <header><span className="changelog-version"><History size={17} aria-hidden="true" />v{release.version}</span>{release.current && <span className="changelog-current">Current version</span>}</header>
            <h2>{release.title}</h2>{release.observedAt && <p className="changelog-date">First observed on this workspace <time dateTime={release.observedAt}>{new Date(release.observedAt).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}</time></p>}
            {Object.entries(CHANGE_LABELS).map(([key, label]) => {
                const changes = release.changes.filter(change => change.type === key);
                return changes.length ? <section key={key}><h3>{label}</h3><ul>{changes.map((change, i) => <li key={i}>{change.text}</li>)}</ul></section> : null;
            })}
        </article>)}
        {page?.nextOffset !== null && page?.nextOffset !== undefined && <Button variant="outline" disabled={loading} onClick={() => void load(page.nextOffset!)}>Load older versions</Button>}
    </main>;
}
