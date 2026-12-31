"use client";
import { previewWorkHref } from "@/lib/task-query";
import { useMemo, useState } from "react";
import { Bot, MoreHorizontal, Plus, Search, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Team } from "@/modules/teams";
import { api, operationKey } from "./api";
import { Avatar, personName, type Person } from "./Avatar";
import { PageHeader } from "./PageHeader";
import { useWorkspace } from "./workspace-data";

type Choice = Person & { id: string; name: string };

/** A handle suggested from the team name while the administrator has not typed one. */
const handleFrom = (name: string) => name.toLowerCase().replace(/\bteam\b/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 40).replace(/-+$/, "");

function personFor(member: Team["members"][number], people: Choice[]) {
    return people.find(c => c.id === member.id) ?? { ...member, displayName: member.name };
}

/** Members and agents with the names the cards show. An agent keeps its name, so it can be found by name or handle. */
function usePeople(): Choice[] {
    const { members, allAgents } = useWorkspace();
    return useMemo(() => [
        ...members.map(m => ({ ...m, name: personName(m) })),
        ...allAgents.map(a => ({ ...a, kind: "agent" as const, name: a.name || "@" + a.handle })),
    ], [members, allAgents]);
}

/** Someone still on the team but no longer in the workspace, such as a deleted account, stays listed so they can be removed. */
function withFormerMembers(people: Choice[], team?: Team): Choice[] {
    const missing = (team?.members ?? []).filter(m => !people.some(p => p.id === m.id));
    return [...people, ...missing.map(m => ({ id: m.id, kind: m.kind, name: m.name && m.name !== m.id ? m.name : "Former member", handle: m.handle, disabled: true }))];
}

/** Search, then tick people and agents. Who is on the team stays visible above the list as removable chips. */
function TeamMemberPicker({ people, selected, onChange }: { people: Choice[]; selected: string[]; onChange: (ids: string[]) => void }) {
    const [query, setQuery] = useState("");
    const chosen = selected.map(id => people.find(p => p.id === id)).filter((p): p is Choice => !!p);
    const q = query.trim().toLowerCase().replace(/^@/, "");
    const shown = people.filter(p => (!p.disabled || selected.includes(p.id)) && (!q || p.name.toLowerCase().includes(q) || (p.handle ?? "").toLowerCase().includes(q)));
    const groups: [string, Choice[]][] = [["People", shown.filter(p => p.kind !== "agent")], ["Agents", shown.filter(p => p.kind === "agent")]];
    const toggle = (id: string, on: boolean) => onChange(on ? [...selected, id] : selected.filter(s => s !== id));
    return <div className="team-picker">
        <div className="team-chips" aria-live="polite">
            {chosen.length ? chosen.map(p => <span className="team-chip" key={p.id}>
                <Avatar person={{ ...p, email: null }} size={18} />{p.name}
                <button type="button" aria-label={`Remove ${p.name}`} onClick={() => toggle(p.id, false)}><X size={12} /></button>
            </span>) : <span className="muted">Nobody yet. Pick people and agents below.</span>}
        </div>
        <label className="team-search"><Search size={14} aria-hidden="true" /><input type="search" aria-label="Find people and agents" placeholder="Find people and agents" value={query} onChange={e => setQuery(e.target.value)}
            // Enter here would submit the team half-picked; it only searches.
            onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault(); }} /></label>
        <div className="offer-options team-options">
            {groups.map(([label, list]) => list.length > 0 && <div key={label} role="group" aria-label={label}>
                <p className="team-options-label">{label}</p>
                {list.map(p => <label key={p.id}>
                    <input aria-label={p.handle ? "@" + p.handle : p.name} type="checkbox" checked={selected.includes(p.id)} onChange={e => toggle(p.id, e.target.checked)} />
                    <Avatar person={{ ...p, email: null }} size={20} />
                    <span>{p.name}{p.disabled && " (inactive)"}</span>
                    {p.handle && p.name !== "@" + p.handle && <small className="muted">@{p.handle}</small>}
                </label>)}
            </div>)}
            {!shown.length && <p className="muted team-options-empty">No one matches “{query}”.</p>}
        </div>
    </div>;
}

