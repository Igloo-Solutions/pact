"use client";
import { PageHeader } from "./PageHeader";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, ChevronRight, CornerDownRight, Lock, LockOpen, PartyPopper, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MarkdownDoc } from "@/components/MarkdownDoc";
import type { Milestone } from "@/modules/milestones/service";
import type { Progress, TaskState, TrendPoint } from "@/modules/milestones/progress";
import type { Board } from "@/modules/tasks/service";
import { formatDate } from "@/lib/labels";
import { optionSwatches } from "@/lib/board-colors";
import { useKeyWidth } from "@/lib/key-width";
import { paramFlag, useViewParams } from "@/lib/view-params";
import { useWorkspace } from "./workspace-data";
import { api, operationKey } from "./api";
import { ListSkeleton, LoadingStatus } from "./Loading";
import { actorName, type People } from "./people";
import { inParts, unsentNote, MilestoneForm, MilestoneStatusPill, PersonChip, ScopeRequestCard, errorText, pillStyle, runs, type Me, type MilestoneList, type MilestoneRow, type ScopeRequest } from "./milestone-parts";
import { checksLeft, hasCelebrated, MilestoneCelebration, newlyReached, reachedInFull, readyToReach, useCelebration } from "./MilestoneCelebration";
import { formatDay, LockedPill, milestoneTargetRange, ProgressPanel, RowProgress, stateLabel, taskFilters, type TaskFilter } from "./milestone-progress";

type MilestoneTask = { id: string; task_key: string; board_id: string; board_name: string; title: string; status_id: string; assignee_id: string | null; priority_id: string | null; parent_id: string | null; parent_key?: string | null; version: number; category: string | null; state: TaskState; due_date: string | null; overdue: boolean };
type Suggestion = { task_id: string; task_key: string; task_title: string; board_id: string; kind: string; reason: string; actor: string; created_at: string };
type HistoryEvent = { id: string; actor: string; operation: string; data: Record<string, unknown>; created_at: string };
type Readiness = { ready: boolean | null; partial?: boolean; openTasks: { id: string; taskKey: string; boardId: string }[]; openTaskCount?: number; uncheckedChecks: { id: string; text: string; textRevision: number }[]; noChecks: boolean };
type MilestoneDetail = Milestone & { progress: Progress & { trend: TrendPoint[] }; tasks: MilestoneTask[]; suggestions: Suggestion[]; requests: ScopeRequest[]; history: HistoryEvent[]; readiness: Readiness; partial?: boolean };
type ItemResult = { ok: boolean; taskKey?: string; outcome?: string; milestoneKey?: string; error?: { message: string } };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Milestones are ordered, project-wide targets above priority. The overview puts what needs the viewer first, then
 *  the open milestones in order (owners and administrators reorder with the arrows), then closed ones, with archived ones folded away
 *  (?closed=1 and ?archived=1 show them); ?id= opens one. */
