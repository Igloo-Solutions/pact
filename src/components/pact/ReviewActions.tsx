"use client";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { Assignee } from "./Assignee";
import { Button } from "@/components/ui/button";
import { MarkdownDoc } from "@/components/MarkdownDoc";
import type { Board, Task } from "@/modules/tasks/service";
import type { ReviewState } from "@/modules/tasks/review";
import { api, operationKey } from "./api";
import { Avatar, personName, type Person } from "./Avatar";

type Member = Person & { id: string; disabled: boolean };
type Reviewed = { id: string; task_key: string; title: string; version: number; assigneeId: string | null };
type Saved = Task & { review: { statement: string; returnedTo?: string | null } };
const message = (error: unknown) => error instanceof Error ? error.message : "The review could not be saved";
const plainClick = (e: React.MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

/**
 * Approve and Request changes for one task in review. Requesting changes opens a short form in place: the reason, and who
 * gets the task back, filled in from the task's history. Deciding a review that is with someone else says so first,
 * because the decision is recorded under the name of whoever presses the button.
 */
export function ReviewActions({ boardId, task, review, members, withOther, pickup, onDecided }: {
    boardId: string; task: Reviewed; review?: ReviewState; members: Member[];
    /** The person or agent the review is with, when that is not the viewer. */
    withOther?: string | null; pickup?: React.ReactNode; onDecided: (saved: Saved) => void | Promise<void>;
}) {
    const [mode, setMode] = useState<"idle" | "approve" | "changes">("idle"), [reason, setReason] = useState("");
    const [assignee, setAssignee] = useState(review?.returnsTo ?? ""), [found, setFound] = useState<string | null | undefined>(review ? review.returnsTo : undefined);
    const [busy, setBusy] = useState(false), [error, setError] = useState("");
    const changesButton = useRef<HTMLButtonElement>(null), approveButton = useRef<HTMLButtonElement>(null), reasonField = useRef<HTMLTextAreaElement>(null), confirmButton = useRef<HTMLButtonElement>(null);
    const fieldId = useId();
    const other = withOther === "pool" ? review?.availableTo.map(c => c.name).join(", ") : withOther ? personName(members.find(m => m.id === withOther) ?? { displayName: "someone else" }) : "";
    useEffect(() => { if (mode === "changes") reasonField.current?.focus(); if (mode === "approve") confirmButton.current?.focus(); }, [mode]);
    // A queue row does not carry the task's history, so who gets the task back is read when the form opens.
    useEffect(() => {
        if (mode !== "changes" || found !== undefined) return;
        let active = true;
        void api<{ review: ReviewState }>("tasks.get", { boardId, taskId: task.id, historyLimit: 1 })
            .then(({ review }) => { if (!active) return; setFound(review.returnsTo); setAssignee(current => current || review.returnsTo || ""); })
            .catch(() => { if (active) setFound(null); });
        return () => { active = false; };
    }, [mode, found, boardId, task.id]);
    const close = () => { const back = mode === "approve" ? approveButton : changesButton; setMode("idle"); setError(""); requestAnimationFrame(() => back.current?.focus()); };
    const decide = async (operation: "tasks.approve" | "tasks.request_changes", extra: Record<string, unknown> = {}) => {
        setBusy(true); setError("");
        try {
            const saved = await api<Saved>(operation, { boardId, taskId: task.id, expectedVersion: task.version, ...(withOther ? { inPlaceOfReviewer: true } : {}), ...extra, idempotencyKey: operationKey() });
            setMode("idle"); setReason("");
            try { await onDecided(saved); } catch { setError("Your decision was saved, but the page could not refresh. Reload to see it."); }
        } catch (e) { setError(message(e)); } finally { setBusy(false); }
    };
    const send = () => { if (!busy && reason.trim() && assignee) void decide("tasks.request_changes", { reason: reason.trim(), ...(assignee === found ? {} : { assigneeId: assignee }) }); };
    const escape = (e: React.KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); close(); } };
    const instead = withOther ? <p className="review-note">This review is with {other}. Your decision is recorded as yours, in their place.</p> : null;
    return <div className="review-actions" role="group" aria-label={`Review ${task.task_key}`}>
        {mode === "idle" && <div className="review-buttons">
            {pickup}
            <Button ref={approveButton} size="sm" disabled={busy} aria-label={`Approve ${task.task_key}`} onClick={() => withOther ? setMode("approve") : void decide("tasks.approve")}><Check aria-hidden="true" />{busy ? "Saving..." : "Approve"}</Button>
            <Button ref={changesButton} size="sm" variant="outline" disabled={busy} aria-label={`Request changes on ${task.task_key}`} onClick={() => setMode("changes")}><RotateCcw aria-hidden="true" />Request changes</Button>
        </div>}
        {mode === "approve" && <div className="review-form" onKeyDown={escape}>{instead}<div className="review-buttons"><Button ref={confirmButton} size="sm" disabled={busy} onClick={() => void decide("tasks.approve")}>{busy ? "Saving..." : `Approve in place of ${other}`}</Button><Button size="sm" variant="ghost" disabled={busy} onClick={close}>Cancel</Button></div></div>}
        {mode === "changes" && <form className="review-form" onKeyDown={escape} onSubmit={e => { e.preventDefault(); send(); }}>
            {instead}
            <label htmlFor={`${fieldId}-reason`}>What has to change?</label>
            <textarea id={`${fieldId}-reason`} ref={reasonField} required rows={3} maxLength={9000} value={reason} placeholder="Say what you saw and what you expected. This is posted as a comment." onChange={e => setReason(e.target.value)} onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); send(); } }} />
            <label htmlFor={`${fieldId}-who`}>Goes back to</label>
            <select id={`${fieldId}-who`} required value={assignee} disabled={found === undefined} onChange={e => setAssignee(e.target.value)} aria-describedby={found === null ? `${fieldId}-hint` : undefined}>
                <option value="">{found === undefined ? "Finding who had it..." : "Choose a person or agent"}</option>
                {members.filter(m => !m.disabled || m.id === assignee).map(m => <option key={m.id} value={m.id}>{personName(m)}{m.kind === "agent" ? " (agent)" : ""}{m.id === found ? " · had it before this review" : ""}</option>)}
            </select>
            {found === null && <p className="review-note" id={`${fieldId}-hint`}>The task&apos;s history doesn&apos;t say who had it before this review, so choose who should get it.</p>}
            <div className="review-buttons"><Button size="sm" disabled={busy || !reason.trim() || !assignee}>{busy ? "Sending..." : "Send back"}</Button><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={close}>Cancel</Button></div>
        </form>}
        {error && <p role="alert" className="review-error">{error}</p>}
    </div>;
}

