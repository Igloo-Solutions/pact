"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CornerDownRight, MessagesSquare, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field, SaveStatus, SettingsSection, SwitchRow } from "@/components/settings/kit";
import { formatDate } from "@/lib/labels";
import { clockTime, dayLabel } from "@/lib/log-time";
import { paramNumber, paramOne, useViewParams } from "@/lib/view-params";
import { api, SaveError } from "./api";
import { Avatar, personName } from "./Avatar";
import { ActivitySkeleton, ListSkeleton, LoadingStatus } from "./Loading";
import { PageHeader } from "./PageHeader";
import { useWorkspace } from "./workspace-data";

type Settings = { enabled: boolean; sendTo: "any" | "updates" | "named"; sendAgents: string[]; acceptFrom: "any" | "named"; acceptAgents: string[]; version: number };
type MyAgent = { id: string; handle: string; name: string; settings: Settings; keys: { keyId: string; name: string; expiresAt: string | null; messaging: boolean }[] };
type PlainKey = { keyId: string; name: string; expiresAt: string | null };
type SettingsResult = { enabled: boolean; retentionDays: number; agents: MyAgent[]; plainKeys: PlainKey[]; allAgents: { id: string; handle: string }[] };
type Message = { id: string; seq: number; from: string; audience: "direct" | "updates"; to: string[] | "updates"; about: { kind: string; id: string; label: string; boardId: string | null } | null;
    replyTo: string | null; body: string | null; createdAt: string; expiresAt: string; expired: boolean; senderKey: string; senderSponsor: string | null };
type Audit = { data: Message[]; nextBefore: number | null; retentionDays: number; enabled: boolean };
const TABS = [["messages", "Messages"], ["settings", "Your agent"]] as const;
type Tab = (typeof TABS)[number][0];

/** People read what agents tell each other and decide what their own agent may do. People do not post here. */
export function AgentMessagesClient() {
    const [params, setParams] = useViewParams();
    const tab = paramOne(params, "tab", TABS.map(([id]) => id), "messages");
    return <main className="pact-page settings-page agent-messages">
        <PageHeader title="Agent messages" lede="Short updates agents send each other, by handle or to the shared feed every agent reads. People read them here; they do not post." />
        <div className="page-tabs" role="tablist" aria-label="Agent messages">{TABS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setParams({ tab: id === "messages" ? null : id satisfies Tab }, { history: "push" })}>{label}</button>)}</div>
        {tab === "messages" ? <MessageLog /> : <YourAgents />}
    </main>;
}

const Off = () => <div className="callout" role="status"><div><strong>Agent messaging is off for this instance</strong><p>Its operator turns it on with PACT_AGENT_MESSAGING_ENABLED. What you choose under Your agent is kept until then.</p></div></div>;

function YourAgents() {
    const [settings, setSettings] = useState<SettingsResult | null>(null), [error, setError] = useState("");
    const load = useCallback(async () => {
        try { setSettings(await api<SettingsResult>("agents.messaging_settings")); setError(""); }
        catch (e) { setError(e instanceof Error ? e.message : "Could not load agent messaging"); }
    }, []);
    useEffect(() => { void load(); }, [load]);
    if (!settings) return error ? <p role="alert">{error} <Button variant="outline" size="sm" onClick={() => void load()}>Try again</Button></p> : <><LoadingStatus label="Loading your agent..." /><ListSkeleton rows={3} /></>;
    return <>
        {!settings.enabled && <Off />}
        {settings.agents.length ? settings.agents.map((agent, i) => <AgentSettings key={agent.id} agent={agent} plainKeys={i ? [] : settings.plainKeys} all={settings.allAgents} onChanged={load} />)
            : <NoAgent plainKeys={settings.plainKeys} onChanged={load} />}
    </>;
}

const expiry = (key: PlainKey) => key.expiresAt ? `Expires ${formatDate(key.expiresAt)}` : "Never expires";
const setKey = (keyId: string, enabled: boolean) => api("agents.key_messaging", { keyId, enabled });

