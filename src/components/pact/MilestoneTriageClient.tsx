"use client";
import { PageHeader } from "./PageHeader";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Check, ChevronDown, ChevronRight, CornerDownRight, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Board } from "@/modules/tasks/service";
import { formatDate } from "@/lib/labels";
import { useKeyWidth } from "@/lib/key-width";
import { paramNumber, paramOne, useViewParams } from "@/lib/view-params";
import { useWorkspace } from "./workspace-data";
import { api, operationKey } from "./api";
import { ListSkeleton, LoadingStatus } from "./Loading";
import { actorName, personName, type People } from "./people";
import { LockedPill, milestoneTargetRange, RowProgress } from "./milestone-progress";
import { MilestoneStatusPill, ScopeRequestCard, errorText, inParts, unsentNote, type MilestoneList, type MilestoneRow, type ScopeRequest } from "./milestone-parts";

const TABS = ["unplaced", "suggested", "requests"] as const;
type Tab = (typeof TABS)[number];
const GROUPS = ["board", "suggestion", "none"] as const;
const PAGE = 200;

type Unplaced = {
    id: string; task_key: string; board_id: string; board_name: string; title: string; version: number; subtask_count?: number;
    suggestion_id: string | null; suggested_milestone_id: string | null; suggestion_kind: Kind | null; suggestion_reason: string | null; suggested_by: string | null; suggested_at_version: number | null; suggestion_stale?: boolean;
};
type Kind = "fit" | "no_fit" | "clarify";
type Suggestion = {
    id: string; task_id: string; milestone_id: string | null; kind: Kind; reason: string; actor: string; created_at: string; task_key: string; board_id: string; board_name: string; title: string;
    task_current_version: number; current_milestone_id: string | null; milestone_key: string | null; milestone_title: string | null; milestone_status: string | null; stale: boolean;
};
type Queue = { unplaced: Unplaced[]; unplacedTotal: number; suggestions: Suggestion[]; suggestionsTotal: number; requests: ScopeRequest[]; requestsTotal: number; partial?: boolean; coverage?: string;
    /** Which tab, filters and page this answers, so an earlier answer is never taken for the one just asked for. */
    readFor?: string };
type ItemResult = { ok: boolean; id?: string; taskKey?: string; taskId?: string; outcome?: string; milestoneKey?: string; error?: { code: string; message: string; details?: { stale?: boolean } } };

/** One task in the sorting list, whether it came from the unplaced queue or the suggestion queue. */
type Row = {
    taskId: string; key: string; boardId: string; boardName: string; title: string; version: number; subtasks: number; currentMilestoneId: string | null;
    suggestion: { id: string; kind: Kind; milestoneId: string | null; reason: string; actor: string; at?: string; stale: boolean } | null;
};
type Outcome = { tone: "ok" | "warn"; lines: string[] };

const fromUnplaced = (t: Unplaced): Row => ({
    taskId: t.id, key: t.task_key, boardId: t.board_id, boardName: t.board_name, title: t.title, version: t.version, subtasks: t.subtask_count ?? 0, currentMilestoneId: null,
    suggestion: t.suggestion_id && t.suggestion_kind ? { id: t.suggestion_id, kind: t.suggestion_kind, milestoneId: t.suggested_milestone_id, reason: t.suggestion_reason ?? "", actor: t.suggested_by ?? "", stale: !!t.suggestion_stale } : null,
});
const fromSuggestion = (s: Suggestion): Row => ({
    taskId: s.task_id, key: s.task_key, boardId: s.board_id, boardName: s.board_name, title: s.title, version: s.task_current_version, subtasks: 0, currentMilestoneId: s.current_milestone_id,
    suggestion: { id: s.id, kind: s.kind, milestoneId: s.milestone_id, reason: s.reason, actor: s.actor, at: s.created_at, stale: s.stale },
});
/** Read a queue. Suggestions are always read whole, so a batch bigger than one page is judged, selected and accepted
 *  together; unplaced work comes a page at a time until someone asks for all of it. */
