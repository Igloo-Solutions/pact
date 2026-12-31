"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { CheckRow, CopyButton, Field, Segmented } from "@/components/settings/kit";
import { ACCESS_GROUPS, PRESETS, expiryDate, matchPreset, offeredScopes, offeredSections, presetScopes, setScopes, setSection, type Access, type Expiry, type Role } from "./key-access";
import { problem, send, type AgentIdentity, type ApiKey, type BoardOption, type Member } from "./shared";

export type KeyDraft = { mode: "create"; from?: ApiKey } | { mode: "edit"; key: ApiKey; renew?: boolean };
const EXPIRIES = [{ value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "365", label: "1 year" }, { value: "never", label: "Never" }, { value: "custom", label: "Pick a date" }] as const;
const day = (date: Date) => date.toLocaleDateString("en-US", { weekday: "short", month: "long", day: "numeric", year: "numeric" });
const tomorrow = () => new Date(Date.now() + 86_400_000).toLocaleDateString("en-CA");

/** One form makes a key and changes it later, so everything a key can do is settled in one place. */
export function KeySheet({ draft, admin, userId, role, members, agents, boards, onClose, onCreated, onSaved, onSetUp }: {
    draft: KeyDraft | null; admin: boolean; userId: string; role: Role; members: Member[]; agents: AgentIdentity[]; boards: BoardOption[];
    onClose: () => void; onCreated: (key: ApiKey, token: string) => void; onSaved: (key: ApiKey) => void; onSetUp: () => void;
}) {
    const [token, setToken] = useState<string | null>(null);
    return <Sheet open={!!draft} onOpenChange={open => { if (!open) { setToken(null); onClose(); } }}>
        {/* A new key is shown once, so a stray click outside must not throw it away. */}
        <SheetContent className="side-form" onInteractOutside={event => { if (token) event.preventDefault(); }}>
            {token ? <NewKey token={token} onDone={() => { setToken(null); onClose(); }} onSetUp={() => { setToken(null); onSetUp(); }} />
                : draft && <KeyForm key={draft.mode === "edit" ? draft.key.id : `new-${draft.from?.id ?? ""}`} {...{ draft, admin, userId, role, members, agents, boards, onClose, onSaved }} onCreated={(key, secret) => { setToken(secret); onCreated(key, secret); }} />}
        </SheetContent>
    </Sheet>;
}

function NewKey({ token, onDone, onSetUp }: { token: string; onDone: () => void; onSetUp: () => void }) {
    return <div className="new-key">
        <SheetTitle>Your key is ready</SheetTitle>
        <SheetDescription>Copy it now. PACT keeps only a fingerprint of it, so nobody can show it to you again.</SheetDescription>
        <div className="key-token"><code>{token}</code><CopyButton value={token} label="Copy key" variant="default" /></div>
        <p>Put it straight into the terminal prompt or client settings that ask for it. Never paste it into a chat, a task or a document.</p>
        <div className="side-form-foot"><Button type="button" variant="outline" onClick={onDone}>Done</Button><Button type="button" onClick={onSetUp}>Set up an agent with it</Button></div>
    </div>;
}