export function MilestonesClient() {
    const [params, setParams] = useViewParams();
    const selected = params.get("id"), showClosed = paramFlag(params, "closed"), showArchived = paramFlag(params, "archived");
    const [list, setList] = useState<MilestoneList>(), { members, allAgents: agents, me } = useWorkspace();
    const [requests, setRequests] = useState<ScopeRequest[]>([]);
    const [error, setError] = useState(""), [creating, setCreating] = useState(false), [failed, setFailed] = useState(""), [moving, setMoving] = useState(false), [archiving, setArchiving] = useState(false);
    const people: People = useMemo(() => ({ members, agents }), [members, agents]);
    const load = useCallback(() => Promise.all([
        api<MilestoneList>("milestones.list", { includeArchived: showArchived }).then(next => { setList(next); setError(""); }),
        api<{ requests: ScopeRequest[] }>("milestones.triage", { show: "requests", limit: 200 }).then(next => setRequests(next.requests)).catch(() => {}),
    ]).catch(e => setError(errorText(e, "Milestones are unavailable right now. Reload the page to try again."))), [showArchived]);
    useEffect(() => { void load(); }, [load]);
    const rows = list?.data ?? [];
    const open = rows.filter(m => m.status === "planned" || m.status === "active"), closed = rows.filter(m => (m.status === "reached" || m.status === "dropped") && !m.archived_at), archived = rows.filter(m => m.archived_at);
    const targetRange = milestoneTargetRange(open);
    // Anything at 100% is celebrated where it is first seen: here, or on its own page.
    useCelebration(me?.id, selected ? [] : [...open.filter(m => m.progress.schedule === "complete"), ...closed.filter(m => newlyReached(m))].map(m => m.id), "done");
    const archivedCount = list?.archivedCount ?? 0;
    /** Reordering swaps neighbours, so moving a milestone several places is that many swaps, each checked on the server. */
    const shift = async (m: MilestoneRow, steps: number) => {
        if (!steps) return;
        setMoving(true); setFailed("");
        try { for (let i = 0; i < Math.abs(steps); i++) await api("milestones.move", { milestoneId: m.id, direction: steps < 0 ? "up" : "down", idempotencyKey: operationKey() }); }
        catch (e) { setFailed(errorText(e, "The new order was not saved. Reload the page and try again.")); }
        finally { setMoving(false); await load(); }
    };
    const archive = async (m: MilestoneRow, away: boolean) => {
        setArchiving(true); setFailed("");
        try { await api("milestones.archive", { milestoneId: m.id, archived: away, expectedVersion: m.version, idempotencyKey: operationKey() }); }
        catch (e) { setFailed(errorText(e, "That did not go through")); } finally { setArchiving(false); await load(); }
    };
    const openMilestone = (m: MilestoneRow) => setParams({ id: m.id, state: null }, { history: "push" });
    if (selected) return <main className="pact-page milestones-page"><MilestoneDetailView key={selected} id={selected} people={people} me={me} eligible={list?.eligibleMembers} milestones={rows} onBack={() => { setParams({ id: null, state: null }, { history: "push" }); void load(); }} /></main>;
    const canEdit = !!me && me.role !== "reader";
    const mineToVote = requests.filter(r => me && rows.find(m => m.id === r.milestone_id)?.approvers.includes(me.id) && !r.votes.some(v => v.userId === me.id && v.vote === "approve"));
    const mySuggestions = rows.filter(m => me && m.owner_id === me.id).reduce((n, m) => n + m.suggestions, 0);
    const attention: { href: string; text: string; strong: boolean; reached?: boolean }[] = [
        // Someone who has not opened a newly reached milestone yet is pointed to it; closed ones are folded away below.
        ...(me ? closed.filter(m => newlyReached(m) && !hasCelebrated(me.id, m.id)) : []).map(m => ({ href: `/milestones?id=${m.id}`, text: `${m.key} is reached`, strong: true, reached: true })),
        ...open.filter(m => runs(me, m) && readyToReach(m.progress)).map(m => ({ href: `/milestones?id=${m.id}`, text: `${m.key} is ready to mark reached`, strong: true })),
        ...open.filter(m => runs(me, m) && checksLeft(m.progress)).map(m => ({ href: `/milestones?id=${m.id}`, text: `${m.key}: all work done, ${m.progress.checks.total ? `${plural(m.progress.checks.total - m.progress.checks.done, "check")} to tick` : "no checks written"}`, strong: true })),
        mineToVote.length ? { href: "/milestones/triage?show=requests", text: `${plural(mineToVote.length, "scope request")} ${mineToVote.length === 1 ? "needs" : "need"} your vote`, strong: true } : null,
        mySuggestions ? { href: "/milestones/triage?show=suggested", text: `${plural(mySuggestions, "suggestion")} for milestones you own`, strong: false } : null,
        list?.unplaced ? { href: "/milestones/triage", text: `${plural(list.unplaced, "open task")} with no milestone${list.unplacedSuggestions ? `, ${list.unplacedSuggestions} with a suggestion` : ""}`, strong: false } : null,
    ].filter(x => x !== null);
    // The whole row opens the milestone; its own links and buttons keep doing their job. The title stays the keyboard and new-tab link.
    const row = (m: MilestoneRow, index: number, ordered: boolean) => {
        const mine = runs(me, m), waiting = requests.filter(r => r.milestone_id === m.id).length;
        return <li key={m.id} className={`ms-row is-${m.status}${m.progress.schedule === "complete" ? " is-complete" : ""}`}
            onClick={e => { if (!(e.target as Element).closest("a, button, select, input, label, summary") && !window.getSelection()?.toString()) openMilestone(m); }}>
            {ordered && <span className="ms-order">{index + 1}</span>}
            <div className="ms-main">
                <Link href={`/milestones?id=${m.id}`} className="ms-title" onClick={e => { if (e.button === 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); openMilestone(m); } }}><span className="ms-key">{m.key}</span>{m.title}</Link>
                {m.outcome.trim() && <p className="ms-outcome">{m.outcome.replace(/[#*_`>]/g, "").split("\n").find(line => line.trim())}</p>}
                <div className="ms-meta">
                    <MilestoneStatusPill status={m.status} /><LockedPill milestone={m} />
                    <PersonChip people={people} id={m.owner_id} />
                    {m.approvers.length > 0 && <span className="ms-approvers" title="Approvers">{m.approvers.filter(a => a !== m.owner_id).map(a => <PersonChip key={a} people={people} id={a} />)}</span>}
                    {waiting > 0 && <Link href={`/milestones/triage?show=requests&milestone=${encodeURIComponent(m.key)}`} className="ms-badge is-request">{plural(waiting, "request")}</Link>}
                    {m.suggestions > 0 && <Link href={`/milestones/triage?show=suggested&milestone=${encodeURIComponent(m.key)}`} className="ms-badge">{plural(m.suggestions, "suggestion")}</Link>}
                </div>
                {m.locked_at && m.locked_reason && <p className="ms-lock-reason">Locked: {m.locked_reason}</p>}
            </div>
            <RowProgress progress={m.progress} target={m.target_date} range={ordered ? targetRange : undefined} />
            {ordered && mine && <span className="ms-move">
                <Button variant="ghost" size="icon-sm" aria-label={`Move ${m.key} up`} disabled={moving || index === 0} onClick={() => void shift(m, -1)}><ArrowUp size={13} /></Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Move ${m.key} down`} disabled={moving || index === open.length - 1} onClick={() => void shift(m, 1)}><ArrowDown size={13} /></Button>
            </span>}
            {!ordered && mine && <span className="ms-move"><Button variant="ghost" size="sm" disabled={archiving} aria-label={m.archived_at ? `Bring back ${m.key}` : `Archive ${m.key}`} onClick={() => void archive(m, !m.archived_at)}>{m.archived_at ? <><ArchiveRestore size={14} />Bring back</> : <><Archive size={14} />Archive</>}</Button></span>}
        </li>;
    };
    return <main className="pact-page milestones-page ms-overview">
        <PageHeader title="Milestones" lede="The project’s targets, in order. Work on a planned milestone moves freely; once it is active, its approvers decide what joins it. Lock one to stop new work altogether." actions={canEdit && <Button onClick={() => setCreating(o => !o)} aria-expanded={creating}><Plus size={15} />New milestone</Button>} />
        {attention.length > 0 && <nav className="ms-attention" aria-label="Needs attention">{attention.map(a => <Link key={a.href} href={a.href} className={a.strong ? "is-strong" : undefined}>{a.reached && <PartyPopper size={14} aria-hidden="true" />}{a.text}</Link>)}</nav>}
        {list?.partial && <p className="muted">{list.coverage}</p>}
        {creating && me && <MilestoneForm members={members} eligible={list?.eligibleMembers} me={me} onCancel={() => setCreating(false)} onSaved={async result => { setCreating(false); await load(); setParams({ id: result.milestone.id, state: null }, { history: "push" }); }} />}
        {error && <p role="alert">{error}</p>}
        {failed && <p role="alert">{failed}</p>}
        {!list && !error && <ListSkeleton rows={3} />}
        {list && rows.length === 0 && !archivedCount && <p className="empty-state">No milestones yet.{canEdit ? " Create the first one to say what the project is working toward." : ""}</p>}
        {open.length > 0 && <section aria-label="Open milestones"><div className="ms-section-head"><h2>In order</h2>{moving ? <LoadingStatus label="Saving the order..." /> : open.some(m => runs(me, m)) && open.length > 1 && <span className="muted">Use the arrows to change the order.</span>}</div>
            <ol className="ms-list">{open.map((m, i) => row(m, i, true))}</ol></section>}
        {closed.length > 0 && <section aria-label="Closed milestones" className="ms-closed">
            <button type="button" className="ms-closed-toggle" aria-expanded={showClosed} onClick={() => setParams({ closed: showClosed ? null : "1" })}>{showClosed ? "Hide" : "Show"} {plural(closed.length, "reached or dropped milestone")}</button>
            {showClosed && <>{closed.some(m => runs(me, m)) && <p className="muted ms-closed-note">Archive one to put it away once you have looked it over. Its work and history are kept.</p>}<ul className="ms-list">{closed.map((m, i) => row(m, i, false))}</ul></>}
        </section>}
        {archivedCount > 0 && <section aria-label="Archived milestones" className="ms-closed">
            <button type="button" className="ms-closed-toggle" aria-expanded={showArchived} onClick={() => setParams({ archived: showArchived ? null : "1" })}>{showArchived ? "Hide" : "Show"} {plural(archivedCount, "archived milestone")}</button>
            {showArchived && archived.length > 0 && <ul className="ms-list">{archived.map((m, i) => row(m, i, false))}</ul>}
        </section>}
    </main>;
}

const categoryOrder = ["active", "blocked", "review", "backlog", "done", "canceled"];

/** A milestone's work, grouped by board, with subtasks under their parent. Top-level tasks can be selected and moved
 *  in bulk to another planned milestone or back to Triage; subtasks always travel with their parent. */
function MilestoneTasks({ m, boards, milestones, runner, canEdit, filter, onFilter, onChanged }: { filter: TaskFilter | null; onFilter: (next: TaskFilter | null) => void; m: MilestoneDetail; boards: Board[]; milestones: MilestoneRow[]; runner: boolean; canEdit: boolean; onChanged: (lines: string[]) => Promise<void> }) {
    const [picked, setPicked] = useState<Set<string>>(new Set()), [busy, setBusy] = useState(false), [error, setError] = useState("");
    const keyWidth = useKeyWidth(useMemo(() => m.tasks.map(t => t.task_key), [m.tasks]), 12, 500);
    // On an active or locked milestone only its owner or an administrator takes work out; otherwise anyone who edits work.
    const movable = canEdit && (runner ? m.status === "planned" || m.status === "active" : m.status === "planned" && !m.locked_at);
    const targets = milestones.filter(x => x.status === "planned" && !x.locked_at && x.id !== m.id);
    // Narrowed to one state, a subtask can match without its parent, so it is listed on its own and names its parent.
    const listed = filter ? m.tasks.filter(t => filter === "overdue" ? t.overdue : t.state === filter) : m.tasks;
    const top = listed.filter(t => !t.parent_id), childrenOf = (id: string) => listed.filter(t => t.parent_id === id), everyTop = m.tasks.filter(t => !t.parent_id).length;
    const orphans = listed.filter(t => t.parent_id && !top.some(p => p.id === t.parent_id));
    const byBoard = new Map<string, { name: string; rows: MilestoneTask[] }>();
    for (const t of [...top, ...orphans]) { const e = byBoard.get(t.board_id) ?? { name: t.board_name, rows: [] }; e.rows.push(t); byBoard.set(t.board_id, e); }
    const rank = (t: MilestoneTask) => { const i = categoryOrder.indexOf(t.category ?? "backlog"); return i < 0 ? 99 : i; };
    const statusOf = (t: MilestoneTask) => boards.find(b => b.id === t.board_id)?.definition.statuses.find(s => s.id === t.status_id);
    const pill = (t: MilestoneTask) => { const status = statusOf(t), board = boards.find(b => b.id === t.board_id); const swatch = board && status ? optionSwatches("status", board.definition.statuses)[status.id] : undefined; return <span className="subtask-status" style={swatch ? pillStyle(swatch) : undefined}>{status?.label ?? t.status_id}</span>; };
    const move = async (tasks: MilestoneTask[], to: string | null) => {
        setBusy(true); setError("");
        try {
            const items = tasks.map(t => ({ boardId: t.board_id, taskId: t.id, expectedVersion: t.version }));
            const sent = await inParts(items, 500, async part => (await api<{ results: ItemResult[] }>("milestones.place", { milestoneId: to, items: part, idempotencyKey: operationKey() })).results);
            const results = sent.results;
            const ok = results.filter(r => r.ok).length, dest = to ? targets.find(x => x.id === to)?.key ?? "the milestone" : "Triage";
            // Tasks that did not move stay selected, so they can be tried again.
            setPicked(new Set(tasks.filter((_, i) => !results[i]?.ok).map(t => t.id)));
            // Earlier parts committed even if a later one failed: the page reloads and says what happened to each.
            await onChanged([`${plural(ok, "task")} moved to ${dest}.`, ...results.filter(r => !r.ok).map(r => `${r.taskKey ?? "A task"}: ${r.error?.message ?? "not moved"}`), ...unsentNote(sent, "tasks")]);
        } catch (e) { setError(errorText(e, "Moving did not go through. Reload the milestone and try again.")); } finally { setBusy(false); }
    };
    const chosen = top.filter(t => picked.has(t.id));
    const row = (t: MilestoneTask, child = false) => <li key={t.id} className={`ms-task${child ? " is-child" : ""}${["done", "canceled"].includes(t.category ?? "") ? " is-closed" : ""}${picked.has(t.id) ? " is-picked" : ""}`}>
        {movable && !child ? <input type="checkbox" aria-label={`Select ${t.task_key}`} checked={picked.has(t.id)} onChange={e => setPicked(p => { const next = new Set(p); if (e.target.checked) next.add(t.id); else next.delete(t.id); return next; })} /> : <span className="ms-task-spacer">{child && <CornerDownRight size={12} aria-hidden="true" />}</span>}
        <Link className="task-key" href={`/tasks?boardId=${t.board_id}&taskId=${t.id}`}>{t.task_key}</Link>
        <Link className="ms-task-title" href={`/tasks?boardId=${t.board_id}&taskId=${t.id}`}>{t.title}{child && t.parent_key && !top.some(p => p.id === t.parent_id) && <small className="muted"> subtask of {t.parent_key}</small>}{t.due_date && t.state !== "done" && t.state !== "canceled" && <small className={`ms-task-due${t.overdue ? " ms-overdue" : ""}`}>{t.overdue ? "Overdue, " : "Due "}{formatDay(t.due_date)}</small>}</Link>
        {pill(t)}
        {movable && !child && <select className="ms-task-move" aria-label={`Move ${t.task_key}`} value="" disabled={busy} onChange={e => { if (e.target.value) void move([t], e.target.value === "triage" ? null : e.target.value); }}>
            <option value="">Move</option>{targets.map(x => <option key={x.id} value={x.id}>{x.key} {x.title}</option>)}<option value="triage">Back to Triage</option>
        </select>}
    </li>;
    return <section aria-label="Tasks in this milestone" style={{ ["--key-w" as string]: `${keyWidth + 10}px` }}>
        <h2 id="milestone-tasks" tabIndex={-1}>Tasks <span className="tab-count">{everyTop}</span>{m.tasks.length > everyTop && <span className="muted ms-sub-count">and {plural(m.tasks.length - everyTop, "subtask")}</span>}</h2>
        {filter && <p className="ms-filtered" role="status"><span>Showing {plural(listed.length, `${stateLabel[filter].toLowerCase()} task`)} of {m.tasks.length}, subtasks included.</span><Button size="xs" variant="outline" onClick={() => { onFilter(null); document.getElementById("milestone-tasks")?.focus({ preventScroll: true }); }}>Show every task</Button></p>}
        {m.partial && <p className="muted">Only boards you can read are listed.</p>}
        {m.tasks.length === 0 && <p className="muted">No tasks yet. {m.locked_at ? "It is locked, so none can be added until it is unlocked." : m.status === "planned" ? <>Place work here from <Link href="/milestones/triage">Triage</Link>, or choose this milestone on a task.</> : m.status === "active" ? "Adding a task is a scope request citing the check it serves." : ""}</p>}
        {movable && chosen.length > 0 && <div className="ms-bulk" role="toolbar" aria-label={`${chosen.length} selected`}>
            <strong>{chosen.length}</strong> selected
            <select aria-label="Move the selected tasks" value="" disabled={busy} onChange={e => { if (e.target.value) void move(chosen, e.target.value === "triage" ? null : e.target.value); }}>
                <option value="">Move to</option>{targets.map(x => <option key={x.id} value={x.id}>{x.key} {x.title}</option>)}<option value="triage">Back to Triage</option>
            </select>
            <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
        </div>}
        {error && <p role="alert">{error}</p>}
        {[...byBoard].map(([boardId, entry]) => {
            const ids = entry.rows.filter(t => !t.parent_id).map(t => t.id), on = ids.filter(id => picked.has(id)).length;
            return <div key={boardId} className="ms-board">
                <h3>{movable && ids.length > 0 && <input type="checkbox" aria-label={`Select every task on ${entry.name}`} checked={on === ids.length} ref={el => { if (el) el.indeterminate = on > 0 && on < ids.length; }} onChange={e => setPicked(p => { const next = new Set(p); for (const id of ids) { if (e.target.checked) next.add(id); else next.delete(id); } return next; })} />}
                    <Link href={`/tasks?boardId=${boardId}&view=all&milestone=${encodeURIComponent(m.key)}`}>{entry.name}</Link><span className="muted">{entry.rows.length}</span></h3>
                <ul className="ms-tasks">{[...entry.rows].sort((a, b) => rank(a) - rank(b)).flatMap(t => [row(t, !!t.parent_id), ...childrenOf(t.id).sort((a, b) => rank(a) - rank(b)).map(c => row(c, true))])}</ul>
            </div>;
        })}
    </section>;
}

const historyLabel: Record<string, string> = {
    "milestone.created": "created the milestone", "milestone.updated": "edited it", "milestone.moved": "moved it", "milestone.check_ticked": "ticked a check", "milestone.check_unticked": "unticked a check",
    "milestone.request_opened": "filed a request", "milestone.request_approved": "approved a request", "milestone.request_declined": "turned down a request", "milestone.request_stale": "found a request no longer applies",
    "milestone.request_withdrawn": "withdrew a request", "milestone.activated": "made it active", "milestone.changed": "applied a scope change", "milestone.task_added": "added a task", "milestone.subtask_added": "added a subtask",
    "milestone.task_removed": "took a task out", "milestone.subtask_removed": "moved a subtask out", "milestone.task_released": "sent a task back to Triage", "milestone.task_archived": "archived a task", "milestone.task_restored": "restored a task",
    "milestone.planned_task_archived": "archived a task", "milestone.planned_task_restored": "restored a task", "milestone.approvers_recovered": "replaced the approvers (recovery)", "milestone.reached": "marked it reached", "milestone.dropped": "dropped it", "milestone.locked": "locked it", "milestone.unlocked": "unlocked it", "milestone.archived": "archived it", "milestone.unarchived": "brought it back from the archive", "milestone.suggested": "suggested tasks for it",
};
function historyDetail(e: HistoryEvent) {
    const d = e.data;
    const parts = [d.taskKey, d.text ? `“${d.text}”` : "", d.direction, d.kind && e.operation.startsWith("milestone.request") ? String(d.kind).replace("_", " ") : "", d.reason, Array.isArray(d.changed) ? (d.changed as string[]).join(", ") : "", d.count ? `${d.count} task${d.count === 1 ? "" : "s"}` : ""];
    return parts.filter(Boolean).map(String).join(" · ");
}

const noBoards: Board[] = [];
function MilestoneDetailView({ id, people, me, eligible, milestones, onBack }: { id: string; people: People; me?: Me; eligible?: string[]; milestones: MilestoneRow[]; onBack: () => void }) {
    const { boards = noBoards } = useWorkspace(), [m, setM] = useState<MilestoneDetail>(), [error, setError] = useState(""), [notice, setNotice] = useState<string[]>([]);
    const [editing, setEditing] = useState(false), [action, setActionState] = useState<"" | "activate" | "lock" | "reach" | "drop">(""), [reason, setReason] = useState(""), [busy, setBusy] = useState(false);
    const [params, setParams] = useViewParams(), asked = params.get("state") as TaskFilter | null, filter = asked && taskFilters.includes(asked) ? asked : null;
    const load = useCallback(() => api<MilestoneDetail>("milestones.get", { milestoneId: id }).then(next => { setM(next); setError(""); }).catch(e => setError(errorText(e, "Milestone unavailable"))), [id]);
    useEffect(() => { setM(undefined); void load(); }, [load]);
    useCelebration(me?.id, m?.progress.schedule === "complete" ? [m.id] : [], "done");
    if (!m) return <><nav className="task-breadcrumb" aria-label="Milestone breadcrumb"><a href="/milestones" onClick={e => { e.preventDefault(); onBack(); }}>Milestones</a></nav>{error ? <p role="alert">{error}</p> : <ListSkeleton detail />}</>;
    const runner = runs(me, m), isOpen = m.status === "planned" || m.status === "active", canEdit = runner && isOpen;
    // The counts sit well above the task list, so narrowing it goes there, for the eye and for the keyboard.
    const show = (next: TaskFilter | null) => { setParams({ state: next }); if (next) document.getElementById("milestone-tasks")?.focus(); };
    // Each form starts empty: a reason drafted for one action never turns up in another.
    const setAction = (next: typeof action) => { setActionState(next); setReason(""); };
    const setLocked = (locked: boolean) => act("milestones.lock", { locked, ...(locked && reason.trim() ? { reason: reason.trim() } : {}) }, () => [locked ? "Locked. Nothing new can join it until you unlock it." : "Unlocked. New work can join it again."]);
    const setArchived = (archived: boolean) => act("milestones.archive", { archived }, () => [archived ? "Archived. Find it under archived milestones on the Milestones page." : "Brought back to the Milestones page."]);
    const act = async (operation: string, input: Record<string, unknown>, done: (result: unknown) => string[]) => {
        setBusy(true); setError(""); setNotice([]);
        try { const result = await api(operation, { milestoneId: m.id, expectedVersion: m.version, idempotencyKey: operationKey(), ...input }); setNotice(done(result)); setAction(""); setReason(""); await load(); document.getElementById("milestone-notice")?.focus(); }
        catch (e) { setError(errorText(e, "That did not go through")); } finally { setBusy(false); }
    };
    const tick = async (checkId: string, checked: boolean, textRevision: number) => {
        setError("");
        try { await api("milestones.check", { milestoneId: m.id, checkId, checked, textRevision }); await load(); }
        catch (e) { setError(errorText(e, "Tick failed")); }
    };
    // A reader limited to some boards gets partial readiness: the open work it can see, and no verdict.
    const readiness = { ...m.readiness, openTaskCount: m.readiness.openTaskCount ?? m.readiness.openTasks.length };
    const requests = [...m.requests].sort((a, b) => Number(b.state === "open") - Number(a.state === "open"));
    const openRequests = requests.filter(r => r.state === "open");
    // Once nothing is left, marking it reached moves from the side to the top of the page.
    const wrapUp = canEdit && readiness.ready === true, inFull = reachedInFull(m);
    const reachForm = action === "reach" && <form className="milestone-inline-form" aria-label={`Mark ${m.key} reached`} onSubmit={e => { e.preventDefault(); void act("milestones.reach", readiness.ready ? {} : { exceptionsReason: reason.trim() }, () => ["Marked reached."]); }}>
        {readiness.ready ? <p className="muted">This closes {m.key} for good: closed milestones are not reopened.{openRequests.length > 0 ? ` ${plural(openRequests.length, "open request")} will no longer apply.` : ""}</p> : <>
            <p className="muted">{m.key} is not ready: {plural(readiness.openTaskCount, "open task")} and {readiness.noChecks ? "no checks written" : `${plural(readiness.uncheckedChecks.length, "check")} not ticked`}. PACT records what was left, and open tasks go back to Triage. An open subtask stays with its parent.</p>
            <label>Why reach it anyway<textarea required rows={2} value={reason} onChange={e => setReason(e.target.value)} /></label></>}
        <div className="admin-actions"><Button disabled={busy || (!readiness.ready && !reason.trim())}>Mark reached</Button><Button type="button" variant="ghost" onClick={() => setAction("")}>Cancel</Button></div>
    </form>;
    return <>
        <nav className="task-breadcrumb" aria-label="Milestone breadcrumb"><a href="/milestones" onClick={e => { e.preventDefault(); onBack(); }}>Milestones</a><ChevronRight size={13} aria-hidden="true" /><span aria-current="page">{m.key}</span></nav>
        <PageHeader title={m.title} meta={<>{m.key} · <MilestoneStatusPill status={m.status} /> <LockedPill milestone={m} />{m.archived_at ? " · Archived" : ""}{m.target_date ? ` · Target ${formatDay(m.target_date)}` : ""}</>} actions={runner && !editing && <>
                {canEdit && <Button variant="outline" onClick={() => { setAction(""); setEditing(true); }}>Edit</Button>}
                {canEdit && !m.locked_at && <Button variant="outline" disabled={busy} aria-expanded={action === "lock"} onClick={() => setAction(action === "lock" ? "" : "lock")}><Lock size={14} />Lock</Button>}
                {!isOpen && !inFull && !m.archived_at && <Button variant="outline" disabled={busy} title="Puts it away. Its work and history are kept, and you can bring it back." onClick={() => void setArchived(true)}><Archive size={14} />Archive</Button>}
            </>} />
        {action === "lock" && <form className="milestone-inline-form" aria-label={`Lock ${m.key}`} onSubmit={e => { e.preventDefault(); void setLocked(true); }}>
            <p className="muted">Nothing new joins {m.key} while it is locked, whoever asks. Work already in it carries on and can still be broken into subtasks. You can unlock it at any time.</p>
            <label>Why (optional, shown to anyone turned away)<textarea rows={2} maxLength={500} autoFocus value={reason} onChange={e => setReason(e.target.value)} /></label>
            <div className="admin-actions"><Button disabled={busy}>Lock {m.key}</Button><Button type="button" variant="ghost" onClick={() => setAction("")}>Cancel</Button></div>
        </form>}
        {m.status === "active" && canEdit && !editing && <p className="muted">Its approvers decide its scope: adding work, or changing the outcome, rules, approvers or checks, goes to them as a request.</p>}
        {m.locked_at && <aside className="ms-banner" aria-label="Locked"><Lock size={16} aria-hidden="true" /><div><strong>Locked {formatDate(m.locked_at)}{m.locked_by ? ` by ${actorName(people, m.locked_by)}` : ""}</strong>{m.locked_reason && <p className="ms-banner-reason">{m.locked_reason}</p>}<p>Nothing new can join it. Work already in it carries on.{openRequests.length > 0 ? ` ${plural(openRequests.length, "request")} to its approvers ${openRequests.length === 1 ? "is" : "are"} still open.` : ""}</p></div>{runner && <Button size="sm" variant="outline" disabled={busy} onClick={() => void setLocked(false)}><LockOpen size={14} />Unlock</Button>}</aside>}
        {m.status === "dropped" && <p className="task-hints"><strong>Dropped {formatDate(m.dropped_at)}</strong>{m.dropped_reason}</p>}
        {inFull && <MilestoneCelebration milestone={m} progress={m.progress} people={people} userId={me?.id} busy={busy} onArchive={runner && !m.archived_at ? () => void setArchived(true) : undefined} />}
        {m.status === "reached" && !inFull && <p className="task-hints"><strong>Reached {formatDate(m.reached_at)}{m.reached_by ? ` by ${actorName(people, m.reached_by)}` : ""}</strong>{reachedExceptions(m.reached_with_exceptions)}</p>}
        {m.archived_at && <aside className="ms-banner" aria-label="Archived"><Archive size={16} aria-hidden="true" /><div><strong>Archived {formatDate(m.archived_at)}{m.archived_by ? ` by ${actorName(people, m.archived_by)}` : ""}</strong><p>It is left out of the Milestones page. Its work and history are kept.</p></div>{runner && <Button size="sm" variant="outline" disabled={busy} onClick={() => void setArchived(false)}><ArchiveRestore size={14} />Bring back</Button>}</aside>}
        {error && <p role="alert">{error}</p>}
        {notice.length > 0 && <aside className="task-hints" id="milestone-notice" tabIndex={-1} role="status" aria-label="What happened"><ul>{notice.map(n => <li key={n}>{n}</li>)}</ul><Button variant="ghost" size="sm" onClick={() => setNotice([])}>Dismiss</Button></aside>}
        {editing && me && <MilestoneForm milestone={m} members={people.members} eligible={eligible} me={me} onCancel={() => setEditing(false)} onSaved={async result => { setEditing(false); setNotice(result.hints?.length ? result.hints : ["Saved."]); await load(); }} />}
        {canEdit && !editing && checksLeft(m.progress) && !wrapUp && <aside className="ms-banner is-ready" aria-label="Checks left"><PartyPopper size={16} aria-hidden="true" /><div><strong>All the work in {m.key} is done</strong>
            {readiness.noChecks ? <p>It has no &ldquo;Reached when&rdquo; checks to prove it. Add them with Edit, or mark it reached with a reason.</p> : <>
                <p>Tick {readiness.uncheckedChecks.length === 1 ? "the last check" : `the last ${readiness.uncheckedChecks.length} checks`} once proven, then you can mark it reached.</p>
                <ul className="ms-checks-left">{readiness.uncheckedChecks.map(c => <li key={c.id}><label className="checkline"><input type="checkbox" checked={false} onChange={() => void tick(c.id, true, c.textRevision)} aria-label={`Tick: ${c.text}`} />{c.text}</label></li>)}</ul></>}</div></aside>}
        {wrapUp && !editing && <aside className="ms-banner is-ready" aria-label="Ready to mark reached"><PartyPopper size={16} aria-hidden="true" /><div><strong>Everything in {m.key} is done</strong><p>Every check is ticked and no work is open. Mark it reached to close it; after that you can archive it.</p>{reachForm}</div>{action !== "reach" && <Button size="sm" disabled={busy} onClick={() => setAction("reach")}>Mark reached</Button>}</aside>}

        <ProgressPanel progress={m.progress} tasks={m.tasks} target={m.target_date} people={people} filter={filter} onFilter={show} />
        <div className="milestone-detail">
            <div className="milestone-detail-main">
                <section aria-label="Outcome"><h2>Outcome</h2>{m.outcome.trim() ? <MarkdownDoc markdown={m.outcome} /> : <p className="muted">No outcome written yet.</p>}</section>
                <section aria-label="Reached when"><h2>Reached when</h2>
                    {m.checks.length === 0 ? <p className="muted">No checks yet. A milestone needs its &ldquo;Reached when&rdquo; checks before it can be made active.</p>
                        : <ol className="milestone-checks">{m.checks.map(c => <li key={c.id} className={c.checked ? "is-checked" : undefined}>
                            <label className="checkline"><input type="checkbox" checked={c.checked} disabled={!canEdit} onChange={e => void tick(c.id, e.target.checked, c.text_revision)} aria-label={`${c.checked ? "Untick" : "Tick"}: ${c.text}`} />{c.text}</label>
                            {c.checked && c.checked_at && <small className="muted">Ticked {formatDate(c.checked_at)}{c.checked_by ? ` by ${actorName(people, `user:${c.checked_by}`)}` : ""}</small>}
                        </li>)}</ol>}
                </section>
                <section aria-label="Rules" className="milestone-rules">
                    <div><h3>Belongs if</h3>{m.belongs.trim() ? <p className="milestone-pre">{m.belongs}</p> : <p className="muted">Not written yet.</p>}</div>
                    <div><h3>Not in it</h3>{m.excludes.trim() ? <p className="milestone-pre">{m.excludes}</p> : <p className="muted">Not written yet.</p>}</div>
                </section>
                <MilestoneTasks filter={filter} onFilter={show} m={m} boards={boards} milestones={milestones} runner={runner} canEdit={!!me && me.role !== "reader"} onChanged={async lines => { setNotice(lines); await load(); }} />
                <section aria-label="Scope requests" id="scope-requests"><h2>Scope requests {openRequests.length > 0 && <span className="tab-count">{openRequests.length} open</span>}</h2>
                    {requests.length === 0 ? <p className="muted">No requests. Making the milestone active, changing its scope once active, and adding tasks to it once active each go to the approvers here.</p>
                        : requests.map(r => <ScopeRequestCard key={r.id} request={r} milestone={m} people={people} me={me} onChanged={load} />)}
                </section>
                {m.suggestions.length > 0 && <section aria-label="Suggestions"><h2>Suggested by agents <span className="tab-count">{m.suggestions.length}</span></h2><ul className="ms-tasks ms-suggested">{m.suggestions.map(sg => <li key={sg.task_id} className="ms-task"><span className="ms-task-spacer" /><Link className="task-key" href={`/tasks?boardId=${sg.board_id}&taskId=${sg.task_id}`}>{sg.task_key}</Link><span className="ms-task-title">{sg.task_title}<small className="ms-suggested-reason">{actorName(people, sg.actor)}: {sg.reason}</small></span></li>)}</ul><p><Link href={`/milestones/triage?show=suggested&milestone=${encodeURIComponent(m.key)}`}>Accept or dismiss them in Triage</Link></p></section>}
                <section aria-label="Scope history"><h2>Scope history</h2>
                    {m.history.length === 0 ? <p className="muted">Nothing recorded yet.</p> : <ol className="thread history milestone-history">{m.history.map(e => <li key={e.id} className="thread-item history-item"><div className="thread-who"><strong>{actorName(people, e.actor)} <span className="muted">{historyLabel[e.operation] ?? e.operation}</span></strong><span>{historyDetail(e)}{historyDetail(e) ? " · " : ""}<time dateTime={e.created_at}>{formatDate(e.created_at, true)}</time></span></div></li>)}</ol>}
                </section>
            </div>
            <aside className="milestone-detail-side drawer-fields" aria-label="Milestone fields">
                <div className="prop"><span className="prop-label">Owner</span><PersonChip people={people} id={m.owner_id} /></div>
                <div className="prop"><span className="prop-label">Approvers</span><span className="milestone-approvers">{m.approvers.length ? m.approvers.map(a => <PersonChip key={a} people={people} id={a} />) : <span className="muted">None named</span>}</span></div>
                <div className="prop"><span className="prop-label">Target</span><span>{m.target_date ? formatDate(`${m.target_date}T00:00:00`) : <span className="muted">Not set</span>}</span></div>
                {(m.status === "active" || m.status === "planned") && <section className="milestone-readiness" aria-label="Readiness">
                    <h3>Readiness</h3>
                    {readiness.ready ? <p className="milestone-ready">Ready to mark reached: every check is ticked and no work is open.</p> : <ul>
                        <li>{readiness.openTaskCount} open task{readiness.openTaskCount === 1 ? "" : "s"}{readiness.openTasks.length > 0 && <>: {readiness.openTasks.slice(0, 12).map((t, i) => <span key={t.id}>{i ? ", " : ""}<Link href={`/tasks?boardId=${t.boardId}&taskId=${t.id}`}>{t.taskKey}</Link></span>)}{readiness.openTasks.length > 12 ? " …" : ""}</>}{readiness.openTaskCount > readiness.openTasks.length && <span className="muted"> ({readiness.openTaskCount - readiness.openTasks.length} on boards you cannot read)</span>}</li>
                        {readiness.partial && <li className="muted">Work on boards you cannot read is not counted, so readiness is partial.</li>}
                        <li>{readiness.noChecks ? "No checks written" : `${readiness.uncheckedChecks.length} check${readiness.uncheckedChecks.length === 1 ? "" : "s"} not ticked`}</li>
                    </ul>}
                </section>}
                {runner && (m.status === "planned" || m.status === "active") && <div className="milestone-actions">
                    {m.status === "planned" && <Button variant="outline" disabled={busy || openRequests.some(r => r.kind === "activate")} onClick={() => setAction(action === "activate" ? "" : "activate")}>{openRequests.some(r => r.kind === "activate") ? "Waiting on approvers to make it active" : "Ask approvers to make it active"}</Button>}
                    {!wrapUp && <Button variant="outline" disabled={busy} aria-expanded={action === "reach"} onClick={() => setAction(action === "reach" ? "" : "reach")}>Mark reached</Button>}
                    <Button variant="ghost" disabled={busy} aria-expanded={action === "drop"} onClick={() => setAction(action === "drop" ? "" : "drop")}>Drop</Button>
                </div>}
                {action === "activate" && <form className="milestone-inline-form" onSubmit={e => { e.preventDefault(); void act("milestones.activate", reason.trim() ? { reason: reason.trim() } : {}, () => ["Asked every approver. It becomes active once they all approve; adding or changing its tasks before then means asking again."]); }}>
                    <p className="muted">Every approver approves its outcome, checks, rules and the {m.tasks.filter(t => !t.parent_id).length} tasks in it now. After that they decide every change to its scope.</p>
                    <label>Note for the approvers (optional)<textarea rows={2} value={reason} onChange={e => setReason(e.target.value)} /></label>
                    <div className="admin-actions"><Button disabled={busy}>Ask approvers</Button><Button type="button" variant="ghost" onClick={() => setAction("")}>Cancel</Button></div>
                </form>}
                {!wrapUp && reachForm}
                {action === "drop" && <form className="milestone-inline-form" onSubmit={e => { e.preventDefault(); void act("milestones.drop", { reason: reason.trim() }, () => ["Dropped. Its open work went back to Triage, and open requests and suggestions for it are closed."]); }}>
                    <label>Why drop it<textarea required rows={2} value={reason} onChange={e => setReason(e.target.value)} /></label>
                    <div className="admin-actions"><Button variant="outline" disabled={busy || !reason.trim()}>Drop {m.key}</Button><Button type="button" variant="ghost" onClick={() => setAction("")}>Cancel</Button></div>
                </form>}
            </aside>
        </div>
    </>;
}

function reachedExceptions(value: unknown) {
    if (!value || typeof value !== "object") return "Every check was ticked and no work was open.";
    const e = value as { reason?: string; tasks?: { key: string }[]; partial?: boolean; checks?: { text: string }[] };
    const keys = (e.tasks ?? []).map(t => t.key);
    const left = [keys.length || e.partial ? `open tasks ${keys.join(", ")}${e.partial ? `${keys.length ? ", and any" : "any"} on boards you cannot read` : ""}` : "", e.checks?.length ? `unticked checks: ${e.checks.map(c => c.text).join("; ")}` : ""].filter(Boolean).join(" and ");
    return `Reached with exceptions${left ? `, leaving ${left}` : ""}. ${e.reason ?? ""}`;
}