async function readQueue(input: { show: Tab; boardId?: string; milestoneId?: string }, offset: number, whole: boolean): Promise<Queue> {
    const read = (from: number) => api<Queue>("milestones.triage", { ...input, limit: PAGE, offset: from });
    if (!whole || input.show === "requests") return read(offset);
    const queue = await read(0), list = input.show === "unplaced" ? "unplaced" : "suggestions", total = input.show === "unplaced" ? "unplacedTotal" : "suggestionsTotal";
    const rows = [...queue[list]] as (Unplaced | Suggestion)[];
    for (let from = PAGE; from < queue[total]; from += PAGE) {
        const next = (await read(from))[list];
        if (!next.length) break;
        rows.push(...next);
    }
    // Work sorted by someone else while the pages were read can shift a row onto two of them.
    const seen = new Set<string>(), once = rows.filter(r => !seen.has(r.id) && !!seen.add(r.id));
    return { ...queue, [list]: once, [total]: once.length };
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Triage is a sorting desk. Open work with no milestone, what agents suggested for it, and scope requests waiting on
 * approvers. Select rows (click, shift-click for a range, a group's box for the whole group, or the keyboard), then act
 * from the bar at the bottom: place or move them, accept or dismiss what agents suggested. Every action goes through
 * the same milestones.* operations agents use, so a person and their agent can do exactly the same things here.
 * The tab, grouping, filters and search live in the address.
 */
const noBoards: Board[] = [];
export function MilestoneTriageClient() {
    const [params, setParams] = useViewParams();
    // Older links say show=all or show=unplaced; both open the unplaced work.
    const tab: Tab = paramOne(params, "show", TABS, "unplaced");
    const grouping = paramOne(params, "group", GROUPS, tab === "suggested" ? "suggestion" : "board");
    const boardId = params.get("board") ?? "", milestoneRef = params.get("milestone") ?? "", search = params.get("q") ?? "", offset = paramNumber(params, "from");
    const whole = tab === "suggested" || (tab === "unplaced" && params.get("all") === "1");
    const [queue, setQueue] = useState<Queue>(), [milestones, setMilestones] = useState<MilestoneList>();
    const { boards = noBoards, members, allAgents: agents, me } = useWorkspace();
    const [error, setError] = useState(""), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [outcome, setOutcome] = useState<Outcome | null>(null);
    const [picked, setPicked] = useState<Set<string>>(new Set()), [anchor, setAnchor] = useState<string | null>(null), [focus, setFocus] = useState<string | null>(null);
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set()), [target, setTarget] = useState("");
    // Suggestions PACT would not accept because the task or milestone changed since; accepting them takes a second, explicit click.
    const [held, setHeld] = useState<Set<string>>(new Set());
    const pickWhenRead = useRef(false);
    const [pickedRequests, setPickedRequests] = useState<Set<string>>(new Set()), [declineReason, setDeclineReason] = useState(""), [declining, setDeclining] = useState(false);
    const people: People = useMemo(() => ({ members, agents }), [members, agents]);
    const listRef = useRef<HTMLDivElement>(null), targetRef = useRef<HTMLSelectElement>(null);

    const requestKey = JSON.stringify({ tab, boardId, milestoneRef, offset, whole });
    const requestId = useRef(0);
    const load = useCallback(async () => {
        const input = JSON.parse(requestKey) as { tab: Tab; boardId: string; milestoneRef: string; offset: number; whole: boolean };
        const current = ++requestId.current;
        setLoading(true);
        try {
            const next = await readQueue({ show: input.tab, ...(input.boardId ? { boardId: input.boardId } : {}), ...(input.milestoneRef ? { milestoneId: input.milestoneRef } : {}) }, input.offset, input.whole);
            if (current !== requestId.current) return;
            setQueue({ ...next, readFor: requestKey }); setError("");
        } catch (e) { if (current === requestId.current) { pickWhenRead.current = false; setError(errorText(e, "Triage is unavailable right now. Reload the page to try again.")); } }
        finally { if (current === requestId.current) setLoading(false); }
    }, [requestKey]);
    const loadMilestones = useCallback(() => api<MilestoneList>("milestones.list", { includeClosed: false }).then(setMilestones).catch(() => {}), []);
    useEffect(() => { void load(); }, [load]);
    useEffect(() => {
        void loadMilestones();
    }, [loadMilestones]);
    // A new tab or filter starts with nothing selected.
    useEffect(() => { setPicked(new Set()); setHeld(new Set()); setOutcome(null); setAnchor(null); setFocus(null); setPickedRequests(new Set()); setDeclining(false); }, [requestKey]);

    const milestoneById = useCallback((id: string | null) => milestones?.data.find(m => m.id === id), [milestones]);
    const [compare, setCompare] = useState(false);
    const open = (milestones?.data ?? []).filter(m => m.status === "planned" || m.status === "active");
    const targetRange = milestoneTargetRange(open);
    const planned = useMemo(() => (milestones?.data ?? []).filter(m => m.status === "planned" && !m.locked_at), [milestones]);
    const canEdit = !!me && me.role !== "reader";

    // Rows for the list tabs, filtered by the search box, then grouped.
    const rows = useMemo(() => {
        if (!queue || tab === "requests") return [] as Row[];
        const all = tab === "unplaced" ? queue.unplaced.map(fromUnplaced) : queue.suggestions.map(fromSuggestion);
        const needle = search.trim().toLowerCase();
        return needle ? all.filter(r => r.key.toLowerCase().includes(needle) || r.title.toLowerCase().includes(needle) || r.suggestion?.reason.toLowerCase().includes(needle)) : all;
    }, [queue, tab, search]);
    const groups = useMemo(() => {
        const map = new Map<string, { id: string; label: string; milestone?: MilestoneRow; rows: Row[] }>();
        for (const row of rows) {
            let id = "all", label = "All tasks", milestone: MilestoneRow | undefined;
            if (grouping === "board") { id = `board:${row.boardId}`; label = row.boardName; }
            else if (grouping === "suggestion") {
                const s = row.suggestion;
                if (!s) { id = "none"; label = "No suggestion yet"; }
                else if (s.kind === "fit") { milestone = milestoneById(s.milestoneId); id = `fit:${s.milestoneId}`; label = milestone ? `Suggested for ${milestone.key}` : "Suggested for a milestone"; }
                else if (s.kind === "no_fit") { id = "no_fit"; label = "Agents say it fits no milestone"; }
                else { id = "clarify"; label = "Agents need a question answered"; }
            }
            const entry = map.get(id) ?? { id, label, milestone, rows: [] };
            entry.rows.push(row); map.set(id, entry);
        }
        // Suggested batches come first, then questions and no-fits, then work nobody has looked at.
        const rank = (id: string) => id.startsWith("fit:") ? 0 : id === "clarify" ? 1 : id === "no_fit" ? 2 : id === "none" ? 3 : 0;
        return [...map.values()].sort((a, b) => rank(a.id) - rank(b.id) || a.label.localeCompare(b.label));
    }, [rows, grouping, milestoneById]);
    // The keyboard and shift-click walk the rows in the order they are shown, skipping collapsed groups.
    const visible = useMemo(() => groups.flatMap(g => collapsed.has(g.id) ? [] : g.rows), [groups, collapsed]);
    const keyWidth = useKeyWidth(useMemo(() => rows.map(r => r.key), [rows]), 12, 500);
    // Actions reach only rows that can be seen: a collapsed group keeps its selection but is not acted on.
    const chosen = useMemo(() => visible.filter(r => picked.has(r.taskId)), [visible, picked]);
    // When the focused row or the range anchor leaves the list (placed, filtered, collapsed), focus moves to the row now
    // in its place and the anchor is dropped, so keys and shift-click never act on a row nobody is looking at.
    const focusIndex = useRef(0);
    useEffect(() => {
        if (focus && !visible.some(r => r.taskId === focus)) setFocus(visible[Math.min(focusIndex.current, visible.length - 1)]?.taskId ?? null);
        if (anchor && !visible.some(r => r.taskId === anchor)) setAnchor(null);
    }, [visible, focus, anchor]);
    useEffect(() => { const i = visible.findIndex(r => r.taskId === focus); if (i >= 0) focusIndex.current = i; }, [visible, focus]);
    const acceptable = chosen.filter(r => r.suggestion?.kind === "fit" && !milestoneById(r.suggestion.milestoneId)?.locked_at), dismissable = chosen.filter(r => r.suggestion);
    const heldRows = rows.filter(r => held.has(r.taskId) && r.suggestion?.kind === "fit" && r.suggestion.stale);
    const allPicked = visible.length > 0 && visible.every(r => picked.has(r.taskId));

    const total = tab === "unplaced" ? queue?.unplacedTotal ?? 0 : tab === "suggested" ? queue?.suggestionsTotal ?? 0 : queue?.requestsTotal ?? 0;
    const shown = tab === "unplaced" ? queue?.unplaced.length ?? 0 : tab === "suggested" ? queue?.suggestions.length ?? 0 : queue?.requests.length ?? 0;

    const choose = (ids: string[], on: boolean) => setPicked(current => { const next = new Set(current); for (const id of ids) { if (on) next.add(id); else next.delete(id); } return next; });
    /** Select every row the filters leave, reading the rest of the queue first when only a page of it is here. */
    const chooseAll = (on: boolean) => {
        if (on && !whole && total > shown) { pickWhenRead.current = true; setParams({ all: "1", from: null }); }
        else choose(visible.map(r => r.taskId), on);
    };
    useEffect(() => {
        if (!pickWhenRead.current || !whole || queue?.readFor !== requestKey) return;
        pickWhenRead.current = false;
        setPicked(new Set(visible.map(r => r.taskId)));
    }, [whole, queue, requestKey, visible]);
    const clickRow = (row: Row, event: MouseEvent | KeyboardEvent, on?: boolean) => {
        const value = on ?? !picked.has(row.taskId);
        if (event.shiftKey && anchor) {
            const from = visible.findIndex(r => r.taskId === anchor), to = visible.findIndex(r => r.taskId === row.taskId);
            if (from >= 0 && to >= 0) { choose(visible.slice(Math.min(from, to), Math.max(from, to) + 1).map(r => r.taskId), value); setFocus(row.taskId); return; }
        }
        choose([row.taskId], value); setAnchor(row.taskId); setFocus(row.taskId);
    };

    const finish = async (lines: string[], results: ItemResult[], partial: boolean) => {
        const failed = results.filter(r => !r.ok).length;
        setOutcome({ tone: failed || partial ? "warn" : "ok", lines });
        // Only what went through leaves the selection; failed and unsent rows stay selected.
        setPicked(current => { const next = new Set(current); for (const r of results) if (r.ok) { const row = rows.find(x => x.taskId === r.id || (!!r.taskKey && x.key === r.taskKey)); if (row) next.delete(row.taskId); } return next; });
        await Promise.all([load(), loadMilestones()]);
    };
    const describe = (r: ItemResult, key: string) => r.ok
        ? `${key} ${r.outcome === "placed" ? `placed in ${r.milestoneKey}` : r.outcome === "moved" ? `moved to ${r.milestoneKey}` : r.outcome === "unplaced" ? "sent back to Triage" : r.outcome === "dismissed" ? "suggestion dismissed" : r.outcome === "unchanged" ? "was already there" : r.outcome ?? "done"}`
        : `${key}: ${r.error?.message ?? "not changed"}`;
    const run = async (work: () => Promise<{ lines: string[]; results: ItemResult[]; partial?: boolean }>, failure: string) => {
        setBusy(true); setError(""); setOutcome(null);
        try { const { lines, results, partial } = await work(); await finish(lines, results, !!partial); }
        catch (e) { setOutcome({ tone: "warn", lines: [errorText(e, failure)] }); } finally { setBusy(false); }
    };
    const place = (list: Row[], milestoneId: string) => run(async () => {
        const items = list.map(r => ({ boardId: r.boardId, taskId: r.taskId, expectedVersion: r.version }));
        const sent = await inParts(items, 500, async part => (await api<{ results: ItemResult[] }>("milestones.place", { milestoneId, items: part, idempotencyKey: operationKey() })).results);
        const results = sent.results, m = milestoneById(milestoneId);
        const ok = results.filter(r => r.ok).length;
        return { results, partial: !!sent.failure, lines: [`${plural(ok, "task")} placed in ${m?.key ?? "the milestone"}.`, ...results.map((r, i) => r.ok ? "" : describe(r, list[i].key)).filter(Boolean), ...unsentNote(sent, "tasks")] };
    }, "Placing did not go through. Reload Triage and try again.");
    /** Accept or dismiss. PACT holds back a suggestion whose task or milestone changed since it was made; those are
     *  counted beside the buttons, where "Accept anyway" sends them again as the person's own confirmation. */
    const resolve = (list: Row[], action: "accept" | "dismiss", includeStale = false) => run(async () => {
        const chosen = list.filter(r => r.suggestion && (action === "dismiss" || r.suggestion.kind === "fit"));
        const items = chosen.map(r => ({ taskId: r.taskId, action, suggestionId: r.suggestion!.id, ...(includeStale ? { expectedVersion: r.version } : {}) }));
        const sent = await inParts(items, 500, async part => (await api<{ results: ItemResult[] }>("milestones.resolve", { items: part, ...(includeStale ? { includeStale } : {}), idempotencyKey: operationKey() })).results);
        const results = sent.results, rowOf = (r: ItemResult) => chosen.find(x => x.taskId === (r.id ?? r.taskId));
        const ok = results.filter(r => r.ok).length, refused = results.filter(r => !r.ok), stale = refused.filter(r => r.error?.details?.stale);
        setHeld(new Set(stale.flatMap(r => rowOf(r)?.taskId ?? [])));
        const head = `${plural(ok, "suggestion")} ${action === "accept" ? "accepted" : "dismissed"}${refused.length ? `, ${refused.length} not ${action === "accept" ? "accepted" : "dismissed"}` : ""}.`;
        return { partial: !!sent.failure, results, lines: [head, ...refused.filter(r => !stale.includes(r)).map(r => describe(r, rowOf(r)?.key ?? r.taskKey ?? "A task")), ...unsentNote(sent, "suggestions")] };
    }, action === "accept" ? "Accepting did not go through. Reload Triage and try again." : "Dismissing did not go through. Reload Triage and try again.");

    const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
        const target = event.target as HTMLElement;
        if (!visible.length || target.closest("select,button,a,input:not([type=checkbox]),textarea")) return;
        // Space on a checkbox is the checkbox's own; it already toggles that row.
        if (event.key === " " && target.matches("input[type=checkbox]")) return;
        const at = visible.findIndex(r => r.taskId === focus);
        // A row is acted on only when the key was pressed inside that row; from a group checkbox or anywhere else in the
        // list, a remembered row is left alone. Moving between rows still works from anywhere in the list.
        const inside = target.closest<HTMLElement>("[data-row]")?.dataset.row;
        const row = at >= 0 && inside === visible[at].taskId ? visible[at] : undefined;
        const from = at >= 0 ? at : -1;
        const go = (index: number) => { const row = visible[Math.min(visible.length - 1, Math.max(0, index))]; setFocus(row.taskId); listRef.current?.querySelector<HTMLElement>(`[data-row="${row.taskId}"]`)?.focus(); if (event.shiftKey) clickRow(row, event, true); };
        const key = event.key.toLowerCase();
        if (key === "arrowdown" || key === "j") { event.preventDefault(); go(from >= 0 ? from + 1 : 0); }
        else if (key === "arrowup" || key === "k") { event.preventDefault(); go(from >= 0 ? from - 1 : 0); }
        else if ((key === " " || key === "x") && row) { event.preventDefault(); clickRow(row, event); }
        else if (key === "a" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); choose(visible.map(r => r.taskId), true); }
        else if (key === "escape") { setPicked(new Set()); }
        else if (!canEdit) return;
        // Row shortcuts act on the focused row only; the bar below acts on the selection.
        else if (key === "a" && !event.metaKey && !event.ctrlKey) { const target = milestoneById(row?.suggestion?.milestoneId ?? null); if (row?.suggestion?.kind === "fit" && target?.status === "planned" && !target.locked_at) { event.preventDefault(); void resolve([row], "accept"); } }
        else if (key === "d") { if (row?.suggestion) { event.preventDefault(); void resolve([row], "dismiss"); } }
        else if (key === "p" && row) { event.preventDefault(); listRef.current?.querySelector<HTMLSelectElement>(`[data-row="${row.taskId}"] .triage-quick-place`)?.focus(); }
    };

    const saveOwner = async (ownerId: string) => {
        if (!milestones) return;
        setBusy(true); setError("");
        try { await api("milestones.configure", { triageOwnerId: ownerId || null, expectedVersion: milestones.settingsVersion }); await loadMilestones(); }
        catch (e) { setError(errorText(e, "The triage owner was not saved. Reload the page and choose again.")); } finally { setBusy(false); }
    };

    const counts = { unplaced: queue?.unplacedTotal, suggested: queue?.suggestionsTotal, requests: queue?.requestsTotal };
    const myVotes = (queue?.requests ?? []).filter(r => me && milestoneById(r.milestone_id)?.approvers.includes(me.id) && !r.votes.some(v => v.userId === me.id && v.vote === "approve"));
    const othersWaiting = (queue?.requests ?? []).filter(r => !myVotes.includes(r));
    const chosenRequests = myVotes.filter(r => pickedRequests.has(r.id));
    /** Approve or turn down several requests in one call; each succeeds or fails alone. */
    // A locked milestone takes no work, so requests to add to it can be turned down but not approved.
    const approvable = chosenRequests.filter(r => !(r.kind === "add_task" && milestoneById(r.milestone_id)?.locked_at));
    const voteAll = (decision: "approve" | "decline") => run(async () => {
        const items = (decision === "approve" ? approvable : chosenRequests).map(r => ({ requestId: r.id, vote: decision, reason: decision === "decline" ? declineReason.trim() : "" }));
        type Voted = { ok: boolean; requestId: string; state?: string; waitingOn?: string[]; reason?: string; error?: { message: string } };
        const sent = await inParts(items, 100, async part => (await api<{ results: Voted[] }>("milestones.vote", { items: part, idempotencyKey: operationKey() })).results);
        const results = sent.results;
        const label = (id: string) => { const r = chosenRequests.find(x => x.id === id); return r?.task_key ?? `${milestoneById(r?.milestone_id ?? null)?.key ?? "A milestone"} ${r?.kind === "activate" ? "activation" : "scope change"}`; };
        const done = results.filter(r => r.ok && (r.state === "approved" || r.state === "declined")).length, open = results.filter(r => r.ok && r.state === "open").length;
        // Requests that did not go through stay selected, so they can be tried again.
        setPickedRequests(new Set([...results.filter(r => !r.ok).map(r => r.requestId), ...items.slice(results.length).map(i => i.requestId)])); setDeclining(false); setDeclineReason("");
        return { partial: !!sent.failure, results: results.map(r => ({ ok: r.ok && r.state !== "stale" })), lines: [
            decision === "approve" ? `${plural(done, "request")} approved and applied${open ? `; your approval is recorded on ${open} more that still wait for others` : ""}.` : `${plural(done, "request")} turned down.`,
            ...results.filter(r => !r.ok || r.state === "stale").map(r => `${label(r.requestId)}: ${r.error?.message ?? r.reason ?? "no longer applies"}`),
            ...unsentNote(sent, "requests"),
        ] };
    }, "The votes were not recorded. Reload Triage and try again.");

    return <main className="pact-page triage-desk" style={{ ["--key-w" as string]: `${keyWidth + 10}px` }}>
        <PageHeader title="Triage" lede={<>Place open tasks in <Link href="/milestones">milestones</Link>, review suggestions and handle scope requests.</>} actions={me?.role === "admin" && milestones && <label className="triage-owner">
                <span>Triage owner</span>
                <select value={milestones.triageOwnerId ?? ""} disabled={busy} onChange={e => void saveOwner(e.target.value)} title="Hears about tasks agents say fit no milestone or need a question answered">
                    <option value="">Nobody</option>{members.filter(m => !m.disabled && (milestones.eligibleMembers ?? []).includes(m.id)).map(m => <option key={m.id} value={m.id}>{personName(people, m.id)}</option>)}
                </select>
            </label>} />

        <div className="triage-tabs" role="tablist" aria-label="Triage queues">
            {([["unplaced", "Unplaced"], ["suggested", "Suggested by agents"], ["requests", "Waiting on approvers"]] as const).map(([id, label]) =>
                <button key={id} type="button" role="tab" aria-selected={tab === id} className={`triage-tab${tab === id ? " is-active" : ""}`} onClick={() => setParams({ show: id === "unplaced" ? null : id, from: null, group: null, all: null }, { history: "push" })}>
                    {label}{counts[id] !== undefined && <span className="tab-count">{counts[id]}</span>}
                </button>)}
            {loading && queue && <LoadingStatus label="Loading..." />}
        </div>

        {canEdit && tab !== "requests" && open.length > 0 && <div className="triage-compare">
            <button className="triage-group-toggle" type="button" aria-expanded={compare} onClick={() => setCompare(!compare)}>
                {compare ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Compare milestones
            </button>
            {compare && <>
                <p className="muted">Place tasks directly in unlocked planned milestones. Active milestones need a scope request.</p>
                <ol className="ms-list">
                    {open.map((m, index) => <li className="ms-row" key={m.id}>
                        <span className="ms-order">{index + 1}</span>
                        <div className="ms-main">
                            <Link className="ms-title" href={`/milestones?id=${m.id}`}><span className="ms-key">{m.key}</span>{m.title}</Link>
                            <div className="ms-meta"><MilestoneStatusPill status={m.status} /><LockedPill milestone={m} /></div>
                        </div>
                        <RowProgress progress={m.progress} target={m.target_date} range={targetRange} />
                    </li>)}
                </ol>
            </>}
        </div>}

        <div className="triage-filters" aria-label="Filters">
            {tab !== "requests" && <label className="triage-search"><Search size={14} aria-hidden="true" /><input type="search" placeholder="Filter by ID, title or reason" value={search} onChange={e => setParams({ q: e.target.value || null })} aria-label="Filter tasks" /></label>}
            <select aria-label="Board" value={boardId} onChange={e => setParams({ board: e.target.value || null, from: null })}><option value="">All boards</option>{boards.filter(b => !b.archived || b.id === boardId).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
            {tab !== "unplaced" && <select aria-label="Milestone" value={milestoneRef} onChange={e => setParams({ milestone: e.target.value || null, from: null })}><option value="">All milestones</option>{milestoneRef && !milestones?.data.some(m => m.key === milestoneRef) && <option value={milestoneRef}>{milestoneRef}</option>}{(milestones?.data ?? []).map(m => <option key={m.id} value={m.key}>{m.key} {m.title}</option>)}</select>}
            {tab !== "requests" && <div className="triage-grouping" role="group" aria-label="Group by">
                <span>Group by</span>
                {([["board", "Board"], ["suggestion", "Suggestion"], ["none", "None"]] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={grouping === id} onClick={() => setParams({ group: id === (tab === "suggested" ? "suggestion" : "board") ? null : id })}>{label}</button>)}
            </div>}
        </div>

        {queue?.partial && <p className="muted triage-note">{queue.coverage ?? "Only some boards are included."}</p>}
        {error && <p role="alert" className="triage-error">{error}</p>}

        {tab !== "requests" && <>
            {!queue && !error && <ListSkeleton rows={8} />}
            {queue && rows.length === 0 && <div className="triage-empty">{search ? <p>No task matches &ldquo;{search}&rdquo;. <button type="button" className="admin-link-button" onClick={() => setParams({ q: null })}>Clear the filter</button></p>
                : tab === "unplaced" ? <p>Every open top-level task has a milestone. New work shows up here until someone places it.</p>
                : <p>No suggestions are waiting. Agents add them with milestones.suggest when they find work without a milestone.</p>}</div>}
            {rows.length > 0 && canEdit && <label className="triage-select-all"><input type="checkbox" checked={allPicked && (whole || total <= shown)} ref={el => { if (el) el.indeterminate = chosen.length > 0 && !(allPicked && (whole || total <= shown)); }} disabled={busy || loading} onChange={e => chooseAll(e.target.checked)} />
                {search ? "Select every match" : `Select all ${collapsed.size ? visible.length : total}`}</label>}
            {rows.length > 0 && <div className="triage-list" ref={listRef} onKeyDown={onKey} aria-label={tab === "unplaced" ? "Unplaced tasks" : "Suggested placements"} aria-multiselectable="true" role="grid">
                {groups.map(group => {
                    const ids = group.rows.map(r => r.taskId), on = ids.filter(id => picked.has(id)).length, closed = collapsed.has(group.id);
                    const fits = group.rows.filter(r => r.suggestion?.kind === "fit");
                    return <div key={group.id} className="triage-group" role="rowgroup" aria-label={group.label}>
                        {grouping !== "none" && <div className={group.milestone ? "triage-group-head has-milestone" : "triage-group-head"} role="row"><div className="triage-cell" role="gridcell">
                            {canEdit && <input type="checkbox" aria-label={`Select every task in ${group.label}`} checked={on === ids.length} ref={el => { if (el) el.indeterminate = on > 0 && on < ids.length; }} onChange={e => choose(ids, e.target.checked)} />}
                            <button type="button" className="triage-group-toggle" aria-expanded={!closed} onClick={() => setCollapsed(c => { const next = new Set(c); if (next.has(group.id)) next.delete(group.id); else next.add(group.id); return next; })}>
                                {closed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                                {group.milestone ? <span className="ms-main">
                                    <span className="ms-title"><span className="sr-only">Suggested for </span><span className="ms-key">{group.milestone.key}</span>{group.milestone.title}</span>
                                    <span className="ms-meta"><MilestoneStatusPill status={group.milestone.status} /><LockedPill milestone={group.milestone} /></span>
                                </span> : <strong>{group.label}</strong>}
                                <span className="tab-count">{group.rows.length}</span>
                            </button>
                            {group.milestone && <RowProgress progress={group.milestone.progress} target={group.milestone.target_date} range={targetRange} />}
                            {canEdit && group.id.startsWith("fit:") && group.milestone?.status === "planned" && !group.milestone.locked_at && fits.length > 0 && <Button size="xs" variant="outline" disabled={busy} onClick={() => void resolve(fits, "accept")}><Check size={12} />Accept all {fits.length} for {group.milestone.key}</Button>}
                        </div></div>}
                        {!closed && group.rows.map(row => <TriageRow key={row.taskId} row={row} picked={picked.has(row.taskId)} focused={focus === row.taskId} canEdit={canEdit} busy={busy} people={people} planned={planned}
                            milestone={milestoneById(row.suggestion?.milestoneId ?? null)} current={milestoneById(row.currentMilestoneId)} showBoard={grouping !== "board"}
                            onPick={(event, on) => clickRow(row, event, on)} onFocus={() => setFocus(row.taskId)}
                            onAccept={() => void resolve([row], "accept", !!row.suggestion?.stale)} onDismiss={() => void resolve([row], "dismiss")} onPlace={id => void place([row], id)} />)}
                    </div>;
                })}
            </div>}
            {queue && !whole && (offset > 0 || total > offset + shown) && <div className="triage-pager"><Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setParams({ from: Math.max(0, offset - PAGE) || null })}>Previous</Button><span>{shown ? `${offset + 1} to ${offset + shown}` : "None"} of {total}</span><Button variant="outline" size="sm" disabled={total <= offset + shown} onClick={() => setParams({ from: offset + PAGE })}>Next</Button></div>}
            {rows.length > 0 && canEdit && <p className="triage-keys muted">Shift-click selects a range. Keys: <kbd>j</kbd>/<kbd>k</kbd> move, <kbd>x</kbd> select, <kbd>a</kbd> accept, <kbd>d</kbd> dismiss, <kbd>p</kbd> pick a milestone for the row, <kbd>Esc</kbd> clear.</p>}
        </>}

        {tab === "requests" && <>
            {queue && queue.requests.length === 0 && <div className="triage-empty"><p>No scope requests are waiting. Requests appear here when someone asks to make a milestone active, change its scope, or add work to an active one.</p></div>}
            {myVotes.length > 0 && <section className="triage-requests" aria-label="Needs your vote"><h2>Needs your vote <span className="tab-count">{myVotes.length}</span></h2>
                {myVotes.length > 1 && <label className="triage-request-all"><input type="checkbox" checked={chosenRequests.length === myVotes.length} ref={el => { if (el) el.indeterminate = chosenRequests.length > 0 && chosenRequests.length < myVotes.length; }} onChange={e => setPickedRequests(new Set(e.target.checked ? myVotes.map(r => r.id) : []))} />Select all {myVotes.length}</label>}
                {myVotes.map(r => <ScopeRequestCard key={r.id} selection={{ picked: pickedRequests.has(r.id), onPick: on => setPickedRequests(p => { const next = new Set(p); if (on) next.add(r.id); else next.delete(r.id); return next; }) }} request={r} milestone={milestoneById(r.milestone_id)} people={people} me={me} onChanged={async () => { await Promise.all([load(), loadMilestones()]); }} milestoneLabel />)}</section>}
            {othersWaiting.length > 0 && <section className="triage-requests" aria-label="Waiting on others"><h2>{myVotes.length ? "Waiting on others" : "Waiting on approvers"} <span className="tab-count">{othersWaiting.length}</span></h2>
                {othersWaiting.map(r => <ScopeRequestCard key={r.id} request={r} milestone={milestoneById(r.milestone_id)} people={people} me={me} onChanged={async () => { await Promise.all([load(), loadMilestones()]); }} milestoneLabel />)}</section>}
            {queue && (offset > 0 || total > offset + shown) && <div className="triage-pager"><Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setParams({ from: Math.max(0, offset - PAGE) || null })}>Previous</Button><span>{offset + 1} to {offset + shown} of {total}</span><Button variant="outline" size="sm" disabled={total <= offset + shown} onClick={() => setParams({ from: offset + PAGE })}>Next</Button></div>}
        </>}

        <div className="triage-dock">
        {(outcome || heldRows.length > 0) && <div className={`triage-outcome is-${outcome?.tone ?? "warn"}`} role="status">
            <div className="triage-outcome-body">
                {outcome && <ul>{outcome.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
                {heldRows.length > 0 && canEdit && <div className="triage-held">
                    <p>{heldRows.length === 1 ? `${heldRows[0].key} or its milestone` : `${heldRows.length} tasks or their milestones`} changed after the agent suggested {heldRows.length === 1 ? "this" : "them"}. {heldRows.length === 1 ? "It is" : "They are"} marked &ldquo;Changed since&rdquo; in the list. Check {heldRows.length === 1 ? "it still fits" : "they still fit"} before accepting.</p>
                    <Button size="sm" disabled={busy} onClick={() => void resolve(heldRows, "accept", true)}><Check size={14} />Accept {heldRows.length === 1 ? "it" : `all ${heldRows.length}`} anyway</Button>
                </div>}
            </div>
            <Button variant="ghost" size="icon-sm" aria-label="Close results" onClick={() => { setOutcome(null); setHeld(new Set()); }}><X size={14} /></Button>
        </div>}
        {tab === "requests" && chosenRequests.length > 0 && <div className="triage-actionbar" role="toolbar" aria-label={`${chosenRequests.length} requests selected`}>
            <span className="triage-actionbar-count"><strong>{chosenRequests.length}</strong> selected</span>
            {!declining ? <>
                <Button size="sm" disabled={busy || !approvable.length} onClick={() => void voteAll("approve")}><Check size={14} />Approve {approvable.length === chosenRequests.length && chosenRequests.length > 1 ? "all " : ""}{approvable.length}</Button>
                {approvable.length < chosenRequests.length && <small className="muted">{chosenRequests.length - approvable.length} {chosenRequests.length - approvable.length === 1 ? "waits" : "wait"} on a locked milestone.</small>}
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setDeclining(true)}>Turn down…</Button>
            </> : <form className="triage-decline" onSubmit={e => { e.preventDefault(); if (declineReason.trim()) void voteAll("decline"); }}>
                <input autoFocus aria-label="Why you are turning these down" placeholder="Why, so the requesters can act on it" value={declineReason} onChange={e => setDeclineReason(e.target.value)} maxLength={2000} />
                <Button size="sm" variant="outline" disabled={busy || !declineReason.trim()}>Turn down {chosenRequests.length}</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setDeclining(false)}>Cancel</Button>
            </form>}
            <Button size="sm" variant="ghost" onClick={() => setPickedRequests(new Set())}>Clear</Button>
        </div>}
        {canEdit && chosen.length > 0 && tab !== "requests" && <div className="triage-actionbar" role="toolbar" aria-label={`${chosen.length} selected`}>
            <span className="triage-actionbar-count"><strong>{chosen.length}</strong> selected</span>
            <label className="triage-actionbar-place"><span>Place in</span>
                <select ref={targetRef} value={target} disabled={busy} onChange={e => { setTarget(e.target.value); if (e.target.value) void place(chosen, e.target.value).then(() => setTarget("")); }} aria-label="Place the selected tasks in a planned milestone">
                    <option value="">Choose a milestone</option>{planned.map(m => <option key={m.id} value={m.id}>{m.key} {m.title}</option>)}
                </select>
            </label>
            {acceptable.length > 0 && <Button size="sm" disabled={busy} onClick={() => void resolve(acceptable, "accept")}><Check size={14} />Accept {acceptable.length === chosen.length ? "suggestions" : `${acceptable.length} suggestion${acceptable.length === 1 ? "" : "s"}`}</Button>}
            {dismissable.length > 0 && <Button size="sm" variant="outline" disabled={busy} onClick={() => void resolve(dismissable, "dismiss")}>Dismiss {dismissable.length === chosen.length ? "suggestions" : dismissable.length}</Button>}
            <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
            {planned.length === 0 && <small className="muted">No unlocked planned milestone to place on. Active milestones take work through a scope request.</small>}
        </div>}
        </div>
    </main>;
}

