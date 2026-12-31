"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowDown, ArrowUp, Check, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Progress } from "@/modules/milestones/progress";
import type { Milestone, MilestoneStatus } from "@/modules/milestones/service";
import { statusIdSwatches, statusSwatches, type Swatch } from "@/lib/board-colors";
import { formatDate } from "@/lib/labels";
import { Avatar } from "./Avatar";
import { api, operationKey } from "./api";
import { actorName, personName, type Member, type People } from "./people";

/** Shapes the milestone operations return, as the browser reads them. */
export type Counts = { open: number; done: number; canceled: number; total: number };
export type MilestoneRow = Milestone & { counts: Counts; progress: Progress; suggestions: number; openRequests: number };
export type MilestoneList = { data: MilestoneRow[]; archivedCount: number; unplaced: number; unplacedSuggestions: number; triageOwnerId: string | null; settingsVersion: number; eligibleMembers?: string[]; partial?: boolean; coverage?: string };
export type RequestVote = { userId: string; vote: "approve" | "decline"; reason: string; at: string; viaAgent?: boolean };
export type ScopeRequest = {
    id: string; milestone_id: string; kind: "activate" | "change" | "add_task"; task_id: string | null; check_id: string | null; check_revision: number | null;
    proposed: Record<string, unknown> | null; reason: string; requested_by: string; state: "open" | "approved" | "declined" | "withdrawn" | "stale";
    resolution: string | null; resolved_by: string | null; resolved_at: string | null; requester_sponsor?: string | null; created_at: string; task_key: string | null; task_title: string | null; board_id: string | null;
    check_text: string | null; checkCurrent: boolean | null; votes: RequestVote[];
};
export type Me = { id: string; role: string };

export const milestoneStatusLabel: Record<MilestoneStatus, string> = { planned: "Planned", active: "Active", reached: "Reached", dropped: "Dropped" };
const milestoneSwatch: Record<MilestoneStatus, Swatch> = { planned: statusIdSwatches.todo, active: statusSwatches.active, reached: statusSwatches.done, dropped: statusSwatches.canceled };
export const requestKindLabel: Record<ScopeRequest["kind"], string> = { activate: "Make active", change: "Change scope", add_task: "Add a task" };
const requestStateLabel: Record<ScopeRequest["state"], string> = { open: "Waiting on approvers", approved: "Approved", declined: "Turned down", withdrawn: "Withdrawn", stale: "No longer applies" };
const requestSwatch: Record<ScopeRequest["state"], Swatch> = { open: statusSwatches.review, approved: statusSwatches.done, declined: statusSwatches.blocked, withdrawn: statusSwatches.canceled, stale: statusSwatches.canceled };

export const pillStyle = (swatch: Swatch) => ({ ["--pill-bg" as string]: swatch.bg, ["--pill-fg" as string]: swatch.fg });
export function MilestoneStatusPill({ status }: { status: MilestoneStatus }) {
    return <span className="change-pill" style={pillStyle(milestoneSwatch[status])}>{milestoneStatusLabel[status]}</span>;
}
/** The API takes at most this many items per call (votes 100; placing and resolving 500). Larger selections go in
 *  parts, each its own call with its own idempotency key, and the results are joined in order. A part that fails stops
 *  the rest, but what earlier parts committed is kept: results covers the items sent, in order, and failure says what
 *  went wrong with the first item not covered, so the caller can report the partial outcome and keep the rest selected. */
export async function inParts<T, R>(items: T[], size: number, send: (part: T[]) => Promise<R[]>): Promise<{ results: R[]; failure: unknown | null; unsent: number }> {
    const results: R[] = [];
    for (let i = 0; i < items.length; i += size) {
        try { results.push(...await send(items.slice(i, i + size))); }
        catch (failure) { return { results, failure, unsent: items.length - i }; }
    }
    return { results, failure: null, unsent: 0 };
}
/** The line that reports a selection only partly sent. */
export const unsentNote = (part: { failure: unknown | null; unsent: number }, what: string) => part.failure
    ? [`${part.unsent} ${what} were not sent: ${part.failure instanceof Error ? part.failure.message : "the request failed"}. They stay selected; try again.`] : [];
