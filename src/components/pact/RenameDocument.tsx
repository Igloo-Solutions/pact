"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api, operationKey, SaveError } from "./api";
import { DocumentComparisons, DocumentFindings } from "./DocumentPreflight";
import type { SubjectPreflight } from "@/modules/context/preflight";
import type { ComparedRecord } from "@/lib/document-comparisons";

export function RenameDocument({ record, reload }: {
    record: { id: string; title: string; metadata_version: number }; reload: () => Promise<void>;
}) {
    const [title, setTitle] = useState(record.title), [compared, setCompared] = useState<ComparedRecord[]>([]);
    const [checked, setChecked] = useState<{ key: string; result: SubjectPreflight }>();
    const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(false), [stale, setStale] = useState(false);
    useEffect(() => { setTitle(record.title); setCompared([]); setChecked(undefined); setStale(false); setError(""); }, [record.id, record.title, record.metadata_version]);
    const input = { recordId: record.id, title: title.trim(), expectedMetadataVersion: record.metadata_version, comparedRecords: compared };
    const key = JSON.stringify(input);
    const check = async () => {
        setBusy(true); setError(""); setSaved(false);
        try { setChecked({ key, result: await api<SubjectPreflight>("context.rename_preflight", input) }); }
        catch (err) { setError(err instanceof Error ? err.message : "Could not check the title"); setStale(err instanceof SaveError && err.code === "VERSION_CONFLICT"); }
        finally { setBusy(false); }
    };
    const save = async (event: React.FormEvent) => {
        event.preventDefault(); setBusy(true); setError(""); setSaved(false);
        try { await api("context.rename", { ...input, idempotencyKey: operationKey() }); setSaved(true); await reload(); }
        catch (err) {
            setError(err instanceof Error ? err.message : "Could not save the title");
            const details = err instanceof SaveError ? err.details as { preflight?: SubjectPreflight; currentMetadataVersion?: number } | undefined : undefined;
            if (details?.preflight) setChecked({ key, result: details.preflight });
            setStale(details?.currentMetadataVersion !== undefined);
        } finally { setBusy(false); }
    };
    return <details className="document-update"><summary>Rename this document</summary>
        <form className="pact-form" onSubmit={save}>
            <p>Use a stable subject name. The title changes everywhere this document is linked. Its wording and existing approvals stay valid, and title changes remain in history.</p>
            <label>Document title<input required maxLength={500} value={title} onChange={e => { setTitle(e.target.value); setCompared([]); setSaved(false); }}/></label>
            <div className="board-toolbar">
                <Button type="button" variant="outline" disabled={busy || !title.trim() || title.trim() === record.title || stale} onClick={() => void check()}>Check title</Button>
                <Button disabled={busy || stale || checked?.key !== key || !checked?.result.allowed || title.trim() === record.title}>Save title</Button>
            </div>
            {checked?.result && <div className="document-preflight">
                <DocumentFindings findings={checked.result.findings}/>
                <DocumentComparisons preflight={checked.result} comparedRecords={compared} purpose="title" onRecheck={() => void check()} onCompare={(recordId, revision, on, reference) => setCompared(refs => [...refs.filter(ref => ref.recordId !== recordId), ...(on ? [reference ?? { recordId, revision }] : [])])}/>
            </div>}
            {error && <p role="alert">{error}</p>}
            {stale && <Button type="button" variant="outline" onClick={() => void reload()}>Reload document</Button>}
            {saved && <p role="status">Document title saved.</p>}
        </form>
    </details>;
}
