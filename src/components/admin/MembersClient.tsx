"use client";
import { previewWorkHref } from "@/lib/task-query";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { CheckRow, CopyButton, Field, SwitchRow } from "@/components/settings/kit";
import { ListSkeleton } from "@/components/pact/Loading";
import { PageHeader } from "@/components/pact/PageHeader";
import { SECTION_SCOPES } from "@/lib/auth-types";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/password-rules";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Avatar } from "@/components/pact/Avatar";
import { useWorkspace } from "@/components/pact/workspace-data";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { MoreHorizontal, Plus } from "lucide-react";
import { AdminError, admin, formatWhen } from "./adminApi";

type Member = { id: number; email: string; role: string; disabled: boolean; displayName: string | null; avatar: string | null; handle: string | null; sectionScopes: string[]; createdAt: string; loginAttempts: number; lockUntil: string | null };
const ROLES = [["admin", "Admin", "Manages members, boards, settings and everything else."], ["editor", "Editor", "Works on tasks and proposes changes to documents."], ["contributor", "Contributor", "Works on tasks and proposes changes, the same as an editor."], ["reader", "Reader", "Reads everything and answers decisions that name them."]] as const;
const roleLabel = (role: string) => ROLES.find(([value]) => value === role)?.[1] ?? role;
const SECTION_LABELS: Record<string, string> = { overview: "Project overview", branding: "Branding", "product-workflows": "Product workflows", documentation: "Documents, sources and decisions", roadmap: "Roadmap", "agent-rules": "Agent rules" };

/** The field a failed save names, so the form outlines it and shows the message beneath it. */
function errorField(error: unknown): string | null {
    const field = error instanceof AdminError ? (error.details as { field?: unknown } | undefined)?.field : undefined;
    return typeof field === "string" ? field : null;
}

