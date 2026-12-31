"use client";

import { useCallback, useEffect, useState } from "react";
import { KeyRound, Plus, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, CopyValue } from "@/components/settings/kit";
import { PageHeader } from "@/components/pact/PageHeader";
import { ListSkeleton } from "@/components/pact/Loading";
import { api as pact, workspaceChanged } from "@/components/pact/api";
import { paramOne, useViewParams } from "@/lib/view-params";
import { AgentIdentities, type AgentDraft } from "./mcp/AgentIdentities";
import { InstallGuide } from "./mcp/InstallGuide";
import { KeyList } from "./mcp/KeyList";
import { KeySheet, type KeyDraft } from "./mcp/KeySheet";
import { McpUsage, type UsageReport } from "./mcp/McpUsage";
import { keyState, type Role } from "./mcp/key-access";
import { problem, responseMessage, send, type AgentIdentity, type ApiKey, type BoardOption, type Member } from "./mcp/shared";

const TABS = ["install", "keys", "all", "agents", "usage"] as const;
type Tab = (typeof TABS)[number];
const FILTERS = [["live", "Working"], ["never", "Never expires"], ["soon", "Ends within a week"], ["expired", "Expired"], ["unused", "Unused for 30 days"]] as const;
type Filter = (typeof FILTERS)[number][0];
const EMPTY_USAGE: UsageReport = { apps: [], events: [], summary: { total: 0, last24Hours: 0, errorsLast24Hours: 0 } };

function matches(key: ApiKey, filter: Filter | "any"): boolean {
    const state = keyState(key);
    if (filter === "any") return true;
    if (filter === "live") return state !== "expired";
    if (filter === "unused") return Date.now() - new Date(key.lastUsedAt ?? key.createdAt).getTime() > 30 * 86_400_000;
    return state === filter;
}