function KeyForm({ draft, admin, userId, role, members, agents, boards, onClose, onCreated, onSaved }: {
    draft: KeyDraft; admin: boolean; userId: string; role: Role; members: Member[]; agents: AgentIdentity[]; boards: BoardOption[];
    onClose: () => void; onCreated: (key: ApiKey, token: string) => void; onSaved: (key: ApiKey) => void;
}) {
    const editing = draft.mode === "edit" ? draft.key : null, from = draft.mode === "edit" ? draft.key : draft.from;
    const [name, setName] = useState(editing?.name ?? (from ? `${from.name} copy`.slice(0, 80) : ""));
    const [sponsor, setSponsor] = useState(from?.sponsorId ?? userId);
    const [agentId, setAgentId] = useState(from ? from.agentId ?? "none" : "");
    const [expiry, setExpiry] = useState<Expiry>(editing ? draft.mode === "edit" && draft.renew ? "90" : "keep" : from && !from.expiresAt ? "never" : "30");
    const [custom, setCustom] = useState("");
    const [boardFilter, setBoardFilter] = useState("");
    const [busy, setBusy] = useState(false), [error, setError] = useState("");
    const errorLine = useRef<HTMLParagraphElement>(null);
    useEffect(() => { if (error) errorLine.current?.scrollIntoView({ block: "nearest" }); }, [error]);

    const own = sponsor === userId;
    const sponsorRole: Role = own ? role : members.find(member => String(member.id) === sponsor)?.role ?? "reader";
    const offered = useMemo(() => offeredScopes(sponsorRole, own, editing?.scopes), [sponsorRole, own, editing]);
    const sections = offeredSections(sponsorRole);
    const [access, setAccess] = useState<Access>(() => from
        ? { scopes: from.scopes.filter(scope => editing || offered.includes(scope)), sections: from.sectionScopes, allBoards: !!from.allBoards, boardIds: from.boardIds ?? [] }
        : { scopes: presetScopes("read", offered), sections: ["documentation"], allBoards: true, boardIds: [] });
    // Permissions an older key carries that this form no longer hands out. They stay until someone takes them off.
    const older = access.scopes.filter(scope => !offered.includes(scope));
    const preset = older.length ? null : matchPreset(access.scopes, offered);
    const everything = offered.every(scope => access.scopes.includes(scope)) && sections.every(section => access.sections.includes(section.value));

    const chooseSponsor = (next: string) => {
        const nextOwn = next === userId, nextRole: Role = nextOwn ? role : members.find(member => String(member.id) === next)?.role ?? "reader";
        const can = offeredScopes(nextRole, nextOwn), can2 = offeredSections(nextRole).map(section => section.value as string);
        setSponsor(next); setAgentId("");
        setAccess(current => ({ ...current, scopes: preset ? presetScopes(preset, can) : current.scopes.filter(scope => can.includes(scope)), sections: current.sections.filter(section => can2.includes(section)) }));
    };
    const sponsorAgents = agents.filter(agent => !agent.disabled && (admin || agent.sponsor_user_id === userId));
    /** The identity the server picks by default: the oldest active one this member is responsible for. */
    const mainAgent = agents.filter(agent => !agent.disabled && agent.sponsor_user_id === sponsor).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.handle.localeCompare(b.handle))[0];
    const until = expiryDate(expiry, custom);
    const shownBoards = boards.filter(board => `${board.name} ${board.key}`.toLowerCase().includes(boardFilter.trim().toLowerCase()));

    async function submit(event: React.FormEvent) {
        event.preventDefault();
        setError("");
        if (!access.scopes.length) return setError("Give the key at least one permission.");
        if (expiry === "custom" && (!until || until.getTime() <= Date.now())) return setError("Pick an end date in the future.");
        if (access.scopes.includes("email:manage") && !access.allBoards) return setError("Running email intake needs every board. Choose all boards or take that permission off.");
        const end = expiry === "keep" ? {} : expiry === "never" ? { neverExpires: true } : { expiresAt: until!.toISOString() };
        const reach = { scopes: access.scopes, sectionScopes: access.sections, boardIds: access.allBoards ? [] : access.boardIds, allBoards: access.allBoards };
        setBusy(true);
        try {
            if (editing) {
                const saved = await send<Partial<ApiKey>>(`/api/v1/api-keys/${editing.id}`, "PATCH", { name, ...end, ...reach });
                onSaved({ ...editing, ...saved, id: editing.id });
            } else {
                const { key, token } = await send<{ key: ApiKey; token: string }>("/api/v1/api-keys", "POST", { name, sponsorId: own ? undefined : sponsor, agentId: agentId === "none" ? null : agentId || undefined, ...end, ...reach });
                onCreated({ ...key, sponsorId: sponsor }, token);
            }
        } catch (failure) { setError(problem(failure, "The key was not saved. Try again.")); }
        finally { setBusy(false); }
    }

    return <form className="key-form" onSubmit={submit}>
        <header><SheetTitle>{editing ? "Edit key" : "Create a key"}</SheetTitle>
            <SheetDescription>{editing ? "The secret stays the same, so the agent using it keeps working." : "A key lets one agent or tool work here, with no more rights than its sponsor has."}</SheetDescription></header>
        <div className="side-form-body">
            <Field label="Name" hint="Say where it lives, so you know which one to revoke."><input name="name" required maxLength={80} autoComplete="off" data-1p-ignore placeholder="Claude Code on my laptop" value={name} onChange={event => setName(event.target.value)} /></Field>

            {!editing && <div className="field-pair">
                {admin && <Field label="Sponsor" hint="It stops working if their account is turned off."><select name="sponsorId" value={sponsor} onChange={event => chooseSponsor(event.target.value)}><option value={userId}>Me</option>{members.filter(member => String(member.id) !== userId && !member.disabled).map(member => <option key={member.id} value={member.id}>{member.displayName || member.email}</option>)}</select></Field>}
                <Field label="Works as" hint={agentId === "none" ? "It has no inbox or @handle of its own." : "An agent has its own @handle and inbox, and signs its own work."}><select name="agentId" value={agentId} onChange={event => setAgentId(event.target.value)}>
                    <option value="">{mainAgent ? `@${mainAgent.handle}` : own ? "My agent, created now" : "Their agent, created now"}</option>
                    {sponsorAgents.filter(agent => agent.id !== mainAgent?.id).map(agent => <option key={agent.id} value={agent.id}>@{agent.handle}</option>)}
                    <option value="none">{own ? "Me, with no agent" : "The sponsor, with no agent"}</option>
                </select></Field>
            </div>}

            <fieldset className="form-block">
                <legend>Expires</legend>
                <Segmented name="expiry" label="Expires" value={expiry} onChange={setExpiry} options={editing ? [{ value: "keep" as const, label: editing.expiresAt ? "Keep" : "Never" }, ...EXPIRIES.filter(option => editing.expiresAt || option.value !== "never")] : EXPIRIES} />
                {expiry === "custom" && <Field label="End date"><input type="date" name="expiresOn" required min={tomorrow()} value={custom} onChange={event => setCustom(event.target.value)} /></Field>}
                <p className="form-note" aria-live="polite">{expiry === "never" || (expiry === "keep" && !editing?.expiresAt) ? "It works until someone revokes it. Revoke it when the agent or machine holding it is retired."
                    : expiry === "keep" ? `${new Date(editing!.expiresAt!).getTime() > Date.now() ? "It stops working on" : "It stopped working on"} ${day(new Date(editing!.expiresAt!))}.`
                    : until ? `It stops working on ${day(until)}. You can renew it any time without a new secret.` : "It stops working at the end of the day you pick."}</p>
            </fieldset>

            <fieldset className="form-block">
                <legend>Permissions</legend>
                <div className="permission-bar">
                    <Segmented name="preset" label="Start from" value={preset} onChange={next => setAccess(current => setScopes({ ...current, scopes: [], sections: next === "all" ? sections.map(section => section.value) : current.sections }, presetScopes(next, offered), true))} options={PRESETS.filter(option => option.value !== "write" || presetScopes("write", offered).length !== presetScopes("read", offered).length)} />
                    <span><button type="button" className="text-button" disabled={everything} onClick={() => setAccess(current => setScopes({ ...current, sections: sections.map(section => section.value) }, offered, true))}>Select all</button><button type="button" className="text-button" disabled={!access.scopes.length} onClick={() => setAccess(current => ({ ...current, scopes: [] }))}>Clear</button></span>
                </div>
                <div className="permission-groups">
                    {ACCESS_GROUPS.map(group => {
                        const available = group.permissions.filter(permission => offered.includes(permission.scope));
                        if (!available.length) return null;
                        const on = available.filter(permission => access.scopes.includes(permission.scope)).length;
                        return <section key={group.id} aria-label={group.label}>
                            <label className="permission-group"><input type="checkbox" className="check" aria-label={`${group.label}, all`} checked={on === available.length} ref={box => { if (box) box.indeterminate = on > 0 && on < available.length; }} onChange={event => setAccess(current => setScopes(current, available.map(permission => permission.scope), event.target.checked))} /><strong>{group.label}</strong><small>{on} of {available.length}</small></label>
                            <div>
                                {available.map(permission => <CheckRow key={permission.scope} name="scopes" value={permission.scope} label={permission.label} hint={permission.hint} tag={permission.scope} checked={access.scopes.includes(permission.scope)} disabled={permission.scope === "wiki:approve" && !own && !access.scopes.includes(permission.scope)} onChange={event => { const checked = event.target.checked; setAccess(current => setScopes(current, [permission.scope], checked)); }} />)}
                                {group.id === "wiki" && sections.length > 1 && access.scopes.some(scope => scope.startsWith("wiki:")) && <div className="permission-sections"><span>Reaches</span>{sections.map(section => <label key={section.value}><input type="checkbox" className="check" name="sectionScopes" value={section.value} checked={access.sections.includes(section.value)} onChange={event => { const checked = event.target.checked; setAccess(current => setSection(current, section.value, checked)); }} />{section.label}</label>)}</div>}
                            </div>
                        </section>;
                    })}
                    {older.length > 0 && <section aria-label="From an earlier version"><p className="permission-group"><strong>From an earlier version</strong></p><div>{older.map(scope => <CheckRow key={scope} label="Kept from when the key was made" tag={scope} checked onChange={() => setAccess(current => ({ ...current, scopes: current.scopes.filter(value => value !== scope) }))} />)}</div></section>}
                </div>
                {access.scopes.includes("wiki:approve") && <p className="form-note is-strong"><ShieldCheck size={15} /><span>With approvals on, this key can record agreement in {own ? "your" : "the sponsor's"} name. The last agreement a decision needs publishes its wording.</span></p>}
            </fieldset>

            <fieldset className="form-block">
                <legend>Boards</legend>
                <Segmented name="boards" label="Boards" value={access.allBoards ? "all" : "some"} onChange={next => setAccess(current => ({ ...current, allBoards: next === "all" }))} options={[{ value: "all", label: "Every board, new ones too" }, { value: "some", label: "Only some" }]} />
                {!access.allBoards && (boards.length ? <div className="board-picks">
                    <div className="board-picks-bar">{boards.length > 8 ? <input type="search" aria-label="Find a board" placeholder="Find a board" value={boardFilter} onChange={event => setBoardFilter(event.target.value)} /> : <small>{access.boardIds.length} of {boards.length} chosen</small>}
                        <span><button type="button" className="text-button" onClick={() => setAccess(current => ({ ...current, boardIds: [...new Set([...current.boardIds, ...shownBoards.map(board => board.id)])] }))}>Select all</button><button type="button" className="text-button" disabled={!access.boardIds.length} onClick={() => setAccess(current => ({ ...current, boardIds: [] }))}>Clear</button></span></div>
                    <div className="board-picks-list">{shownBoards.map(board => <CheckRow key={board.id} name="boardIds" value={board.id} label={board.name} tag={board.key} checked={access.boardIds.includes(board.id)} onChange={event => { const checked = event.target.checked; setAccess(current => ({ ...current, boardIds: checked ? [...current.boardIds, board.id] : current.boardIds.filter(value => value !== board.id) })); }} />)}{!shownBoards.length && <p className="form-note">No board matches that.</p>}</div>
                    {!access.boardIds.length && <p className="form-note">With no board chosen, the key cannot see any task or POC.</p>}
                </div> : <p className="form-note">There are no boards yet.</p>)}
            </fieldset>
        </div>
        <footer className="side-form-foot">
            {error && <p role="alert" ref={errorLine}>{error}</p>}
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{editing ? busy ? "Saving..." : "Save changes" : busy ? "Creating..." : "Create key"}</Button>
        </footer>
    </form>;
}
