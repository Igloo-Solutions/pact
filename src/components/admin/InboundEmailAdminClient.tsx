"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Bot, CircleCheck, CirclePause, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ListSkeleton } from "@/components/pact/Loading";
import { PageHeader } from "@/components/pact/PageHeader";
import { CopyValue, Field, SaveStatus, SettingsSection, SwitchRow } from "@/components/settings/kit";
import { api, operationKey, SaveError } from "@/components/pact/api";
import { formatWhen } from "./adminApi";
import { RoutesPanel } from "./InboundEmailRoutes";
import { MessagesPanel } from "./InboundEmailMessages";
import type { Board } from "@/modules/tasks/service";
import type { InboundEmailDefinition } from "@/modules/inbound-email/config";
import { describeChange, filterCount, invalidSenders, lines, megabytes, personName, routeProblems, settingsProblems, stable, type AgentAccess, type Assignable, type FilterId, type HistoryEntry, type Route, type Settings } from "./inbound-email-shared";

const TABS = [["routes", "Routes"], ["screening", "Screening"], ["messages", "Messages"], ["agents", "Agent access"]] as const;
type Tab = (typeof TABS)[number][0];
const GMAIL_LINK = "https://mail.google.com/mail/#search/rfc822msgid:{messageId}";

/** The Screening tab: what never becomes work, trusted and blocked senders, the per-sender limit, how the
 *  original recipient is read and the link to the original message. List fields stay uncontrolled while
 *  typed, and are reset with `revision` when settings are loaded or discarded. */
function ScreeningPanel({ draft, patch, revision }: { draft: InboundEmailDefinition; patch: (change: Partial<InboundEmailDefinition>) => void; revision: number }) {
    const trustedWrong = invalidSenders(draft.trustedSenders), blockedWrong = invalidSenders(draft.blockedSenders);
    return <div key={revision}>
        <h2 className="sr-only">Screening</h2>
        <SettingsSection title="Conversations" description="What happens when someone answers a thread PACT already knows.">
            <SwitchRow checked={draft.threadReplies} onChange={event => patch({ threadReplies: event.target.checked })} label="Add replies to their task" hint="A reply becomes a comment. A reply to a Done or Canceled task becomes a new task that links back to it." />
        </SettingsSection>
        <SettingsSection title="Never becomes work" description="Mail from this workspace's own notification address is always ignored, so a notification can never turn into a task.">
            <SwitchRow checked={draft.ignoreAutoSubmitted} onChange={event => patch({ ignoreAutoSubmitted: event.target.checked })} label="Ignore automated mail" hint="Out-of-office answers and anything marked as sent automatically." />
            <SwitchRow checked={draft.ignoreBounces} onChange={event => patch({ ignoreBounces: event.target.checked })} label="Ignore bounces" hint="Delivery reports from mailer-daemon and postmaster." />
            <SwitchRow checked={draft.ignoreMailingLists} onChange={event => patch({ ignoreMailingLists: event.target.checked })} label="Ignore mailing lists" hint="Newsletters and anything sent through a list." />
        </SettingsSection>
        <SettingsSection title="Senders" description="Put one address or @domain on each line.">
            <Field label="Trusted senders" hint={`Their automated mail is accepted too, such as a website form, and they have no hourly limit. ${draft.trustedSenders.length} trusted.`} error={trustedWrong.length ? `Not an address or @domain: ${trustedWrong.join(", ")}` : undefined}>
                <textarea rows={4} defaultValue={draft.trustedSenders.join("\n")} aria-invalid={trustedWrong.length > 0} onChange={event => patch({ trustedSenders: lines(event.target.value) })} placeholder={"forms@your-site\n@partner-domain"} /></Field>
            <Field label="Blocked senders" hint={`Always ignored, whatever else is set. ${draft.blockedSenders.length} blocked.`} error={blockedWrong.length ? `Not an address or @domain: ${blockedWrong.join(", ")}` : undefined}>
                <textarea rows={4} defaultValue={draft.blockedSenders.join("\n")} aria-invalid={blockedWrong.length > 0} onChange={event => patch({ blockedSenders: lines(event.target.value) })} placeholder={"spam@example.com\n@unwanted-domain"} /></Field>
            <Field className="is-short" label="Tasks one sender may create in an hour" hint="Mail past the limit is screened out. You can still accept it."><input type="number" min={1} max={10000} defaultValue={draft.maxPerSenderPerHour} onChange={event => patch({ maxPerSenderPerHour: event.target.value === "" ? 0 : Number(event.target.value) })} /></Field>
        </SettingsSection>
        <SettingsSection title="Mailbox details" description="How the original recipient is read, and the link back to the message.">
            <Field label="Original-recipient headers" hint="Headers your mail system adds when an alias lands in the mailbox, most trusted first. With none, the To address is used."><input defaultValue={draft.recipientHeaders.join(", ")} onChange={event => patch({ recipientHeaders: lines(event.target.value) })} /></Field>
            <Field label="Link to the original message" optional hint={<>{"{messageId}"} is replaced by the message&apos;s ID. Only people who can open the mailbox can follow it.</>}><input value={draft.messageLinkTemplate ?? ""} onChange={event => patch({ messageLinkTemplate: event.target.value.trim() || null })} placeholder={GMAIL_LINK} /></Field>
            {draft.messageLinkTemplate !== GMAIL_LINK && <div className="set-actions"><Button type="button" variant="outline" size="sm" onClick={() => patch({ messageLinkTemplate: GMAIL_LINK })}>Use the Gmail link</Button></div>}
        </SettingsSection>
    </div>;
}