/** The review on a task's own page: who it is with and the buttons while it is open, and what was last decided. */
export function ReviewPanel({ boardId, task, review, members, editable, onDecided }: { boardId: string; task: Reviewed; review: ReviewState; members: Member[]; editable: boolean; onDecided: (saved: Saved) => void | Promise<void> }) {
    const panel = useRef<HTMLElement>(null);
    if (!review.open && !review.last) return null;
    // The buttons leave with the decision, so focus moves to the panel, which then says what was decided.
    const decided = async (saved: Saved) => { panel.current?.focus(); await onDecided(saved); };
    const holder = review.withId ? members.find(m => m.id === review.withId) : undefined;
    return <section ref={panel} tabIndex={-1} className={`review-panel${review.open ? " is-open" : ""}`} aria-label="Review">
        {review.open && <p className="review-with">{review.withId ? <>{holder && <Avatar person={holder} size={22} />}<span>{review.yours ? "This review is waiting for you" : `In review with ${holder ? personName(holder) : "a former member"}`}</span></> : review.availableTo.length ? "Available to " + review.availableTo.map(c => c.name).join(", ") : "In review, not assigned to anyone"}</p>}
        {review.open && editable && <ReviewActions key={`${task.id}:${review.returnsTo}`} boardId={boardId} task={task} review={review} members={members} withOther={review.yours ? null : review.withId ?? "pool"} onDecided={decided} />}
        <p className="review-last" role="status">{review.last && <>{review.open && "Last time: "}{review.last.statement} · <time dateTime={review.last.at} title={new Date(review.last.at).toLocaleString()}>{new Date(review.last.at).toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time></>}</p>
    </section>;
}

type Detail = { data: Task["data"]; comments: { id: string; body: string; deleted: boolean }[] };
/** What a reviewer needs to decide without leaving the list: the newest comment, where a hand-off says what to check, then the description. */
function ReviewDetail({ boardId, taskId }: { boardId: string; taskId: string }) {
    const [detail, setDetail] = useState<Detail>(), [error, setError] = useState("");
    useEffect(() => { let active = true; void api<Detail>("tasks.get", { boardId, taskId, historyLimit: 5 }).then(next => { if (active) setDetail(next); }).catch(e => { if (active) setError(message(e)); }); return () => { active = false; }; }, [boardId, taskId]);
    if (error) return <p role="alert">{error}</p>;
    if (!detail) return <p className="muted" role="status">Loading details...</p>;
    const comment = detail.comments.filter(c => !c.deleted).at(-1), description = detail.data.description?.trim();
    return <div className="review-detail">
        {comment && <><h4>Latest comment</h4><MarkdownDoc markdown={comment.body} /></>}
        {description && <><h4>Description</h4><MarkdownDoc markdown={description} /></>}
        {!comment && !description && <p className="muted">No description or comments yet.</p>}
    </div>;
}

const FIRST = 5, MOST = 100;
/** Reviews waiting for a member on one board, longest wait first. The board page holds this, so it can draw the reviews and
 *  the table together, and the list is still there when someone comes back from a task. */
export function useReviewQueue(board: Board | undefined, meId: string, enabled: boolean) {
    const [page, setPage] = useState<{ key: string; tasks: Task[]; total: number }>(), [failure, setFailure] = useState<{ key: string; message: string }>();
    // "Show all" belongs to the board it was pressed on. Showing fewer again only hides rows already read.
    const [wide, setWide] = useState(""), [allFor, setAllFor] = useState("");
    const request = useRef(0);
    const statuses = board?.definition.statuses.filter(s => s.category === "review").map(s => s.id) ?? [];
    const key = enabled && board && meId && statuses.length ? JSON.stringify({ boardId: board.id, statuses, meId }) : "";
    const most = !!key && wide === key, all = !!key && allFor === key;
    const setAll = useCallback((next: boolean) => { setAllFor(next ? key : ""); if (next) setWide(key); }, [key]);
    const load = useCallback(async () => {
        const current = ++request.current;
        if (!key) return;
        const { boardId, statuses } = JSON.parse(key) as { boardId: string; statuses: string[]; meId: string };
        try {
            // A few more than are shown, so deciding one brings the next up without a wait.
            const limit = most ? MOST : FIRST * 2;
            const read = (view: string) => api<{ data: Task[]; total: number }>("tasks.list", { boardId, query: { view, filters: [{ field: "statusId", op: "in", value: statuses }], sorts: [{ field: "updatedAt", direction: "asc" }], limit } });
            const [mine, available] = await Promise.all([read("my"), read("available")]);
            // A concurrent take can move a row between these reads.
            const unique = new Map([...available.data, ...mine.data].map(t => [t.id, t]));
            const tasks = [...unique.values()].sort((a, b) => a.updated_at.localeCompare(b.updated_at)).slice(0, limit);
            const total = mine.total + available.total - (mine.data.length + available.data.length - unique.size);
            if (current !== request.current) return;
            setPage({ key, tasks, total }); setFailure(undefined);
        } catch (e) { if (current === request.current) setFailure({ key, message: e instanceof Error ? e.message : "They could not be loaded" }); }
    }, [key, most]);
    useEffect(() => { void load(); return () => { request.current++; }; }, [load]);
    // Callers that finish later, such as a decision saved while "Show all" was pressed, read with the current settings.
    const latest = useRef(load);
    useEffect(() => { latest.current = load; }, [load]);
    const reload = useCallback(() => latest.current(), []);
    /** Takes a decided task off the list at once. A read that started before the decision must not bring it back. */
    const drop = useCallback((taskId: string) => {
        request.current++;
        setPage(current => current && { ...current, tasks: current.tasks.filter(t => t.id !== taskId), total: current.total - 1 });
    }, []);
    /** Takes a saved task's new version, so deciding it next does not meet a stale version. */
    const patch = useCallback((saved: Task) => {
        setPage(current => current && { ...current, tasks: current.tasks.map(t => t.id === saved.id ? { ...t, version: saved.version, data: saved.data } : t) });
    }, []);
    const shown = page?.key === key ? page : undefined, failed = key && failure?.key === key ? failure.message : "";
    return { tasks: shown?.tasks ?? [], total: shown?.total ?? 0, failed, settled: !key || !!shown || !!failed, all, setAll, load: reload, drop, patch };
}
export type ReviewQueueState = ReturnType<typeof useReviewQueue>;

/** The waiting reviews above the board, decided in place. Shown only when there are some, or when they could not be read. */
export function ReviewQueue({ board, members, queue, href, onOpen, onDecided }: { board: Board; members: Member[]; queue: ReviewQueueState; href: (taskId: string) => string; onOpen: (taskId: string) => void; onDecided: () => void }) {
    const { tasks, total, all, setAll, failed } = queue;
    const [open, setOpen] = useState<Set<string>>(new Set()), [notice, setNotice] = useState("");
    const list = useRef<HTMLUListElement>(null), heading = useRef<HTMLHeadingElement>(null), next = useRef<number | null>(null);
    // The decided row leaves, so focus moves to the one that takes its place, or to the heading when the list is clear. This
    // runs once the row is gone: any earlier and focus could land on the row that is about to leave.
    useLayoutEffect(() => {
        if (next.current === null) return;
        // Someone who has moved on to another row while this one saved keeps their place.
        if (document.activeElement && document.activeElement !== document.body) { next.current = null; return; }
        const links = list.current?.querySelectorAll<HTMLElement>(".review-item-title") ?? [];
        (links[Math.min(next.current, links.length - 1)] ?? heading.current)?.focus(); next.current = null;
    }, [tasks]);
    // Saying nothing would read as "no reviews are waiting", so a failed read says so.
    const unread = failed && <p className="review-queue-failed" role="alert">{tasks.length ? "This list may be out of date" : "Reviews waiting for you could not be loaded"}: {failed} <Button variant="outline" size="sm" onClick={() => void queue.load()}>Try again</Button></p>;
    if (!tasks.length && !notice) return unread ? <section className="review-queue" aria-label="Waiting for your review">{unread}</section> : null;
    const decided = (task: Task, saved: Saved) => {
        const to = members.find(m => m.id === saved.review.returnedTo);
        setNotice(saved.data.completedAt ? `${task.task_key} approved.` : `${task.task_key} sent back${to ? ` to ${personName(to)}` : ""}.`);
        next.current = tasks.findIndex(t => t.id === task.id);
        queue.drop(task.id);
        onDecided();
    };
    const shown = all ? tasks : tasks.slice(0, FIRST);
    return <section className="review-queue" aria-labelledby="review-queue-title">
        <div className="review-queue-head"><h2 id="review-queue-title" ref={heading} tabIndex={-1}>Waiting for your review <span className="filter-count">{total}</span></h2>
        <a className="review-queue-jump" href="#task-list">Jump to the task list</a></div>
        <p className="review-queue-notice" role="status">{notice}</p>
        {unread}
        {tasks.length === 0 && <p className="muted">That was the last one.</p>}
        <ul ref={list}>{shown.map(task => { const details = open.has(task.id); return <li key={task.id}>
            <div className="review-item-head">
                <button type="button" className="review-item-toggle" aria-expanded={details} aria-label={`${details ? "Hide" : "Show"} details of ${task.task_key}`} onClick={() => setOpen(current => { const next = new Set(current); if (!next.delete(task.id)) next.add(task.id); return next; })}>{details ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}</button>
                <a className="review-item-title" href={href(task.id)} onClick={e => { if (plainClick(e)) { e.preventDefault(); onOpen(task.id); } }}><span className="task-key">{task.task_key}</span> {task.data.title}</a>
            </div>
            <ReviewActions pickup={task.availability?.canTake && <Assignee queue board={board} task={task} editable onSaved={onDecided} />} boardId={board.id} task={{ id: task.id, task_key: task.task_key, title: task.data.title ?? "", version: task.version, assigneeId: task.data.assigneeId ?? null }} members={members} onDecided={saved => decided(task, saved)} />
            {details && <ReviewDetail boardId={board.id} taskId={task.id} />}
        </li>; })}</ul>
        {total > FIRST && <Button variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${total > MOST ? `${MOST} of ${total}` : total}`}</Button>}
    </section>;
}