export function McpAdminClient({ mcpUrl, admin, role, userId, setupGuideUrl = null }: { mcpUrl: string; admin: boolean; role: Role; userId: string; setupGuideUrl?: string | null }) {
    const [params, setParams] = useViewParams();
    const tab = paramOne(params, "tab", admin ? TABS : (["install", "keys"] as const), "install");
    const filter = paramOne(params, "state", ["any", ...FILTERS.map(([id]) => id)] as const, "any"), search = params.get("q") ?? "";
    const setTab = (next: Tab) => setParams({ tab: next === "install" ? null : next, state: null, q: null }, { history: "push" });

    const [boards, setBoards] = useState<BoardOption[]>([]);
    const [members, setMembers] = useState<Member[]>([]);
    const [agents, setAgents] = useState<AgentIdentity[]>([]);
    const [keys, setKeys] = useState<ApiKey[]>([]);
    const [usage, setUsage] = useState<UsageReport>(EMPTY_USAGE);
    const [token, setToken] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [draft, setDraft] = useState<KeyDraft | null>(null);
    const [agentDraft, setAgentDraft] = useState<AgentDraft | null>(null);
    const [revoking, setRevoking] = useState<ApiKey | null>(null);

    const loadAgents = useCallback(async () => { try { setAgents(await pact<AgentIdentity[]>("agents.list", { includeDisabled: true })); } catch (failure) { setError(problem(failure, "The agents did not load. Reload the page.")); } }, []);
    const load = useCallback(async () => {
        setError("");
        const read = async <T,>(url: string) => { const response = await fetch(url); if (!response.ok) throw new Error(await responseMessage(response)); return await response.json() as T; };
        try {
            await Promise.all([
                read<{ data: ApiKey[] }>("/api/v1/api-keys").then(body => setKeys(body.data)),
                pact<BoardOption[]>("boards.list", {}).then(setBoards),
                ...(admin ? [read<{ data: UsageReport }>("/api/v1/mcp-usage").then(body => setUsage(body.data)), read<{ docs?: Member[] }>("/api/users?limit=500").then(body => setMembers(body.docs ?? []))] : []),
            ]);
        } catch (failure) { setError(problem(failure, "This page did not load fully. Reload it.")); }
        finally { setLoading(false); }
    }, [admin]);
    useEffect(() => { void load(); void loadAgents(); }, [load, loadAgents]);

    const mine = keys.filter(key => key.sponsorId === userId);
    const sponsorName = (key: ApiKey) => { if (key.sponsorId === userId) return "you"; const member = members.find(item => String(item.id) === key.sponsorId); return member?.displayName || member?.email || (key.sponsorId ? "a former member" : "nobody"); };
    const sponsorRole = (key: ApiKey): Role => key.sponsorId === userId ? role : members.find(item => String(item.id) === key.sponsorId)?.role ?? "reader";
    const listed = tab === "all" ? keys : mine, text = search.trim().toLowerCase();
    const open = listed.filter(key => !key.revokedAt), revoked = listed.filter(key => key.revokedAt);
    const found = (key: ApiKey) => !text || [key.name, key.keyId, key.agentHandle ?? "", sponsorName(key)].some(value => value.toLowerCase().includes(text));
    const shown = open.filter(key => found(key) && matches(key, filter)), shownRevoked = revoked.filter(found);
    const list = (items: ApiKey[]) => <KeyList keys={items} boards={boards} sponsorName={sponsorName} sponsorRole={sponsorRole} showSponsor={tab === "all"} onEdit={key => setDraft({ mode: "edit", key })} onRenew={key => setDraft({ mode: "edit", key, renew: true })} onDuplicate={from => setDraft({ mode: "create", from })} onRevoke={setRevoking} />;
    const createKey = <Button type="button" onClick={() => setDraft({ mode: "create" })}><Plus />Create key</Button>;

    const tabs: [Tab, string, number?][] = [["install", "Install"], ["keys", "My keys", mine.filter(key => !key.revokedAt).length], ...(admin ? [["all", "All keys", keys.filter(key => !key.revokedAt).length], ["agents", "Agents", agents.filter(agent => !agent.disabled).length], ["usage", "Usage"]] as [Tab, string, number?][] : [])];

    return <main className="pact-page settings-page mcp-page">
        <PageHeader title="MCP" lede="Connect an agent so it can read what the team knows, propose changes, work on tasks and check out POCs, with the same rights as the person behind it."
            actions={tab === "keys" || tab === "all" ? createKey : tab === "agents" ? <Button type="button" onClick={() => setAgentDraft({})}><Plus />Create agent</Button> : tab === "usage" ? <Button type="button" variant="outline" onClick={() => void load()}><RefreshCw />Refresh</Button> : null} />
        <CopyValue label="Address" value={mcpUrl} />
        <div className="page-tabs" role="tablist" aria-label="MCP">{tabs.map(([id, label, count]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}{!!count && <span className="tab-count">{count}</span>}</button>)}</div>
        {error && <p role="alert">{error}</p>}

        {tab === "install" && <InstallGuide mcpUrl={mcpUrl} setupGuideUrl={setupGuideUrl} admin={admin} token={token} hasKey={mine.some(key => !["revoked", "expired"].includes(keyState(key)))} onCreateKey={() => setDraft({ mode: "create" })} />}

        {(tab === "keys" || tab === "all") && <section className="keys" aria-label={tab === "all" ? "All keys" : "My keys"}>
            {(open.length > 6 || tab === "all" || !!text || filter !== "any") && <div className="key-filters">
                <label className="search-box"><Search size={15} /><input type="search" aria-label="Find a key" placeholder={tab === "all" ? "Name, agent or sponsor" : "Name or agent"} value={search} onChange={event => setParams({ q: event.target.value || null })} /></label>
                <select aria-label="Show" value={filter} onChange={event => setParams({ state: event.target.value === "any" ? null : event.target.value })}><option value="any">Every key</option>{FILTERS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
                <span>{shown.length === open.length ? `${open.length} key${open.length === 1 ? "" : "s"}` : `${shown.length} of ${open.length}`}</span>
            </div>}
            {loading ? <ListSkeleton rows={4} />
                : !open.length ? <div className="empty-panel"><KeyRound /><strong>No keys yet</strong><p>A key lets one agent or tool work here. Create one for each machine, so you can revoke it on its own.</p>{createKey}</div>
                : shown.length ? list(shown) : <p className="form-note">No key matches. <button type="button" className="text-button" onClick={() => setParams({ q: null, state: null })}>Show every key</button></p>}
            {shownRevoked.length > 0 && <details className="revoked-keys"><summary>Revoked <span className="tab-count">{shownRevoked.length}</span></summary>{list(shownRevoked)}</details>}
            {tab === "all" && <p className="form-note">A key never does more than its sponsor can right now. Turning off a member or an agent blocks every key that depends on them.</p>}
        </section>}

        {tab === "agents" && admin && <AgentIdentities agents={agents} members={members} keys={keys} draft={agentDraft} onDraft={setAgentDraft} onChanged={loadAgents} onError={setError} />}
        {tab === "usage" && admin && (loading ? <ListSkeleton rows={6} /> : <McpUsage usage={usage} />)}

        <KeySheet draft={draft} {...{ admin, userId, role, members, agents, boards }} onClose={() => setDraft(null)} onSetUp={() => { setDraft(null); setTab("install"); }}
            onSaved={saved => { setKeys(current => current.map(key => key.id === saved.id ? saved : key)); setDraft(null); }}
            onCreated={(key, secret) => { setToken(secret); setKeys(current => [key, ...current]); if (key.agentId && !agents.some(agent => agent.id === key.agentId)) { void loadAgents(); workspaceChanged(); } }} />
        <ConfirmDialog open={!!revoking} title={`Revoke ${revoking?.name}?`} confirmLabel="Revoke key" busyLabel="Revoking..." onOpenChange={next => { if (!next) setRevoking(null); }} onConfirm={async () => {
            const key = revoking!; setError("");
            try { await send(`/api/v1/api-keys/${key.id}`, "DELETE"); setKeys(current => current.map(item => item.id === key.id ? { ...item, revokedAt: new Date().toISOString() } : item)); }
            catch (failure) { setError(problem(failure, "The key was not revoked. Try again.")); }
            setRevoking(null);
        }}>
            <p>Anything using it loses access right away, and it cannot be brought back.{revoking?.lastUsedAt && Date.now() - new Date(revoking.lastUsedAt).getTime() < 7 * 86_400_000 ? " It was used in the last week, so something may still depend on it." : ""}</p>
        </ConfirmDialog>
    </main>;
}