export const errorText = (e: unknown, fallback = "Something went wrong") => e instanceof Error ? e.message : fallback;
/** The owner or an administrator runs a milestone: ticks, reorders, reaches and drops it. */
export const runs = (me: Me | undefined, m: Pick<Milestone, "owner_id">) => !!me && (me.role === "admin" || me.id === m.owner_id);
const requesterUser = (requestedBy: string) => /^(?:user:|key:[^:]+:)(\d+)$/.exec(requestedBy)?.[1] ?? null;

export function PersonChip({ people, id }: { people: People; id: string }) {
    const member = people.members.find(m => m.id === id);
    return <span className="milestone-person">{member ? <Avatar person={member} size={20} /> : <span className="avatar-initials avatar-former" aria-hidden="true">?</span>}<span>{personName(people, id)}</span></span>;
}

/**
 * One scope request: what it asks, the check it cites and why, and where each approver stands. Approvers approve or
 * turn it down (a reason is required to turn it down); whoever filed it, the owner or an administrator can withdraw it.
 * The server decides; its words are shown as they come.
 */
export function ScopeRequestCard({ request: r, milestone, people, me, onChanged, milestoneLabel, selection }: {
    request: ScopeRequest; milestone: Pick<Milestone, "id" | "key" | "title" | "owner_id" | "approvers" | "checks" | "locked_at"> | undefined; people: People; me: Me | undefined; onChanged: () => Promise<void> | void; milestoneLabel?: boolean;
    /** Offered where several requests can be approved or turned down together. */
    selection?: { picked: boolean; onPick: (on: boolean) => void };
}) {
    const [declining, setDeclining] = useState(false), [reason, setReason] = useState(""), [busy, setBusy] = useState(false), [message, setMessage] = useState(""), [error, setError] = useState("");
    const approvers = milestone?.approvers ?? [];
    const open = r.state === "open";
    // Approving would add work, which a locked milestone takes from nobody; turning it down still works.
    const held = open && r.kind === "add_task" && !!milestone?.locked_at;
    const iApprove = open && !!me && approvers.includes(me.id);
    const canWithdraw = open && !!me && (me.role === "admin" || milestone?.owner_id === me.id || (r.requester_sponsor ?? requesterUser(r.requested_by)) === me.id);
    const myVote = me ? r.votes.find(v => v.userId === me.id) : undefined;
    const vote = async (decision: "approve" | "decline") => {
        setBusy(true); setError(""); setMessage("");
        try {
            const result = await api<{ state: string; waitingOn?: string[]; reason?: string }>("milestones.vote", { requestId: r.id, vote: decision, reason: decision === "decline" ? reason : "", idempotencyKey: operationKey() });
            setMessage(result.state === "open" ? `Recorded. Still waiting on ${(result.waitingOn ?? []).map(id => personName(people, id)).join(", ")}.` : result.state === "stale" ? `This request no longer applies: ${result.reason ?? ""}` : result.state === "approved" ? "Approved by every approver. The change is applied." : "Turned down.");
            setDeclining(false); setReason("");
            await onChanged();
        } catch (e) { setError(errorText(e, "Vote failed")); } finally { setBusy(false); }
    };
    const withdraw = async () => {
        setBusy(true); setError("");
        try { await api("milestones.withdraw", { requestId: r.id, idempotencyKey: operationKey() }); await onChanged(); }
        catch (e) { setError(errorText(e, "Withdraw failed")); } finally { setBusy(false); }
    };
    const checkNumber = milestone && r.check_id ? milestone.checks.findIndex(c => c.id === r.check_id) + 1 : 0;
    return <article className={`milestone-request is-${r.state}`} aria-label={`${requestKindLabel[r.kind]} request${r.task_key ? ` for ${r.task_key}` : ""}`}>
        <div className="milestone-request-head">
            {selection && iApprove && <input type="checkbox" className="milestone-request-pick" aria-label={`Select the ${requestKindLabel[r.kind].toLowerCase()} request${r.task_key ? ` for ${r.task_key}` : ""}`} checked={selection.picked} onChange={e => selection.onPick(e.target.checked)} />}
            <span className="milestone-request-kind">{requestKindLabel[r.kind]}</span>
            {milestoneLabel && milestone && <Link href={`/milestones?id=${milestone.id}`} className="milestone-chip">{milestone.key}</Link>}
            {r.task_key && <Link href={`/tasks?boardId=${r.board_id}&taskId=${r.task_id}`} className="milestone-request-task"><span className="subtask-key">{r.task_key}</span> {r.task_title}</Link>}
            <span className="change-pill" style={pillStyle(requestSwatch[r.state])}>{requestStateLabel[r.state]}</span>
        </div>
        {r.kind === "add_task" && <p className="milestone-request-check"><span className="muted">Serves check{checkNumber > 0 ? ` ${checkNumber}` : ""}:</span> {r.check_text ?? "a removed check"}{r.checkCurrent === false && <strong className="milestone-warning"> The check was reworded or removed since.</strong>}</p>}
        {r.kind === "change" && r.proposed && <ProposedChange proposed={r.proposed} people={people} />}
        {r.kind === "activate" && <p className="muted">Approving makes {milestone?.key ?? "the milestone"} active with its outcome, checks, rules and {typeof r.proposed?.taskCount === "number" ? `the ${r.proposed.taskCount} tasks in it now` : "the tasks in it now"}. After that its approvers decide every change to its scope.</p>}
        {r.reason && <p className="milestone-request-reason"><span className="muted">Why:</span> {r.reason}</p>}
        <p className="muted milestone-request-meta">Filed by {actorName(people, r.requested_by)} · {formatDate(r.created_at)}{r.resolution ? ` · ${r.resolution}` : ""}</p>
        {approvers.length > 0 && <ul className="decider-stack milestone-votes" aria-label="Approvers">{approvers.map(id => {
            const v = r.votes.find(x => x.userId === id);
            const status = v?.vote === "approve" ? "approved" : v?.vote === "decline" ? "objected" : "waiting";
            const words = v?.vote === "approve" ? "approved" : v?.vote === "decline" ? `turned it down: ${v.reason}` : "has not decided";
            return <li key={id} className={`is-${status}`} title={`${personName(people, id)} ${words}`}>
                <PersonChip people={people} id={id} />
                <span className="change-decider-mark" aria-hidden="true">{status === "approved" ? <Check size={10} /> : status === "objected" ? <X size={10} /> : null}</span>
                <span className="sr-only">{words}</span>
            </li>;
        })}</ul>}
        {r.votes.filter(v => v.vote === "decline").map(v => <p key={v.userId} className="decision-objection-note"><strong>{personName(people, v.userId)} turned it down</strong> {v.reason}</p>)}
        {held && <p className="muted">{milestone!.key} is locked. This waits until it is unlocked; it can still be turned down.</p>}
        {(iApprove || canWithdraw) && <div className="milestone-request-actions">
            {iApprove && myVote?.vote !== "approve" && <Button size="sm" disabled={busy || held} onClick={() => void vote("approve")}>Approve</Button>}
            {iApprove && myVote?.vote === "approve" && <span className="change-you"><Check size={13} aria-hidden="true" />You approved</span>}
            {/* If an approver who had not voted can no longer vote, confirming again completes a request everyone else approved. */}
            {iApprove && myVote?.vote === "approve" && <Button size="sm" variant="ghost" disabled={busy || held} title="Counts the votes again, without anyone who can no longer vote" onClick={() => void vote("approve")}>Check votes again</Button>}
            {iApprove && !declining && <Button size="sm" variant="outline" disabled={busy} onClick={() => setDeclining(true)}>Turn down</Button>}
            {canWithdraw && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void withdraw()}>Withdraw</Button>}
        </div>}
        {declining && <form className="milestone-inline-form" onSubmit={e => { e.preventDefault(); void vote("decline"); }}>
            <label>Why are you turning this down?<textarea required rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder="Say what would have to change, so the requester can act on it" /></label>
            <div className="admin-actions"><Button size="sm" variant="outline" disabled={busy || !reason.trim()}>Turn down</Button><Button type="button" size="sm" variant="ghost" onClick={() => { setDeclining(false); setReason(""); }}>Cancel</Button></div>
        </form>}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
    </article>;
}

