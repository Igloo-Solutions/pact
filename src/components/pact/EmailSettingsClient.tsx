"use client";
import { useCallback, useEffect, useState } from "react";
import { CheckRow, SaveStatus, SwitchRow } from "@/components/settings/kit";
import { api } from "./api";
import { NOTIFICATION_CHOICES } from "@/modules/notifications/contracts";

type Category = "assigned" | "offered" | "mentioned" | "comments" | "updates" | "decisions" | "digest";
type Settings = { enabled: boolean; version: number; available: boolean } & Record<Category, boolean>;

/** A person's own email choices. Each switch saves as it changes; the inbox in the app is unaffected.
 *  Only the daily summary starts on. Offer emails are opt-in. */
export function EmailSettingsClient() {
    const [settings, setSettings] = useState<Settings | null>(null), [status, setStatus] = useState(""), [error, setError] = useState(""), [saving, setSaving] = useState(false);
    useEffect(() => { api<Settings>("notifications.email_settings").then(setSettings).catch(e => setError(e instanceof Error ? e.message : "Could not load your email settings")); }, []);
    async function change(patch: Partial<Settings>) {
        if (!settings || saving) return;
        const previous = settings;
        setSettings({ ...settings, ...patch }); setStatus(""); setError(""); setSaving(true);
        try { setSettings(await api<Settings>("notifications.configure_email", { ...patch, expectedVersion: settings.version })); setStatus("Saved"); }
        catch (e) { setSettings(previous); setStatus(""); setError(e instanceof Error ? e.message : "That was not saved. Try again."); }
        finally { setSaving(false); }
    }
    const clear = useCallback(() => { setStatus(""); setError(""); }, []);
    if (!settings) return <p role={error ? "alert" : undefined} className="muted">{error || "Loading your email settings…"}</p>;
    return <>
        {!settings.available && <p className="form-note">This workspace does not send email yet. Your choices are kept, and start working when an administrator turns email on.</p>}
        <SwitchRow role="switch" label="Email me about my work" hint="Off stops every email. The app is not affected." checked={settings.enabled} disabled={saving} onChange={e => void change({ enabled: e.target.checked })} />
        <fieldset className="choice-list" disabled={!settings.enabled || saving} aria-label="Which emails you get">
            {NOTIFICATION_CHOICES.map(choice => choice.key === "releases" || choice.key === "intake" ? null : <CheckRow key={choice.key} label={choice.label} hint={choice.help} checked={settings[choice.key]} onChange={e => void change({ [choice.key]: e.target.checked })} />)}
        </fieldset>
        <SaveStatus notice={status} error={error} onDone={clear} />
    </>;
}