function TeamDialog({ team, people: workspacePeople, onClose }: { team?: Team; people: Choice[]; onClose: () => void }) {
    const { reload } = useWorkspace(), people = useMemo(() => withFormerMembers(workspacePeople, team), [workspacePeople, team]);
    const [name, setName] = useState(team?.name ?? ""), [handle, setHandle] = useState(team?.handle ?? ""), [handleTouched, setHandleTouched] = useState(!!team);
    const [description, setDescription] = useState(team?.description ?? ""), [members, setMembers] = useState(team?.members.map(m => m.id) ?? []);
    const [busy, setBusy] = useState(false), [error, setError] = useState("");
    const save = async () => {
        setBusy(true); setError("");
        try {
            await api("teams.save", { teamId: team?.id, expectedVersion: team?.version, name, handle, description, members, archived: team?.archived, idempotencyKey: operationKey() });
            onClose();
        } catch (e) {
            setError(e instanceof Error ? e.message : "Could not save the team");
            // Someone else may have changed the team; read it again so reopening the dialog starts from the latest version.
            void reload();
        }
        finally { setBusy(false); }
    };
    return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}><DialogContent className="member-dialog team-dialog">
        <DialogTitle>{team ? `Edit ${team.name}` : "Create a team"}</DialogTitle>
        <DialogDescription>Members who can edit tasks can take work offered to the team. Mention its handle to notify everyone on it.</DialogDescription>
        <form onSubmit={e => { e.preventDefault(); void save(); }}>
            <div className="team-dialog-row">
                <label>Team name<input required autoFocus maxLength={100} value={name} placeholder="Design" onChange={e => { setName(e.target.value); if (!handleTouched) setHandle(handleFrom(e.target.value)); }} /></label>
                <label>Team handle<span className="team-handle-input"><span aria-hidden="true">@</span><input required maxLength={40} value={handle} placeholder="design" autoCapitalize="none" spellCheck={false} onChange={e => { setHandle(e.target.value); setHandleTouched(true); }} /></span></label>
            </div>
            <label>What this team does<textarea maxLength={4000} rows={3} value={description} placeholder="Which work is offered to this team and how its members pick it up" onChange={e => setDescription(e.target.value)} /></label>
            <fieldset><legend>Members <span className="muted">· {members.length}</span></legend><TeamMemberPicker people={people} selected={members} onChange={setMembers} /></fieldset>
            {error && <p role="alert" className="team-dialog-error">{error}</p>}
            <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy}>{team ? "Save team" : "Create team"}</Button></DialogFooter>
        </form>
    </DialogContent></Dialog>;
}

