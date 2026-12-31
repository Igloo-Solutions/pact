"use client";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, SettingsSection } from "@/components/settings/kit";
import { ListSkeleton } from "@/components/pact/Loading";
import { PageHeader } from "@/components/pact/PageHeader";
import { admin } from "./adminApi";

type Repository = { id?: string; name: string; scope: string; url: string | null };
type SiteSettings = { siteName: string; shortName: string; subtitle: string | null; description: string | null; setupGuideUrl: string | null };
type Overview = { eyebrow: string | null; headline: string | null; lede: string | null; repositories: Repository[] };
type Area = "identity" | "guide" | "overview";

export function GlobalsClient() {
    const router = useRouter();
    const [settings, setSettings] = useState<SiteSettings | null>(null), [overview, setOverview] = useState<Overview | null>(null), [error, setError] = useState("");
    const [saved, setSaved] = useState<{ area: Area; text: string } | null>(null), [busy, setBusy] = useState<Area | null>(null);
    const load = useCallback(async () => {
        try {
            const [site, over] = await Promise.all([admin<{ doc: SiteSettings }>("globals.get", { global: "site-settings" }), admin<{ doc: Overview }>("globals.get", { global: "overview" })]);
            setSettings(site.doc); setOverview({ ...over.doc, repositories: over.doc.repositories ?? [] });
        } catch (loadError) { setError(loadError instanceof Error ? loadError.message : "Branding did not load. Reload the page."); }
    }, []);
    useEffect(() => { void load(); }, [load]);
    const save = (area: Area, text: string, input: (form: FormData) => { global: string; data: unknown }) => async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault(); setError(""); setSaved(null); setBusy(area);
        try { await admin("globals.save", input(new FormData(event.currentTarget))); setSaved({ area, text }); await load(); if (area === "identity") router.refresh(); }
        catch (saveError) { setError(saveError instanceof Error ? saveError.message : "The change was not saved. Try again."); }
        finally { setBusy(null); }
    };
    const optional = (form: FormData, name: string) => String(form.get(name) ?? "").trim() || null;
    const actions = (area: Area, label: string) => <div className="set-actions"><Button disabled={busy === area}>{busy === area ? "Saving..." : label}</Button>{saved?.area === area && <span role="status">{saved.text}</span>}</div>;
    const setRepo = (index: number, patch: Partial<Repository>) => setOverview(current => current && { ...current, repositories: current.repositories.map((repo, position) => position === index ? { ...repo, ...patch } : repo) });
    return <main className="pact-page settings-page">
        <PageHeader title="Branding" lede="How this project introduces itself to the people and agents who work in it." />
        {error && <p role="alert">{error}</p>}
        {!settings && !error && <ListSkeleton rows={3} />}
        {settings && <SettingsSection title="Project identity" description="The name in the menu, the browser tab, email and the agent install prompt.">
            <form aria-label="Project identity" onSubmit={save("identity", "Project identity saved.", form => ({ global: "site-settings", data: { siteName: form.get("siteName"), shortName: form.get("shortName"), subtitle: optional(form, "subtitle"), description: optional(form, "description") } }))}>
                <div className="field-pair"><Field label="Project name"><input name="siteName" required maxLength={120} defaultValue={settings.siteName ?? ""} /></Field><Field label="Short name" hint="Used where space is tight."><input name="shortName" required maxLength={40} defaultValue={settings.shortName ?? ""} /></Field></div>
                <Field label="Subtitle" optional><input name="subtitle" maxLength={200} defaultValue={settings.subtitle ?? ""} /></Field>
                <Field label="Description" optional><textarea name="description" rows={3} defaultValue={settings.description ?? ""} /></Field>
                {actions("identity", "Save identity")}
            </form>
        </SettingsSection>}
        {settings && <SettingsSection title="Agent setup guide" description={<>Your own walkthrough for people who are not developers. The <a href="/admin/mcp">MCP</a> page links to it for everyone.</>}>
            <form aria-label="Agent setup guide" onSubmit={save("guide", "Setup guide saved.", form => ({ global: "site-settings", data: { setupGuideUrl: optional(form, "setupGuideUrl") } }))}>
                <Field label="Guide address" optional hint="A web address, or a document here such as /knowledge?id=…"><input name="setupGuideUrl" type="text" inputMode="url" maxLength={2000} placeholder="https://" defaultValue={settings.setupGuideUrl ?? ""} /></Field>
                {actions("guide", "Save setup guide")}
            </form>
        </SettingsSection>}
        {overview && <SettingsSection title="Introduction for agents" description="What an agent reads first when it asks what this project is.">
            <form aria-label="Introduction for agents" onSubmit={save("overview", "Introduction saved.", form => ({ global: "overview", data: { eyebrow: optional(form, "eyebrow"), headline: form.get("headline"), lede: optional(form, "lede"), repositories: overview.repositories.map(repo => ({ id: repo.id, name: repo.name, scope: repo.scope, url: repo.url || null })) } }))}>
                <Field label="Headline"><input name="headline" required maxLength={200} defaultValue={overview.headline ?? ""} /></Field>
                <Field label="Kind of project" optional><input name="eyebrow" maxLength={120} defaultValue={overview.eyebrow ?? ""} placeholder="Company knowledge" /></Field>
                <Field label="Introduction" optional><textarea name="lede" rows={3} defaultValue={overview.lede ?? ""} /></Field>
                <fieldset className="form-block"><legend>Repositories to mention</legend>
                    <p className="form-note">For reading only. Connect a repository under <a href="/admin/github">GitHub</a> to see its pull requests on tasks.</p>
                    {overview.repositories.map((repo, index) => <div className="repo-row" key={repo.id ?? index}>
                        <Field label="Name"><input aria-label={`Repository ${index + 1} name`} required value={repo.name} onChange={event => setRepo(index, { name: event.target.value })} /></Field>
                        <Field label="What it holds"><input aria-label={`Repository ${index + 1} scope`} required value={repo.scope} onChange={event => setRepo(index, { scope: event.target.value })} /></Field>
                        <Field label="Address"><input aria-label={`Repository ${index + 1} URL`} placeholder="https://" value={repo.url ?? ""} onChange={event => setRepo(index, { url: event.target.value })} /></Field>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove repository ${index + 1}`} onClick={() => setOverview(current => current && { ...current, repositories: current.repositories.filter((_, position) => position !== index) })}><X /></Button>
                    </div>)}
                    <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setOverview(current => current && { ...current, repositories: [...current.repositories, { name: "", scope: "", url: "" }] })}><Plus />Add repository</Button>
                </fieldset>
                {actions("overview", "Save introduction")}
            </form>
        </SettingsSection>}
    </main>;
}
