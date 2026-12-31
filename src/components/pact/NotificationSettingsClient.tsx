"use client";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { CheckRow, SaveStatus, SwitchRow } from "@/components/settings/kit";
import { NOTIFICATION_CHOICES, type InAppPreferences } from "@/modules/notifications/contracts";
import { api, SaveError } from "./api";
import { useNotifications } from "./NotificationProvider";

export function NotificationSettingsClient() {
    const { changed } = useNotifications();
    const [settings, setSettings] = useState<InAppPreferences | null>(null), [saving, setSaving] = useState(false), [status, setStatus] = useState(""), [error, setError] = useState("");
    const load = useCallback(async () => {
        try { setSettings(await api<InAppPreferences>("notifications.in_app_settings")); setError(""); }
        catch (e) { setError(e instanceof Error ? e.message : "Could not load your settings"); }
    }, []);
    useEffect(() => { void load(); }, [load]);
    async function change(patch: Partial<InAppPreferences>) {
        if (!settings || saving) return;
        const previous = settings;
        setSettings({ ...settings, ...patch });
        setSaving(true); setStatus(""); setError("");
        try {
            setSettings(await api<InAppPreferences>("notifications.configure_in_app", { ...patch, expectedVersion: settings.version }));
            setStatus("Saved"); changed();
        } catch (e) {
            setStatus(""); setError(e instanceof Error ? e.message : "Could not save your settings");
            setSettings(e instanceof SaveError && e.code === "VERSION_CONFLICT" ? null : previous);
        } finally { setSaving(false); }
    }
    const clear = useCallback(() => { setStatus(""); setError(""); }, []);
    if (!settings) return <div><p className="muted" role={error ? "alert" : "status"}>{error || "Loading notification settings…"}</p>{error && <Button variant="outline" onClick={() => void load()}>Reload settings</Button>}</div>;
    return <>
        <fieldset className="form-block" disabled={saving} aria-label="In-app alerts">
            <SwitchRow role="switch" label="In-app alerts" hint="Show updates in the bell and inbox. Off keeps them in your history only." checked={settings.enabled} onChange={e => void change({ enabled: e.target.checked })} />
            <SwitchRow role="switch" label="Pop-up alerts" hint="A brief alert when something new arrives while PACT is open." checked={settings.popups} disabled={!settings.enabled} onChange={e => void change({ popups: e.target.checked })} />
        </fieldset>
        <fieldset className="choice-list" disabled={!settings.enabled || saving} aria-label="Which in-app notifications you get">{NOTIFICATION_CHOICES.map(choice => <CheckRow key={choice.key} label={choice.label} hint={choice.help} checked={settings[choice.key]} onChange={e => void change({ [choice.key]: e.target.checked })} />)}</fieldset>
        <SaveStatus notice={status} error={error} onDone={clear} />
    </>;
}