function MemberForm({ member, currentUserId, onSaved, onCancel }: { member?: Member; currentUserId: number; onSaved: () => void; onCancel: () => void }) {
    const [role, setRole] = useState(member?.role ?? "reader");
    const [error, setError] = useState(""), [errorFor, setErrorFor] = useState<string | null>(null), [busy, setBusy] = useState(false);
    const self = member?.id === currentUserId;
    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault(); setBusy(true); setError(""); setErrorFor(null);
        const element = event.currentTarget, form = new FormData(element);
        const data: Record<string, unknown> = {
            email: String(form.get("email") ?? "").trim(), role: String(form.get("role")), sectionScopes: form.getAll("sectionScopes").map(String),
            displayName: String(form.get("displayName") ?? "").trim() || null, handle: String(form.get("handle") ?? "").trim() || null, disabled: form.get("disabled") === "on",
        };
        const password = String(form.get("password") ?? "");
        if (password) data.password = password;
        const currentPassword = String(form.get("currentPassword") ?? "");
        if (currentPassword) data.currentPassword = currentPassword;
        try {
            if (member) await admin("members.update", { id: member.id, data }); else { if (!password) throw new AdminError("A password is required for a new member", "VALIDATION_ERROR", { field: "password" }); await admin("members.create", data); }
            onSaved();
        } catch (saveError) {
            const field = errorField(saveError);
            setError(saveError instanceof Error ? saveError.message : "The member was not saved. Try again."); setErrorFor(field);
            if (field) (element.elements.namedItem(field) as HTMLElement | null)?.focus?.();
        }
        finally { setBusy(false); }
    }
    const invalid = (name: string) => errorFor === name || undefined;
    const fieldError = (name: string) => errorFor === name ? <span id={`member-${name}-error`}>{error}</span> : null;
    const described = (name: string) => errorFor === name ? `member-${name}-error` : undefined;
    const mark = (name: string) => ({ name, "aria-invalid": invalid(name), "aria-describedby": described(name) });
    // Password managers fill the text field nearest a password; keep them to email and password.
    const notASecret = { autoComplete: "off", "data-1p-ignore": true, "data-lpignore": "true", "data-bwignore": true };
    // Editing the field that failed clears its mark and message.
    return <form className="key-form member-form" aria-label={member ? "Edit member" : "Add a member"} onSubmit={submit} onInput={event => { if ((event.target as HTMLInputElement).name === errorFor) setErrorFor(null); }}>
        <header><SheetTitle>{member ? `Edit ${member.displayName || member.email}` : "Add a member"}</SheetTitle><SheetDescription>{member ? "Changes apply right away, including to the keys this member sponsors." : "They can sign in as soon as you give them the password."}</SheetDescription></header>
        <div className="side-form-body">
            <Field label="Email" error={fieldError("email")}><input {...mark("email")} type="email" required defaultValue={member?.email ?? ""} autoComplete="username" /></Field>
            <div className="field-pair">
                <Field label="Display name" optional hint="Shown on tasks, comments and activity." error={fieldError("displayName")}><input {...mark("displayName")} maxLength={80} defaultValue={member?.displayName ?? ""} {...notASecret} /></Field>
                <Field label="Handle" optional hint="For @mentions. Left blank, PACT picks one from the name." error={fieldError("handle")}><input {...mark("handle")} maxLength={41} defaultValue={member?.handle ?? ""} autoCapitalize="none" spellCheck={false} {...notASecret} /></Field>
            </div>
            <Field label="Role" hint={self ? "You cannot change your own role." : ROLES.find(([value]) => value === role)?.[2]}><select name="role" value={role} disabled={self} onChange={event => setRole(event.target.value)}>{ROLES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
            {self && <input type="hidden" name="role" value={member?.role} />}
            <Field label={member ? "New password" : "Password"} optional={!!member} hint={member ? `At least ${PASSWORD_MIN_LENGTH} characters. Left blank, the password stays the same.` : `At least ${PASSWORD_MIN_LENGTH} characters. They can change it after signing in.`} error={fieldError("password")}><input {...mark("password")} type="password" minLength={PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} autoComplete="new-password" /></Field>
            {self && <Field label="Your current password" hint="Needed to change your email or password." error={fieldError("currentPassword")}><input {...mark("currentPassword")} type="password" autoComplete="current-password" /></Field>}
            <details className="quiet-details" open={!!member?.sectionScopes.length}><summary>Limit which wiki sections they reach</summary>
                <p className="form-note">With none ticked, they reach what their role normally does.</p>
                <div className="permission-groups">{SECTION_SCOPES.map(scope => <CheckRow key={scope} name="sectionScopes" value={scope} defaultChecked={member?.sectionScopes.includes(scope)} label={SECTION_LABELS[scope] ?? scope} />)}</div>
            </details>
            {member && !self && <SwitchRow name="disabled" defaultChecked={member.disabled} label="Turn this account off" hint="They are signed out and the keys they sponsor stop working. Their history stays." />}
        </div>
        <footer className="side-form-foot">{error && !errorFor && <p role="alert">{error}</p>}<Button type="button" variant="outline" onClick={onCancel}>Cancel</Button><Button disabled={busy}>{busy ? "Saving..." : member ? "Save member" : "Create member"}</Button></footer>
    </form>;
}

/** Deleting an account is permanent, so its email is typed first. The server checks the same thing. */
function DeleteMember({ member, summary, onClose, onConfirm }: { member: Member; summary: string; onClose: () => void; onConfirm: (email: string) => void }) {
    const [typed, setTyped] = useState("");
    return <Dialog open onOpenChange={open => { if (!open) onClose(); }}><DialogContent className="member-dialog">
        <DialogTitle>Delete {member.displayName || member.email}?</DialogTitle><DialogDescription>{summary}</DialogDescription>
        <form onSubmit={event => { event.preventDefault(); onConfirm(typed); }}>
            <label htmlFor="delete-member-email">Type {member.email} to delete the account permanently</label>
            <Input id="delete-member-email" autoFocus autoComplete="off" value={typed} onChange={event => setTyped(event.target.value)} />
            <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Keep the member</Button><Button type="submit" variant="destructive" disabled={typed.trim().toLowerCase() !== member.email.toLowerCase()}>Delete member</Button></DialogFooter>
        </form>
    </DialogContent></Dialog>;
}