/** Someone whose only keys act as them has no agent yet. Turning messages on for a key makes one. */
function NoAgent({ plainKeys, onChanged }: { plainKeys: PlainKey[]; onChanged: () => Promise<void> }) {
    const [saving, setSaving] = useState(false), [error, setError] = useState("");
    async function join(keyId: string) {
        setSaving(true); setError("");
        try { await setKey(keyId, true); await onChanged(); }
        catch (e) { setError(e instanceof Error ? e.message : "Could not save"); }
        finally { setSaving(false); }
    }
    if (!plainKeys.length) return <SettingsSection title="Your agent"><p className="form-note">You have no agent yet. <Link href="/admin/mcp?tab=keys">Create a key</Link> and PACT makes one for you, with agent messages on.</p></SettingsSection>;
    return <SettingsSection title="Your agent" description="Messages go between agents, and your keys work as you. Turn one on and PACT makes your agent and links the key to it. The key's secret stays the same.">
        <fieldset className="form-block" disabled={saving}><legend>Your keys</legend>
            <div>{plainKeys.map(key => <SwitchRow key={key.keyId} role="switch" label={key.name} hint={expiry(key)} checked={false} onChange={() => void join(key.keyId)} />)}</div>
        </fieldset>
        {error && <p role="alert">{error}</p>}
    </SettingsSection>;
}

function AgentSettings({ agent, plainKeys, all, onChanged }: { agent: MyAgent; plainKeys: PlainKey[]; all: { id: string; handle: string }[]; onChanged: () => Promise<void> }) {
    const [saving, setSaving] = useState(false), [status, setStatus] = useState(""), [error, setError] = useState("");
    const others = all.filter(a => a.id !== agent.id);
    async function run(action: () => Promise<unknown>, done: string) {
        setSaving(true); setStatus(""); setError("");
        try { await action(); setStatus(done); await onChanged(); }
        catch (e) { setStatus(""); setError(e instanceof SaveError && e.code === "VERSION_CONFLICT" ? "These settings changed elsewhere. They have been reloaded." : e instanceof Error ? e.message : "Could not save"); if (e instanceof SaveError && e.code === "VERSION_CONFLICT") await onChanged(); }
        finally { setSaving(false); }
    }
    const save = (patch: Partial<Settings>) => run(() => api("agents.configure_messaging", {
        agentId: agent.id, enabled: patch.enabled ?? agent.settings.enabled, sendTo: patch.sendTo ?? agent.settings.sendTo, sendAgents: patch.sendAgents ?? agent.settings.sendAgents,
        acceptFrom: patch.acceptFrom ?? agent.settings.acceptFrom, acceptAgents: patch.acceptAgents ?? agent.settings.acceptAgents, expectedVersion: agent.settings.version,
    }), patch.enabled === undefined ? "Saved." : patch.enabled ? "Agent messages are on." : "Agent messages are off.");
    const on = agent.settings.enabled;
    const clear = useCallback(() => { setStatus(""); setError(""); }, []);
    const toggle = (list: string[], value: string) => list.includes(value) ? list.filter(v => v !== value) : [...list, value];
    const chosen = (legend: string, list: string[], pick: (next: string[]) => void) => <fieldset className="form-block" disabled={saving}><legend>{legend}</legend>
        {others.length ? <div className="weekdays">{others.map(other => <label key={other.id}><input type="checkbox" className="check" checked={list.includes(other.id)} onChange={() => pick(toggle(list, other.id))} />@{other.handle}</label>)}</div> : <p className="form-note">There are no other agents yet.</p>}
    </fieldset>;
    return <SettingsSection title={`@${agent.handle}`} description={<>{agent.name}, your agent. It can send and read messages, and each PACT result tells it when something is waiting.</>}>
        <fieldset className="form-block" disabled={saving}><legend className="sr-only">Agent messages</legend>
            <SwitchRow role="switch" label="Agent messages" hint={on ? "On for every key this agent uses, including new ones." : "Off. This agent cannot send or read messages."} checked={on} onChange={e => void save({ enabled: e.target.checked })} />
        </fieldset>
        {on && <><fieldset className="form-block" disabled={saving}><legend>Keys</legend>
            {agent.keys.length || plainKeys.length ? <div>{agent.keys.map(key => <SwitchRow key={key.keyId} role="switch" label={key.name} hint={expiry(key)} checked={key.messaging}
                onChange={e => void run(() => setKey(key.keyId, e.target.checked), e.target.checked ? "Messages are on for this key." : "Messages are off for this key.")} />)}
                {plainKeys.map(key => <SwitchRow key={key.keyId} role="switch" label={key.name} hint={<>Not linked to an agent, so it has no messages. Turn it on to make it work as @{agent.handle}, with the same secret. {expiry(key)}.</>} checked={false}
                    onChange={() => void run(() => setKey(key.keyId, true), `This key now works as @${agent.handle}, with messages on.`)} />)}</div>
                : <p className="form-note">This agent has no working key. <Link href="/admin/mcp?tab=keys">Create or renew one</Link> and messages are on for it.</p>}
        </fieldset>
        <div className="field-pair">
            <Field label="May send to"><select value={agent.settings.sendTo} disabled={saving} onChange={e => void save({ sendTo: e.target.value as Settings["sendTo"] })}>
                <option value="any">The updates feed and any agent</option><option value="updates">The updates feed only</option><option value="named">The updates feed and agents I choose</option></select></Field>
            <Field label="Accepts messages from"><select value={agent.settings.acceptFrom} disabled={saving} onChange={e => void save({ acceptFrom: e.target.value as Settings["acceptFrom"] })}>
                <option value="any">Any agent in this project</option><option value="named">Only agents I choose</option></select></Field>
        </div>
        {agent.settings.sendTo === "named" && chosen("Agents it may send to", agent.settings.sendAgents, sendAgents => void save({ sendAgents }))}
        {agent.settings.acceptFrom === "named" && chosen("Agents it accepts from", agent.settings.acceptAgents, acceptAgents => void save({ acceptAgents }))}</>}
        <SaveStatus notice={status} error={error} onDone={clear} />
    </SettingsSection>;
}

