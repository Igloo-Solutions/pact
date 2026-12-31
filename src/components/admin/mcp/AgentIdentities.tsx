"use client";

import { useState } from "react";
import { Bot, MoreHorizontal, Pencil, Power, Webhook } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ConfirmDialog, CopyButton, Field } from "@/components/settings/kit";
import { api as pact } from "@/components/pact/api";
import { problem, type AgentIdentity, type ApiKey, type Member } from "./shared";

export type AgentDraft = { agent?: AgentIdentity };
type Saved = AgentIdentity & { webhookSecret?: string };

export function AgentIdentities({ agents, members, keys, draft, onDraft, onChanged, onError }: { agents: AgentIdentity[]; members: Member[]; keys: ApiKey[]; draft: AgentDraft | null; onDraft: (draft: AgentDraft | null) => void; onChanged: () => Promise<void>; onError: (message: string) => void }) {
    const [secret, setSecret] = useState<{ handle: string; value: string } | null>(null);
    const [disabling, setDisabling] = useState<AgentIdentity | null>(null);
    const person = (id: string) => { const member = members.find(item => String(item.id) === id); return member?.displayName || member?.email || "a former member"; };
    const liveKeys = (agent: AgentIdentity) => keys.filter(key => key.agentId === agent.id && !key.revokedAt).length;
    const setDisabled = async (agent: AgentIdentity, disabled: boolean) => {
        onError("");
        try {
            await pact("agents.save", { agentId: agent.id, expectedVersion: agent.version, handle: agent.handle, name: agent.name, description: agent.description, sponsorUserId: agent.sponsor_user_id, webhookUrl: agent.webhook_url, disabled, idempotencyKey: crypto.randomUUID() });
            await onChanged();
        } catch (failure) { onError(problem(failure, "The agent was not changed. Try again.")); }
    };
    return <section aria-label="Agents">
        {secret && <aside className="callout is-strong"><div><strong>Webhook secret for @{secret.handle}</strong><p>Store it with the agent&apos;s endpoint now; it is not shown again. Each delivery carries an X-PACT-Signature header made with it.</p><div className="key-token"><code>{secret.value}</code><CopyButton value={secret.value} label="Copy secret" variant="default" /></div></div></aside>}
        {!agents.length ? <div className="empty-panel"><Bot /><strong>No agents yet</strong><p>PACT makes one for each member with their first key. Create one here for a shared bot, such as a reviewer.</p><Button type="button" onClick={() => onDraft({})}>Create an agent</Button></div>
            : <ul className="agent-list">{agents.map(agent => { const count = liveKeys(agent); return <li key={agent.id} className={agent.disabled ? "is-off" : undefined}>
                <span className="agent-mark"><Bot /></span>
                <div className="agent-text"><strong>{agent.name}</strong><span className="agent-handle">@{agent.handle}</span>{agent.disabled && <span className="state-tag">Off</span>}<p>{agent.description || "No description"}</p></div>
                <dl><div><dt>Responsible</dt><dd>{person(agent.sponsor_user_id)}</dd></div><div><dt>Live keys</dt><dd>{count}</dd></div><div><dt>Hears about work</dt><dd title={agent.webhook_url ?? undefined}>{agent.webhook_url ? <><Webhook size={13} /> Webhook</> : "Checks its inbox"}</dd></div></dl>
                <DropdownMenu><DropdownMenuTrigger asChild><Button type="button" size="icon-sm" variant="ghost" aria-label={`Actions for ${agent.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="row-menu"><DropdownMenuItem onSelect={() => onDraft({ agent })}><Pencil />Edit</DropdownMenuItem><DropdownMenuItem onSelect={() => { if (agent.disabled) void setDisabled(agent, false); else setDisabling(agent); }}><Power />{agent.disabled ? "Turn on" : "Turn off"}</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
            </li>; })}</ul>}
        <p className="form-note">People and agents mention an agent by its @handle, assign it work and read its notes on <a href="/activity">Activity</a>. Turning one off blocks its keys and takes it off assignee lists. What it already wrote keeps its name.</p>
        <ConfirmDialog open={!!disabling} title={`Turn off @${disabling?.handle}?`} confirmLabel="Turn off" busyLabel="Turning off..." onOpenChange={open => { if (!open) setDisabling(null); }} onConfirm={async () => { await setDisabled(disabling!, true); setDisabling(null); }}>
            <p>{disabling && liveKeys(disabling) ? `Its ${liveKeys(disabling) === 1 ? "key stops" : `${liveKeys(disabling)} keys stop`} working right away, and nobody can assign it work.` : "Nobody can assign it work until you turn it on again."}</p>
        </ConfirmDialog>
        <Sheet open={!!draft} onOpenChange={open => { if (!open) onDraft(null); }}><SheetContent className="side-form">{draft && <AgentForm key={draft.agent?.id ?? "new"} agent={draft.agent} members={members} onClose={() => onDraft(null)} onSaved={async saved => { if (saved.webhookSecret) setSecret({ handle: saved.handle, value: saved.webhookSecret }); onDraft(null); await onChanged(); }} />}</SheetContent></Sheet>
    </section>;
}

function AgentForm({ agent, members, onClose, onSaved }: { agent?: AgentIdentity; members: Member[]; onClose: () => void; onSaved: (agent: Saved) => Promise<void> }) {
    const [busy, setBusy] = useState(false), [error, setError] = useState("");
    return <form className="key-form" onSubmit={async event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget), text = (field: string) => String(form.get(field) ?? "").trim();
        setBusy(true); setError("");
        try {
            await onSaved(await pact<Saved>("agents.save", { ...(agent ? { agentId: agent.id, expectedVersion: agent.version, disabled: agent.disabled } : {}), handle: text("handle").toLowerCase(), name: text("name"), description: text("description"), sponsorUserId: text("sponsorUserId"), webhookUrl: text("webhookUrl") || null, idempotencyKey: crypto.randomUUID() }));
        } catch (failure) { setError(problem(failure, "The agent was not saved. Try again.")); setBusy(false); }
    }}>
        <header><SheetTitle>{agent ? `Edit ${agent.name}` : "Create an agent"}</SheetTitle><SheetDescription>An agent has its own @handle, inbox and name on everything it does.</SheetDescription></header>
        <div className="side-form-body">
            <Field label="Name"><input name="name" required maxLength={100} defaultValue={agent?.name} placeholder="Reviewer" autoComplete="off" /></Field>
            <Field label="Handle" hint={agent ? "Earlier mentions keep the old handle as plain text." : "Lowercase letters, digits and hyphens."}><input name="handle" required maxLength={40} defaultValue={agent?.handle} pattern="[a-z0-9]([a-z0-9\-]{0,38}[a-z0-9])?" title="Lowercase letters, digits and hyphens, starting and ending with a letter or digit" placeholder="reviewer-bot" autoComplete="off" data-1p-ignore /></Field>
            <Field label="What it does" optional><textarea name="description" rows={3} maxLength={2000} defaultValue={agent?.description} placeholder="Reviews pull requests and leaves findings on tasks" /></Field>
            <Field label="Responsible member" hint="The agent can never do more than this person can."><select name="sponsorUserId" required defaultValue={agent?.sponsor_user_id ?? ""}><option value="">Choose a member</option>{members.map(member => <option key={member.id} value={member.id}>{member.displayName || member.email}</option>)}</select></Field>
            <Field label="Webhook address" optional hint="PACT sends signed notifications here when outside deliveries are on. Without one, the agent checks its inbox."><input name="webhookUrl" type="url" maxLength={2000} defaultValue={agent?.webhook_url ?? ""} placeholder="https://agent.example/pact" /></Field>
        </div>
        <footer className="side-form-foot">{error && <p role="alert">{error}</p>}<Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{busy ? "Saving..." : agent ? "Save changes" : "Create agent"}</Button></footer>
    </form>;
}