function RecoveryLink({ email, link, minutes, onClose }: { email: string; link: string; minutes: number; onClose: () => void }) {
    return <Dialog open onOpenChange={open => { if (!open) onClose(); }}><DialogContent className="member-dialog">
        <DialogTitle>Recovery link for {email}</DialogTitle><DialogDescription>It works once, for {minutes} minutes. Pass it on privately; PACT does not store or email it.</DialogDescription>
        <Input readOnly aria-label="Recovery link" value={link} onFocus={event => event.currentTarget.select()} />
        <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Done</Button><CopyButton value={link} label="Copy link" variant="default" /></DialogFooter>
    </DialogContent></Dialog>;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export function MembersClient({ currentUserId }: { currentUserId: number }) {
    const [members, setMembers] = useState<Member[]>([]), [error, setError] = useState(""), [notice, setNotice] = useState(""), [editing, setEditing] = useState<Member | null>(null), [creating, setCreating] = useState(false);
    // Teams come with the workspace and refresh after a team is saved, so this column needs no read of its own.
    const { teams } = useWorkspace();
    const teamsOf = (id: number) => teams.filter(team => !team.archived && team.members.some(m => m.id === String(id)));
    const [loaded, setLoaded] = useState(false);
    const [removing, setRemoving] = useState<{ member: Member; summary: string } | null>(null), [recovery, setRecovery] = useState<{ email: string; link: string; minutes: number } | null>(null);
    const load = useCallback(async () => { try { setMembers((await admin<{ docs: Member[] }>("members.list")).docs); } catch (loadError) { setError(loadError instanceof Error ? loadError.message : "The members did not load. Reload the page."); } finally { setLoaded(true); } }, []);
    useEffect(() => { void load(); }, [load]);
    const run = async (label: string, action: () => Promise<unknown>) => { setError(""); setNotice(""); try { await action(); setNotice(label); await load(); } catch (actionError) { setError(actionError instanceof Error ? actionError.message : `${label} failed`); } };
    async function remove(member: Member) {
        const references = await admin<{ keys: number; tasksAssigned: number; agentsSponsored: number; proposals: number }>("members.references", { id: member.id }).catch(() => null);
        const summary = references ? `They sponsor ${count(references.keys, "key")} and ${count(references.agentsSponsored, "agent")}, and are assigned ${count(references.tasksAssigned, "task")}. Those keys stop working. History keeps their member number. Turning the account off instead keeps everything and can be undone.` : "History keeps their member number. Turning the account off instead keeps everything and can be undone.";
        setRemoving({ member, summary });
    }
    async function resetLink(member: Member) {
        setError(""); setNotice("");
        try {
            const result = await admin<{ link: string; expiresInMinutes: number }>("members.reset_link", { id: member.id });
            setRecovery({ email: member.email, link: result.link, minutes: result.expiresInMinutes });
        } catch (linkError) { setError(linkError instanceof Error ? linkError.message : "Could not issue a recovery link"); }
    }
    return <main className="pact-page settings-page">
        <PageHeader title="Members" lede={<>Everyone who can sign in. Agents are not members; they live under <a href="/admin/mcp?tab=agents">MCP</a>.</>} actions={<Button onClick={() => setCreating(true)}><Plus />Add a member</Button>} />
        {error && <p role="alert">{error}</p>}{notice && <p className="page-notice" role="status">{notice}</p>}
        {!loaded ? <ListSkeleton rows={5} /> : <div className="table-scroll"><table className="plain-table is-stacking members-table"><thead><tr><th>Member</th><th>Role</th><th>Teams</th><th>Sign-in</th><th>Since</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>
            {members.map(member => {
                const locked = member.lockUntil && new Date(member.lockUntil) > new Date();
                const self = member.id === currentUserId, memberTeams = teamsOf(member.id);
                return <tr key={member.id} className={member.disabled ? "is-off" : undefined}>
                    <td><div className="member-cell"><Avatar person={{ id: String(member.id), email: member.email, displayName: member.displayName, avatar: member.avatar }} size={34} /><div><strong>{member.displayName || member.email}</strong><small>{member.handle && <span className="agent-handle">@{member.handle}</span>} {member.displayName && member.email}</small></div></div></td>
                    <td data-label="Role"><span>{roleLabel(member.role)}{member.sectionScopes.length > 0 && <small title={member.sectionScopes.map(scope => SECTION_LABELS[scope] ?? scope).join(", ")}>{member.sectionScopes.length} wiki section{member.sectionScopes.length === 1 ? "" : "s"} only</small>}</span></td>
                    <td data-label="Teams">{memberTeams.length ? <span className="team-links">{memberTeams.map((team, index) => <span key={team.id}><a href="/admin/teams" title={`@${team.handle}`}>{team.name}</a>{index < memberTeams.length - 1 && ", "}</span>)}</span> : <span className="muted">None</span>}</td>
                    <td data-label="Sign-in"><span className="member-state">{member.disabled ? <span className="state-tag">Off</span> : locked ? <span className="state-tag is-bad" title={`Wrong passwords have paused sign-in from at least one place until ${formatWhen(member.lockUntil)}`}>Paused</span> : <span>On</span>}{!member.disabled && !locked && member.loginAttempts > 0 && <small>{member.loginAttempts} failed sign-in{member.loginAttempts === 1 ? "" : "s"}</small>}</span></td>
                    <td data-label="Since">{new Date(member.createdAt).toLocaleDateString("en-US", { dateStyle: "medium" })}</td>
                    <td className="row-actions">
                        <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${member.email}`}><MoreHorizontal size={15} /></Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="row-menu">
                            <DropdownMenuItem onSelect={() => setEditing(member)}>Edit</DropdownMenuItem>
                            {!member.disabled && <DropdownMenuItem asChild><a href={previewWorkHref(String(member.id))}>Preview their work</a></DropdownMenuItem>}
                            {(locked || member.loginAttempts > 0) && <DropdownMenuItem onSelect={() => void run("Sign-in allowed again.", () => admin("members.unlock", { email: member.email }))}>Allow sign-in now</DropdownMenuItem>}
                            {!self && !member.disabled && <DropdownMenuItem onSelect={() => void resetLink(member)}>Issue recovery link</DropdownMenuItem>}
                            {!self && <DropdownMenuItem onSelect={() => void run(member.disabled ? "Account turned on." : "Account turned off.", () => admin("members.update", { id: member.id, data: { disabled: !member.disabled } }))}>{member.disabled ? "Turn on" : "Turn off"}</DropdownMenuItem>}
                            {!self && <DropdownMenuItem className="is-danger" onSelect={() => void remove(member)}>Delete</DropdownMenuItem>}
                        </DropdownMenuContent></DropdownMenu>
                    </td>
                </tr>;
            })}
        </tbody></table></div>}
        <Sheet open={creating || !!editing} onOpenChange={open => { if (!open) { setCreating(false); setEditing(null); } }}><SheetContent className="side-form">
            {creating ? <MemberForm currentUserId={currentUserId} onSaved={() => { setCreating(false); void run("Member created.", async () => undefined); }} onCancel={() => setCreating(false)} />
                : editing && <MemberForm key={editing.id} member={editing} currentUserId={currentUserId} onSaved={() => { setEditing(null); void run("Member saved.", async () => undefined); }} onCancel={() => setEditing(null)} />}
        </SheetContent></Sheet>
        {removing && <DeleteMember member={removing.member} summary={removing.summary} onClose={() => setRemoving(null)} onConfirm={confirmEmail => { const { member } = removing; setRemoving(null); void run("Member deleted.", () => admin("members.delete", { id: member.id, confirmEmail })); }} />}
        {recovery && <RecoveryLink {...recovery} onClose={() => setRecovery(null)} />}
        <p className="form-note">After five wrong passwords, sign-in pauses for up to ten minutes where they came from. Browsers the member has signed in with before keep working. Allow sign-in now, in the member’s menu, ends the pause. If this instance does not send email, issue a recovery link here and pass it on privately.</p>
    </main>;
}
