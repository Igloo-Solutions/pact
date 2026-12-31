"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, BookOpen, FileText, Search } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "./ui/dialog";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { api } from "./pact/api";

type Hit = {id:string;title:string;revision:number;classification:string;kind:string;href:string;excerpt:string};
export function WorkspaceSearch() {
    const [open, setOpen] = useState(false), [query, setQuery] = useState(""), [hits, setHits] = useState<Hit[]>([]), [loading, setLoading] = useState(false), [error, setError] = useState("");
    useEffect(() => {
        const key = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") { event.preventDefault(); setOpen(value => !value); } };
        window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
    }, []);
    useEffect(() => {
        if (!open || !query.trim()) { setHits([]); setLoading(false); setError(""); return; }
        let active = true;
        setLoading(true); setError("");
        const timer = setTimeout(() => {
            void api<{data:Hit[]}>("context.search", {query:query.trim(),filter:"knowledge",limit:12})
                .then(result => {if(active)setHits(result.data);})
                .catch(e => { if (active) { setHits([]); setError(e instanceof Error ? e.message : "Search failed. Try again."); } })
                .finally(() => { if (active) setLoading(false); });
        }, 250);
        return () => { active = false; clearTimeout(timer); };
    }, [query, open]);
    return <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild><Button variant="outline" className="workspace-search-trigger" aria-label="Search knowledge and sources"><Search size={15} /><span>Search documents...</span><kbd>Ctrl K</kbd></Button></DialogTrigger>
        <DialogContent className="workspace-search-dialog"><DialogTitle>Search the workspace</DialogTitle><DialogDescription>Find documents and the source material behind them.</DialogDescription>
            <Input aria-label="Search knowledge and sources" placeholder="Search by topic, phrase, or title..." value={query} onChange={event => setQuery(event.target.value)} />
            <div className="search-results" aria-live="polite">{error ? <p role="alert">{error}</p> : loading ? <p>Searching...</p> : !query.trim() ? <p>Search current documents and source material.</p> : hits.length === 0 ? <p>No matches for &quot;{query}&quot;.</p> : hits.map(hit => <Link key={`${hit.kind}:${hit.id}:${hit.revision}`} onClick={() => setOpen(false)} href={hit.href}>{hit.kind === "record" ? <BookOpen size={17} /> : <FileText size={17} />}<span><strong>{hit.title}</strong><small>{hit.kind === "record" ? hit.classification ?? "Draft record" : "Source evidence"} · Revision {hit.revision}</small></span><ArrowUpRight size={14} /></Link>)}</div>
        <Link href={`/search?q=${encodeURIComponent(query)}`} onClick={()=>setOpen(false)}>All results and filters</Link>
        </DialogContent>
    </Dialog>;
}