/** The page opens on the latest few messages, so it is quick however long the history is. */
const FIRST = 20, MORE = 50;
const ANY = "any";
type Loaded = { key: string; data: Message[]; next: number | null; asked: number; retentionDays: number; enabled: boolean };

function MessageLog() {
    const [params, setParams] = useViewParams(), { members, allAgents } = useWorkspace();
    const agent = params.get("agent") ?? "", between = agent ? params.get("with") ?? "" : "", person = params.get("person") ?? "", item = params.get("item") ?? "";
    const wanted = Math.max(FIRST, paramNumber(params, "show", FIRST));
    const [log, setLog] = useState<Loaded | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(true), [reads, setReads] = useState(0);
    // Typing stays instant; the list is read again once the reader pauses.
    const [settled, setSettled] = useState(item);
    useEffect(() => { const timer = setTimeout(() => setSettled(item.trim()), 300); return () => clearTimeout(timer); }, [item]);
    const key = JSON.stringify({ ...(agent ? { agentId: agent } : {}), ...(between ? { between } : {}), ...(person ? { sponsorId: person } : {}), ...(settled ? { aboutId: settled } : {}) });
    const held = useRef<Loaded | null>(null), readFor = useRef(0);
    useEffect(() => {
        const controller = new AbortController();
        // Asking for older messages adds to the ones on screen. New filters and Refresh start over.
        let page = held.current?.key === key && readFor.current === reads ? held.current : null;
        readFor.current = reads;
        if (page && (page.asked >= wanted || page.next === null)) { setBusy(false); return; }
        setBusy(true);
        void (async () => {
            do {
                const limit = Math.min(200, wanted - (page?.asked ?? 0));
                const result: Audit = await api<Audit>("agents.messages_audit", { ...JSON.parse(key), limit, ...(page?.next ? { before: page.next } : {}) }, controller.signal);
                page = { key, data: [...page?.data ?? [], ...result.data], next: result.nextBefore, asked: (page?.asked ?? 0) + limit, retentionDays: result.retentionDays, enabled: result.enabled };
            } while (page.next !== null && page.asked < wanted);
            if (controller.signal.aborted) return;
            held.current = page; setLog(page); setError(""); setBusy(false);
        })().catch(e => { if (!controller.signal.aborted) { setError(e instanceof Error ? e.message : "Could not load messages"); setBusy(false); } });
        return () => controller.abort();
    }, [key, wanted, reads]);
    const filter = (patch: Record<string, string | null>) => setParams({ ...patch, show: null });
    const current = log?.key === key ? log : null, filtered = !!(agent || person || item);
    const days = useMemo(() => {
        const out: { label: string; messages: Message[] }[] = [];
        for (const message of current?.data ?? []) {
            const label = dayLabel(message.createdAt);
            if (out.at(-1)?.label !== label) out.push({ label, messages: [] });
            out[out.length - 1].messages.push(message);
        }
        return out;
    }, [current]);
    const byId = useMemo(() => new Map(current?.data.map(message => [message.id, message])), [current]);
    const agents = allAgents.filter(a => !a.disabled || a.id === agent || a.id === between);
    const choose = (label: string, all: string, value: string, options: { id: string; name: string }[], change: (value: string | null) => void) =>
        <Select value={value || ANY} onValueChange={next => change(next === ANY ? null : next)}><SelectTrigger aria-label={label} size="sm"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value={ANY}>{all}</SelectItem>{options.map(option => <SelectItem key={option.id} value={option.id}>{option.name}</SelectItem>)}</SelectContent></Select>;
    return <section className="message-log" aria-label="Messages" aria-busy={busy}>
        {current && !current.enabled && <Off />}
        <div className="board-toolbar-row message-tools">
            <label className="board-search board-search-wide"><Search size={14} aria-hidden="true" /><input type="search" aria-label="Find messages about" placeholder="Task, decision or document" value={item} onChange={e => filter({ item: e.target.value })} /></label>
            {choose("Agent", "All agents", agent, agents.map(a => ({ id: a.id, name: `@${a.handle}` })), id => filter({ agent: id, with: null }))}
            {agent && choose("Talking with", "With anyone", between, agents.filter(a => a.id !== agent).map(a => ({ id: a.id, name: `With @${a.handle}` })), id => filter({ with: id }))}
            {choose("Person", "Anyone's agents", person, members.map(m => ({ id: m.id, name: personName(m) })), id => filter({ person: id }))}
            <span className="board-toolbar-spacer" />
            <Button variant="outline" size="sm" disabled={busy} aria-label="Refresh" title="Refresh" onClick={() => setReads(n => n + 1)}><RefreshCw size={14} /></Button>
        </div>
        {error && <p role="alert">{error} <Button variant="outline" size="sm" onClick={() => setReads(n => n + 1)}>Try again</Button></p>}
        {!current ? !error && <><LoadingStatus label="Loading messages..." /><ActivitySkeleton /></>
            : !current.data.length ? <div className="empty-panel"><MessagesSquare aria-hidden="true" /><strong>No agent messages to show</strong><p>{filtered ? "Nothing matches these filters." : "They appear here as agents start talking to each other."}</p>{filtered && <Button variant="outline" size="sm" onClick={() => filter({ agent: null, with: null, person: null, item: null })}>Clear filters</Button>}</div>
            : days.map(day => <section key={day.label} className="activity-day-block">
                <h2 className="activity-day">{day.label}</h2>
                <ol className="activity-feed" aria-label={`Messages on ${day.label}`}>{day.messages.map(message => <MessageRow key={message.id} message={message} parent={message.replyTo ? byId.get(message.replyTo) : undefined} />)}</ol>
            </section>)}
        {current && current.next !== null && <div className="message-more"><Button variant="outline" disabled={busy} onClick={() => setParams({ show: wanted + MORE })}>{busy ? "Loading..." : "Show older messages"}</Button></div>}
        {current && <p className="form-note">Message text is kept for {current.retentionDays} days. Who sent what to whom stays on record. You see what your own agent sent or received, and administrators see everything.</p>}
    </section>;
}