/** Whether a key carrying email:manage can use it, and what it still needs. */
function accessState(key: AgentAccess): { label: string; tone: "good" | "partial" | "missing" } {
    if (!key.allBoards) return { label: "Needs all boards", tone: "missing" };
    if (!key.canRead) return { label: "Needs tasks:read", tone: "missing" };
    if (!key.canChange) return { label: "Read only", tone: "partial" };
    return { label: "Can manage", tone: "good" };
}

/** The Agent access tab: which agent keys can administer email intake through MCP, what a key needs, and the
 *  latest changes by anyone, so what an agent did is visible here. */
function AgentsPanel({ access, history }: { access: AgentAccess[]; history: HistoryEntry[] }) {
    return <div>
        <SettingsSection title="Agent access" description="Agents can read and change these settings and work through the messages, with the same checks as this page.">
            {access.length ? <ul className="option-list">{access.map((key, index) => {
                const state = accessState(key);
                return <li className="option-row is-schedule" key={`${key.handle ?? ""}-${key.name}-${index}`}>
                    <div><strong>{key.handle ? `@${key.handle}` : key.name}</strong><small>{key.handle ? `${key.name}, for ${key.sponsor}` : `For ${key.sponsor}`}, {key.lastUsedAt ? `last used ${formatWhen(key.lastUsedAt)}` : "never used"}</small></div>
                    <span className={`state-tag${state.tone === "missing" ? " is-bad" : state.tone === "good" ? " is-good" : ""}`}>{state.label}</span>
                </li>;
            })}</ul> : <p className="form-note">No key has the email intake permission yet. Turn it on for an administrator&apos;s key.</p>}
            <div className="set-actions"><Button variant="outline" size="sm" asChild><Link href="/admin/mcp">Manage keys</Link></Button></div>
        </SettingsSection>
        <SettingsSection title="What a key needs">
            <ul className="plain-list">
                <li>An administrator as its sponsor</li>
                <li>The email intake permission, <code>email:manage</code></li>
                <li><code>tasks:read</code> to read, and <code>tasks:write</code> to change</li>
                <li>Every board, since a route can file mail on any of them</li>
            </ul>
            <details className="quiet-details"><summary>Tools an agent uses</summary>
                <dl className="fact-list is-stacked">
                    <div><dt><code>inbound_email.settings</code></dt><dd>Routes, screening, the switch and message counts</dd></div>
                    <div><dt><code>inbound_email.configure</code></dt><dd>Change routes, screening or the switch</dd></div>
                    <div><dt><code>inbound_email.list</code></dt><dd>Messages and what became of each</dd></div>
                    <div><dt><code>inbound_email.resolve</code></dt><dd>Retry, accept or dismiss a message</dd></div>
                </dl>
            </details>
        </SettingsSection>
        <SettingsSection title="Recent changes" description="By people and agents alike.">
            {history.length ? <ol className="intake-history">{history.map(entry => <li key={entry.id}>
                <span className={`intake-history__who is-${entry.actorKind}`}>{entry.actorKind === "agent" ? <Bot size={14} aria-hidden="true" /> : null}{entry.actorKind === "key" ? `A key of ${entry.actorName}` : entry.actorName}</span>
                <span>{describeChange(entry)}</span>
                <time dateTime={entry.at}>{formatWhen(entry.at)}</time>
            </li>)}</ol> : <p className="form-note">No one has changed email intake or handled a message yet.</p>}
        </SettingsSection>
    </div>;
}