function ProposedChange({ proposed, people }: { proposed: Record<string, unknown>; people: People }) {
    const labels: Record<string, string> = { outcome: "Outcome", belongs: "Belongs if", excludes: "Not in it", approvers: "Approvers", checks: "Reached when" };
    return <dl className="milestone-proposed">{Object.entries(proposed).map(([key, value]) => <div key={key}>
        <dt>{labels[key] ?? key}</dt>
        <dd>{key === "approvers" && Array.isArray(value) ? value.map(id => personName(people, String(id))).join(", ")
            : key === "checks" && Array.isArray(value) ? <ol>{(value as { text: string }[]).map((c, i) => <li key={i}>{c.text}</li>)}</ol>
            : <span className="milestone-pre">{String(value)}</span>}</dd>
    </div>)}</dl>;
}

/** Fields that define a milestone. An active milestone's outcome, rules, approvers and checks are its scope. */
export type MilestoneDraft = { title: string; outcome: string; belongs: string; excludes: string; ownerId: string; approvers: string[]; checks: { id?: string; text: string }[]; targetDate: string };
export const draftFrom = (m: Milestone | undefined, me: string): MilestoneDraft => m
    ? { title: m.title, outcome: m.outcome, belongs: m.belongs, excludes: m.excludes, ownerId: m.owner_id, approvers: [...m.approvers], checks: m.checks.map(c => ({ id: c.id, text: c.text })), targetDate: m.target_date ?? "" }
    : { title: "", outcome: "", belongs: "", excludes: "", ownerId: me, approvers: [], checks: [{ text: "" }], targetDate: "" };