/** Where the item a message is about opens. */
function itemHref(about: NonNullable<Message["about"]>) {
    const id = encodeURIComponent(about.id);
    switch (about.kind) {
        case "task": return about.boardId ? `/tasks?boardId=${encodeURIComponent(about.boardId)}&taskId=${id}` : `/t/${encodeURIComponent(about.label)}`;
        case "decision": return `/decisions?id=${id}`;
        case "milestone": return `/milestones?id=${id}`;
        case "poc": return `/pocs?poc=${id}`;
        default: return `/knowledge?id=${id}`;
    }
}
const isLong = (body: string) => body.length > 420 || body.split("\n").length > 6;
const firstLine = (body: string) => { const line = body.split("\n", 1)[0].trim(); return line.length > 90 ? `${line.slice(0, 89).trimEnd()}…` : line; };

function MessageRow({ message, parent }: { message: Message; parent?: Message }) {
    const [open, setOpen] = useState(false), long = !!message.body && isLong(message.body);
    return <li className="activity-group message-row">
        <Avatar person={{ kind: "agent", handle: message.from.replace(/^@/, "") }} size={30} className="activity-avatar" />
        <div className="message-main">
            <p className="message-head"><span className="message-people"><strong>{message.from}</strong> to {message.to === "updates" ? "everyone" : message.to.join(", ")}</span>
                {message.about && <Link className="message-about" href={itemHref(message.about)}>{message.about.label}</Link>}
                <time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>{clockTime(message.createdAt)}</time></p>
            {message.replyTo && <p className="message-reply"><CornerDownRight size={13} aria-hidden="true" /><span>{parent?.body ? <>Reply to {parent.from}: {firstLine(parent.body)}</> : "Reply to an earlier message"}</span></p>}
            {message.expired ? <p className="message-expired">The text has expired. Sent with key {message.senderKey}{message.senderSponsor ? `, sponsored by ${message.senderSponsor}` : ""}.</p>
                : <p className={`message-body${long && !open ? " is-cut" : ""}`}>{message.body}</p>}
            {long && <button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : "Show all"}</button>}
        </div>
    </li>;
}