/** Email intake: which address becomes tasks on which board, what is screened out, the messages that did not
 *  become work, and which agents may manage all of it. The transport secret is the operator's and is never shown. */
export function InboundEmailAdminClient() {
    const [settings, setSettings] = useState<Settings>(), [boards, setBoards] = useState<Board[]>(), [people, setPeople] = useState<Assignable[]>([]);
    const [draft, setDraft] = useState<InboundEmailDefinition>(), [enabled, setEnabled] = useState(false), [revision, setRevision] = useState(0);
    const [tab, setTabState] = useState<Tab>("routes"), [filter, setFilter] = useState<FilterId>("attention"), [openRoute, setOpenRoute] = useState<string | null>(null);
    const [error, setError] = useState(""), [notice, setNotice] = useState(""), [conflict, setConflict] = useState(false), [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        const [next, list, members, agents] = await Promise.all([api<Settings>("inbound_email.settings"), api<Board[]>("boards.list"),
            api<{ id: string; email: string; displayName: string | null; disabled: boolean }[]>("members.list"), api<{ id: string; handle: string; name: string; disabled: boolean }[]>("agents.list")]);
        setSettings(next); setBoards(list); setDraft(next.definition); setEnabled(next.enabled); setRevision(value => value + 1); setConflict(false);
        setPeople([...members.filter(member => !member.disabled).map(member => ({ id: String(member.id), label: member.displayName || member.email, kind: "person" as const })),
            ...agents.filter(agent => !agent.disabled).map(agent => ({ id: agent.id, label: `@${agent.handle} (${agent.name})`, kind: "agent" as const }))]);
    }, []);
    /** Counts change as messages are handled; the routes being edited must not. */
    const refreshCounts = useCallback(async () => {
        const next = await api<Settings>("inbound_email.settings");
        setSettings(current => current ? { ...current, counts: next.counts, agentAccess: next.agentAccess, history: next.history } : next);
    }, []);
    useEffect(() => { void load().catch(e => setError(e instanceof Error ? e.message : "Email intake settings unavailable")); }, [load]);
    useEffect(() => {
        const fromHash = () => { const wanted = window.location.hash.slice(1); if (TABS.some(([id]) => id === wanted)) setTabState(wanted as Tab); };
        fromHash(); window.addEventListener("hashchange", fromHash);
        return () => window.removeEventListener("hashchange", fromHash);
    }, []);
    const setTab = (next: Tab) => { setTabState(next); window.history.replaceState(null, "", `#${next}`); };

    const dirty = !!settings && !!draft && (enabled !== settings.enabled || stable(draft) !== stable(settings.definition));
    useEffect(() => {
        if (!dirty) return;
        const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
        window.addEventListener("beforeunload", warn);
        return () => window.removeEventListener("beforeunload", warn);
    }, [dirty]);
    const problems = useMemo(() => !draft || !boards ? [] : [
        ...draft.routes.flatMap((route, index) => routeProblems(route as Route, boards, draft.routes as Route[], index).map(problem => ({ ...problem, text: `${route.address?.trim() || "New route"}: ${problem.text}` }))),
        ...(draft.fallback ? routeProblems(draft.fallback, boards, draft.routes as Route[], null).map(problem => ({ ...problem, text: `Fallback: ${problem.text}` })) : []),
        ...settingsProblems(draft, enabled),
    ], [draft, boards, enabled]);
    const blocking = problems.filter(problem => problem.blocking);

    const patch = (change: Partial<InboundEmailDefinition>) => setDraft(current => current ? { ...current, ...change } : current);
    const discard = () => { if (!settings) return; setDraft(settings.definition); setEnabled(settings.enabled); setRevision(value => value + 1); setOpenRoute(null); setError(""); };
    const save = async () => {
        if (!settings || !draft || blocking.length) return;
        setBusy(true); setError(""); setNotice("");
        const definition = { ...draft, routes: draft.routes.map(route => ({ ...route, address: route.address.trim().toLowerCase() })) };
        try {
            await api("inbound_email.configure", { enabled, definition, expectedVersion: settings.version, idempotencyKey: operationKey() });
        } catch (e) {
            if (e instanceof SaveError && e.code === "VERSION_CONFLICT") setConflict(true);
            else setError(e instanceof Error ? e.message : "Save failed");
            setBusy(false); return;
        }
        setNotice("Email intake settings saved.");
        // The save stands even if reading it back fails; say so rather than offer the stale copy for another save.
        try { await load(); setOpenRoute(null); }
        catch (e) { setError(`Saved, but the page could not reload: ${e instanceof Error ? e.message : "try again"}. Reload before changing anything else.`); }
        finally { setBusy(false); }
    };

    const counts = settings?.counts ?? {}, attention = filterCount(counts, "attention");
    const access = settings?.agentAccess ?? [], usable = access.filter(key => accessState(key).tone !== "missing").length;
    const status = !settings ? null : !settings.transport.switchedOn ? { tone: "off", title: "Switched off by the operator", detail: "The operator turns it on with PACT_INBOUND_EMAIL_ENABLED=true for the web service." }
        : !settings.transport.secretConfigured ? { tone: "off", title: "Waiting for the shared secret", detail: "The operator sets PACT_INBOUND_EMAIL_SECRET, at least 32 characters, for the web service." }
            : !settings.enabled ? { tone: "paused", title: "Paused in this workspace", detail: "The endpoint answers 503 and the forwarder holds mail until intake is on again." }
                : { tone: "live", title: "Receiving mail", detail: `${settings.definition.routes.length} route${settings.definition.routes.length === 1 ? "" : "s"}${settings.definition.fallback ? " and a fallback" : ""}. Replies ${settings.definition.threadReplies ? "join their task" : "become new tasks"}.` };
    const steps = settings ? [
        { done: settings.transport.switchedOn, text: "The operator switches the transport on (PACT_INBOUND_EMAIL_ENABLED)" },
        { done: settings.transport.secretConfigured, text: "The operator sets the shared secret (PACT_INBOUND_EMAIL_SECRET)" },
        { done: settings.definition.routes.length > 0 || !!settings.definition.fallback, text: "Add a route for each address that should become tasks" },
        { done: settings.enabled, text: "Turn on Accept inbound email in this workspace, and save" },
    ] : [];

    const clear = useCallback(() => { setNotice(""); setError(""); }, []);
    return <main className="pact-page settings-page intake-page">
        <PageHeader title="Email intake" lede="Mail to a shared address becomes a task on the board you choose, and replies become comments on it. A forwarder in the mailbox hands PACT each message, so PACT never holds a mailbox password." />
        <SaveStatus notice={notice} error={error} onDone={clear} />
        {conflict && <div className="callout" role="alert"><div>Someone else, perhaps an agent, saved email intake while you were editing. Reload to see their version. Your unsaved changes here will be lost.</div><Button type="button" variant="outline" size="sm" onClick={() => void load().catch(e => setError(e instanceof Error ? e.message : "Reload failed"))}>Reload</Button></div>}
        {!settings && !error && <ListSkeleton rows={3} />}

        {settings && status && <section className="intake-overview" aria-label="Status">
            <div className="intake-state-row">
                <div className={`intake-status is-${status.tone}`}>
                    {status.tone === "live" ? <CircleCheck size={20} aria-hidden="true" /> : status.tone === "paused" ? <CirclePause size={20} aria-hidden="true" /> : <TriangleAlert size={20} aria-hidden="true" />}
                    <span><strong>{status.title}</strong><small>{status.detail}</small></span>
                </div>
                <label className="intake-switch"><input type="checkbox" className="switch" checked={enabled} onChange={event => setEnabled(event.target.checked)} />Accept inbound email in this workspace</label>
            </div>
            {steps.some(step => !step.done) && <div className="intake-setup" role="group" aria-label="Set up email intake">
                <h2>Set up email intake</h2>
                <ul className="check-list">{steps.map(step => <li key={step.text} className={step.done ? "is-done" : ""}>{step.text}</li>)}</ul>
                <p className="form-note">Then install the forwarder in the mailbox, as the inbound email guide describes, and send a test message to each address.</p>
            </div>}
            <CopyValue label="Forwarder endpoint" value={settings.transport.endpoint} />
            <details className="quiet-details"><summary>Connection details</summary>
                <dl className="fact-list">
                    <div><dt>Operator switch</dt><dd>{settings.transport.switchedOn ? "On" : "Off"}</dd></div>
                    <div><dt>Shared secret</dt><dd>{settings.transport.secretConfigured ? settings.transport.previousSecretAccepted ? "Set, and the previous one still works" : "Set" : "Not set"}</dd></div>
                    <div><dt>Limits</dt><dd>{megabytes(settings.transport.maxMessageBytes)} a message, {settings.transport.ratePerMinute} messages a minute</dd></div>
                    <div><dt>Last saved</dt><dd>{settings.savedBy ? <>{personName(settings.savedBy)}{settings.savedBy.disabled ? " (account off)" : ""}{settings.savedThrough ? <> through @{settings.savedThrough.handle}</> : null}{settings.savedAt ? <>, {formatWhen(settings.savedAt)}</> : null}</> : "Not saved yet"}</dd></div>
                </dl>
                <p className="form-note">The operator sets the switch and the secret in private configuration, and neither is shown here. Intake creates the tasks itself, so it keeps working if the person who saved it leaves.</p>
            </details>
        </section>}

        {settings && draft && boards && <Tabs value={tab} onValueChange={value => setTab(value as Tab)} className="intake-tabs">
            <TabsList className="page-tabs" aria-label="Email intake sections">
                {TABS.map(([id, label]) => <TabsTrigger key={id} value={id}>{label}{" "}
                    {id === "routes" && <span className="tab-count">{draft.routes.length + (draft.fallback ? 1 : 0)}</span>}
                    {id === "messages" && attention > 0 && <span className="tab-count is-alert" title="Need attention">{attention}</span>}
                    {id === "agents" && <span className="tab-count">{usable}</span>}</TabsTrigger>)}
            </TabsList>
            <TabsContent value="routes"><RoutesPanel draft={draft} boards={boards} people={people} open={openRoute} setOpen={setOpenRoute} patch={patch} /></TabsContent>
            <TabsContent value="screening"><ScreeningPanel draft={draft} patch={patch} revision={revision} /></TabsContent>
            <TabsContent value="messages"><MessagesPanel counts={counts} filter={filter} setFilter={setFilter} onChanged={refreshCounts} setNotice={setNotice} setError={setError} /></TabsContent>
            <TabsContent value="agents"><AgentsPanel access={access} history={settings.history ?? []} /></TabsContent>
        </Tabs>}

        {dirty && <div className="intake-savebar" role="region" aria-label="Unsaved email intake changes">
            <span><strong>Unsaved changes</strong><small>{blocking.length ? `Fix before saving: ${blocking[0].text}${blocking.length > 1 ? ` (and ${blocking.length - 1} more)` : ""}` : problems.length ? `${problems.length} warning${problems.length === 1 ? "" : "s"}: ${problems[0].text}` : "Routes and screening apply to the next message once saved."}</small></span>
            <span className="intake-savebar__actions"><Button type="button" variant="ghost" disabled={busy} onClick={discard}>Discard</Button><Button type="button" disabled={busy || blocking.length > 0} onClick={() => void save()}>{busy ? "Saving…" : "Save email intake"}</Button></span>
        </div>}
    </main>;
}