/** Create or edit a milestone. Editing sends only what changed, so an active milestone's request names just that. */
export function MilestoneForm({ milestone, members, eligible, me, onSaved, onCancel }: { milestone?: Milestone; members: Member[]; eligible?: string[]; me: Me; onSaved: (result: { milestone: Milestone; request?: unknown; hints?: string[] }) => Promise<void> | void; onCancel: () => void }) {
    const [draft, setDraft] = useState<MilestoneDraft>(() => draftFrom(milestone, me.id)), [reason, setReason] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
    const set = (patch: Partial<MilestoneDraft>) => setDraft(d => ({ ...d, ...patch }));
    // Owners and approvers must be able to act, so only eligible members are offered (and anyone already named stays visible).
    const people = members.filter(m => (!m.disabled && (!eligible || eligible.includes(m.id))) || draft.approvers.includes(m.id) || draft.ownerId === m.id);
    const locked = milestone?.status === "active";
    const setCheck = (index: number, text: string) => set({ checks: draft.checks.map((c, i) => i === index ? { ...c, text } : c) });
    const moveCheck = (index: number, by: number) => { const next = [...draft.checks]; const [item] = next.splice(index, 1); next.splice(index + by, 0, item); set({ checks: next }); };
    const submit = async (event: React.FormEvent) => {
        event.preventDefault(); setBusy(true); setError("");
        const checks = draft.checks.map(c => ({ ...(c.id ? { id: c.id } : {}), text: c.text.trim() })).filter(c => c.text);
        const full = { title: draft.title.trim(), outcome: draft.outcome, belongs: draft.belongs, excludes: draft.excludes, ownerId: draft.ownerId, approvers: draft.approvers, checks, targetDate: draft.targetDate || null };
        let input: Record<string, unknown>;
        if (!milestone) input = full;
        else {
            const before = draftFrom(milestone, me.id);
            const changed: Record<string, unknown> = {};
            if (full.title !== before.title) changed.title = full.title;
            for (const key of ["outcome", "belongs", "excludes", "ownerId"] as const) if (full[key] !== before[key]) changed[key] = full[key];
            if ((full.targetDate ?? "") !== before.targetDate) changed.targetDate = full.targetDate;
            if ([...full.approvers].sort().join() !== [...before.approvers].sort().join()) changed.approvers = full.approvers;
            if (JSON.stringify(checks) !== JSON.stringify(before.checks)) changed.checks = checks;
            if (!Object.keys(changed).length) { setBusy(false); onCancel(); return; }
            input = { milestoneId: milestone.id, expectedVersion: milestone.version, ...changed, ...(reason.trim() ? { reason: reason.trim() } : {}) };
        }
        try { await onSaved(await api<{ milestone: Milestone; request?: unknown; hints?: string[] }>("milestones.save", { ...input, idempotencyKey: operationKey() })); }
        catch (e) { setError(errorText(e, "Save failed")); } finally { setBusy(false); }
    };
    return <form className="pact-form milestone-form" onSubmit={submit} aria-label={milestone ? `Edit ${milestone.key}` : "New milestone"}>
        <h2>{milestone ? `Edit ${milestone.key}` : "New milestone"}</h2>
        {locked && <p className="task-hints milestone-locked-note"><strong>{milestone.key} is active, so its approvers decide its scope.</strong>Changes to the outcome, the rules, the approvers or the checks go to every approver as a request and apply only once they all approve. The title, owner and target date change straight away.</p>}
        <label>Title<input required maxLength={200} value={draft.title} onChange={e => set({ title: e.target.value })} placeholder="Checkout works on mobile" /></label>
        <label>Outcome<textarea rows={4} maxLength={20000} value={draft.outcome} onChange={e => set({ outcome: e.target.value })} placeholder="What is true for people once this milestone is reached. Markdown works." /></label>
        <fieldset className="milestone-checks-editor"><legend>Reached when</legend>
            <p className="muted">The checks that prove the outcome. Each task added once the milestone is active names the check it serves.</p>
            <ol>{draft.checks.map((c, i) => <li key={c.id ?? `new-${i}`}>
                <input aria-label={`Check ${i + 1}`} maxLength={500} value={c.text} onChange={e => setCheck(i, e.target.value)} placeholder="Checkout succeeds on a real device" />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move check ${i + 1} up`} disabled={i === 0} onClick={() => moveCheck(i, -1)}><ArrowUp size={13} /></Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move check ${i + 1} down`} disabled={i === draft.checks.length - 1} onClick={() => moveCheck(i, 1)}><ArrowDown size={13} /></Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove check ${i + 1}`} onClick={() => set({ checks: draft.checks.filter((_, j) => j !== i) })}><X size={13} /></Button>
            </li>)}</ol>
            <Button type="button" variant="outline" size="sm" onClick={() => set({ checks: [...draft.checks, { text: "" }] })}><Plus size={13} />Add a check</Button>
        </fieldset>
        <label>Belongs if<textarea rows={2} maxLength={10000} value={draft.belongs} onChange={e => set({ belongs: e.target.value })} placeholder="The rule for deciding a task is part of this milestone" /></label>
        <label>Not in it<textarea rows={2} maxLength={10000} value={draft.excludes} onChange={e => set({ excludes: e.target.value })} placeholder="Work that looks related but waits for a later milestone" /></label>
        <label>Owner<select value={draft.ownerId} onChange={e => set({ ownerId: e.target.value })}>{people.map(m => <option key={m.id} value={m.id}>{personName({ members, agents: [] }, m.id)}{m.displayName ? ` · ${m.email}` : ""}</option>)}</select></label>
        <fieldset className="milestone-approvers-editor"><legend>Approvers</legend>{people.map(m => <label key={m.id}><input type="checkbox" checked={draft.approvers.includes(m.id)} onChange={e => set({ approvers: e.target.checked ? [...draft.approvers, m.id] : draft.approvers.filter(id => id !== m.id) })} />{personName({ members, agents: [] }, m.id)}</label>)}</fieldset>
        <label>Target date<input type="date" value={draft.targetDate} onChange={e => set({ targetDate: e.target.value })} /></label>
        {locked && <label>Why change the scope<textarea rows={2} maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} placeholder="Shown to the approvers with the request" /></label>}
        {error && <p role="alert">{error}</p>}
        <div className="admin-actions"><Button disabled={busy || !draft.title.trim()}>{milestone ? (locked ? "Save" : "Save changes") : "Create milestone"}</Button><Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button></div>
    </form>;
}