function TeamCard({ team, people, onEdit, onArchive, busy }: { team: Team; people: Choice[]; onEdit: () => void; onArchive: () => void; busy: boolean }) {
    const humans = team.members.filter(m => m.kind === "person").length, agents = team.members.length - humans;
    const count = [humans && `${humans} ${humans === 1 ? "person" : "people"}`, agents && `${agents} agent${agents === 1 ? "" : "s"}`].filter(Boolean).join(" · ") || "No members";
    return <article className={`team-card${team.archived ? " is-archived" : ""}`} aria-label={team.name}>
        <header>
            <span className="team-icon" aria-hidden="true"><Users size={18} /></span>
            <div className="team-title"><strong>{team.name}</strong><span className="muted">@{team.handle}{team.archived && " · Archived"}</span></div>
            <DropdownMenu modal={false}><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`Actions for ${team.name}`}><MoreHorizontal size={15} /></Button></DropdownMenuTrigger><DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={onEdit}>Edit</DropdownMenuItem>
                <DropdownMenuItem onSelect={onArchive}>{team.archived ? "Restore" : "Archive"}</DropdownMenuItem>
            </DropdownMenuContent></DropdownMenu>
        </header>
        {team.description ? <p className="team-description">{team.description}</p> : <p className="team-description muted">No description yet.</p>}
        <div className="team-members">
            <small className="muted">{count}</small>
            <ul>{team.members.map(m => <li key={m.id} title={m.handle ? "@" + m.handle : undefined}>{(() => {
                const person = personFor(m, people), body = <><Avatar person={person} size={22} />{m.kind === "agent" && <Bot size={12} aria-label="agent" />}<span>{m.name}</span></>;
                // Only active members have work to preview; a disabled or former member is listed without a link.
                return people.some(p => p.id === m.id && !p.disabled) ? <a className="inline-flex items-center gap-1 hover:underline" href={previewWorkHref(m.id)}>{body}</a> : <span className="inline-flex items-center gap-1">{body}</span>;
            })()}</li>)}</ul>
        </div>
        {!team.archived && <Button className="team-edit" type="button" size="sm" variant="outline" disabled={busy} onClick={onEdit}>Edit team</Button>}
    </article>;
}

/** Teams: who can take work offered to a group. Administrators create, edit, archive and restore them here. */
export function TeamSettings() {
    const { teams, me, reload } = useWorkspace(), people = usePeople();
    const [editing, setEditing] = useState<Team | "new">(), [busy, setBusy] = useState(false), [error, setError] = useState(""), [showArchived, setShowArchived] = useState(false);
    const [active, archived] = useMemo(() => [teams.filter(t => !t.archived), teams.filter(t => t.archived)], [teams]);
    if (me.role !== "admin") return null;
    const archive = async (team: Team) => {
        setBusy(true); setError("");
        try { await api("teams.save", { teamId: team.id, expectedVersion: team.version, handle: team.handle, name: team.name, members: team.members.map(m => m.id), archived: !team.archived, idempotencyKey: operationKey() }); }
        catch (e) { setError(e instanceof Error ? e.message : "Could not save the team"); void reload(); }
        finally { setBusy(false); }
    };
    const card = (team: Team) => <TeamCard key={team.id} team={team} people={people} busy={busy} onEdit={() => setEditing(team)} onArchive={() => void archive(team)} />;
    return <main className="pact-page settings-page teams-page" id="teams" aria-label="Teams">
        <PageHeader title="Teams" lede="Offer a task to a team and anyone on it can take it. Mention the team's handle to tell them all. Taking someone off a team leaves the work they already took with them." actions={<Button type="button" onClick={() => setEditing("new")}><Plus aria-hidden="true" />Create team</Button>} />
        {error && <p role="alert">{error}</p>}
        {active.length ? <div className="team-grid">{active.map(card)}</div> : <div className="team-empty">
            <Users size={28} aria-hidden="true" />
            <strong>{archived.length ? "No active teams" : "No teams yet"}</strong>
            <p className="muted">Group the people and agents who share a kind of work, such as development or QA, so tasks can be offered to all of them at once.{archived.length ? " Restore an archived team below or create a new one." : ""}</p>
            <Button type="button" onClick={() => setEditing("new")}>{archived.length ? "Create a team" : "Create the first team"}</Button>
        </div>}
        {archived.length > 0 && <section className="team-archived" aria-label="Archived teams">
            <Button type="button" variant="ghost" size="sm" aria-expanded={showArchived} onClick={() => setShowArchived(v => !v)}>{showArchived ? "Hide" : "Show"} {archived.length} archived team{archived.length === 1 ? "" : "s"}</Button>
            {showArchived && <div className="team-grid">{archived.map(card)}</div>}
        </section>}
        {editing && <TeamDialog team={editing === "new" ? undefined : editing} people={people} onClose={() => setEditing(undefined)} />}
    </main>;
}
