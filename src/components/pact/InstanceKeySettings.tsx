"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/settings/kit";
import { api, operationKey } from "./api";

/** The project's prefix, worn by every key this instance issues. A task key is the project prefix,
 *  then the board's own prefix, then the number; a decision key is the project prefix and DECI. */
export function InstanceKeySettings({ boardPrefix }: { boardPrefix: string }) {
    const [prefix, setPrefix] = useState(""), [saved, setSaved] = useState(""), [version, setVersion] = useState(0), [error, setError] = useState(""), [notice, setNotice] = useState(""), [busy, setBusy] = useState(false);
    useEffect(() => { void api<{ keyPrefix: string; version: number }>("instance.settings").then(r => { setPrefix(r.keyPrefix); setSaved(r.keyPrefix); setVersion(r.version); }).catch(e => setError(e.message)); }, []);
    const save = async (event: React.FormEvent) => {
        event.preventDefault(); setBusy(true); setError(""); setNotice("");
        try {
            const r = await api<{ keyPrefix: string; version: number }>("instance.configure", { keyPrefix: prefix, expectedVersion: version, idempotencyKey: operationKey() });
            setPrefix(r.keyPrefix); setSaved(r.keyPrefix); setVersion(r.version); setNotice("Saved. Every existing key was renamed to match.");
        } catch (e) { setError(e instanceof Error ? e.message : "The prefix was not saved. Try again."); }
        finally { setBusy(false); }
    };
    return <form onSubmit={save} aria-label="Project key prefix">
        {error && <p role="alert">{error}</p>}
        <Field label="Project prefix" optional hint="Up to 12 letters or digits."><input value={prefix} onChange={e => { setPrefix(e.target.value.toUpperCase()); setNotice(""); }} maxLength={12} pattern="[A-Z0-9]*" placeholder="ACME" className="is-short" /></Field>
        <p className="key-example">A task on a board prefixed {boardPrefix} reads <strong>{prefix}{boardPrefix}-30</strong>, and a decision reads <strong>{prefix}DECI-1</strong>.</p>
        {prefix !== saved && <p className="form-note">Saving renames every existing key. The numbers stay the same.</p>}
        <div className="set-actions"><Button disabled={busy || !version || prefix === saved}>{busy ? "Saving..." : "Save prefix"}</Button>{notice && <span role="status">{notice}</span>}</div>
    </form>;
}