/** A task with, right under its title, what an agent suggested and why. */
function TriageRow({ row, picked, focused, canEdit, busy, people, planned, milestone, current, showBoard, onPick, onFocus, onAccept, onDismiss, onPlace }: {
    row: Row; picked: boolean; focused: boolean; canEdit: boolean; busy: boolean; people: People; planned: MilestoneRow[]; milestone?: MilestoneRow; current?: MilestoneRow; showBoard: boolean;
    onPick: (event: MouseEvent | KeyboardEvent, on?: boolean) => void; onFocus: () => void; onAccept: () => void; onDismiss: () => void; onPlace: (milestoneId: string) => void;
}) {
    const s = row.suggestion;
    const verdict = !s ? null : s.kind === "fit" ? (milestone ? <>suggests <Link href={`/milestones?id=${milestone.id}`} className="triage-target"><span className="ms-key">{milestone.key}</span> {milestone.title}</Link>{milestone.locked_at && " (locked)"}</> : "suggests a milestone that is now closed") : s.kind === "no_fit" ? "says it fits no milestone" : "asks a question first";
    const acceptable = s?.kind === "fit" && milestone?.status === "planned" && !milestone.locked_at;
    return <div className={`triage-row${picked ? " is-picked" : ""}${focused ? " is-focused" : ""}`} role="row" aria-selected={picked} tabIndex={focused ? 0 : -1} data-row={row.taskId} onFocus={onFocus}
        onClick={e => { if (canEdit && !(e.target as HTMLElement).closest("a,button,select,input,label")) onPick(e); }}><div className="triage-cell" role="gridcell">
        {canEdit && <input type="checkbox" className="triage-check" aria-label={`Select ${row.key}`} checked={picked} onClick={e => { e.stopPropagation(); onPick(e, !picked); }} onChange={() => {}} />}
        <Link className="task-key triage-key" href={`/tasks?boardId=${row.boardId}&taskId=${row.taskId}`}>{row.key}</Link>
        <div className="triage-body">
            <div className="triage-title">
                <span>{row.title}</span>
                {showBoard && <span className="triage-board">{row.boardName}</span>}
                {row.subtasks > 0 && <span className="triage-subtasks" title="Subtasks follow their parent's milestone"><CornerDownRight size={11} aria-hidden="true" />{row.subtasks} subtask{row.subtasks === 1 ? "" : "s"} come along</span>}
                {current && <span className="triage-board">Now in {current.key}</span>}
            </div>
            {s && <div className={`triage-suggestion is-${s.kind}${s.stale ? " is-stale" : ""}`}>
                <p><span className="triage-who">{actorName(people, s.actor)}</span> {verdict}{s.stale && <span className="change-stale" title="The task or its milestone changed after the agent suggested this">Changed since</span>}{s.at && <span className="muted"> {formatDate(s.at)}</span>}</p>
                {s.reason && <p className="triage-reason">{s.reason}</p>}
            </div>}
        </div>
        {canEdit && <div className="triage-row-actions">
            {acceptable && <Button size="xs" variant={s.stale ? "outline" : "default"} disabled={busy} onClick={onAccept} aria-label={`Accept${s.stale ? " anyway" : ""}: place ${row.key} in ${milestone?.key}`}><Check size={12} />Accept{s.stale && " anyway"}</Button>}
            {s && <Button size="xs" variant="ghost" disabled={busy} onClick={onDismiss} aria-label={`Dismiss the suggestion for ${row.key}`}>Dismiss</Button>}
            <select className="triage-quick-place" aria-label={`Place ${row.key} in a milestone`} value="" disabled={busy || planned.length === 0} onChange={e => { if (e.target.value) onPlace(e.target.value); }}>
                <option value="">{row.currentMilestoneId ? "Move to" : "Place in"}</option>{planned.filter(m => m.id !== row.currentMilestoneId).map(m => <option key={m.id} value={m.id}>{m.key} {m.title}</option>)}
            </select>
        </div>}
    </div></div>;
}
