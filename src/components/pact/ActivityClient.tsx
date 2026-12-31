"use client";
import { PageHeader } from "./PageHeader";
import { ActivitySkeleton, LoadingStatus } from "./Loading";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChevronDown, Radio, RefreshCw, Search, Users, X } from "lucide-react";
import type { Board } from "@/modules/tasks/service";
import type { FeedEvent } from "@/modules/tasks/feed";
import { api } from "./api";
import { useWorkspace } from "./workspace-data";
import { paramFlag, paramOne, useViewParams } from "@/lib/view-params";
import { Avatar, personName } from "./Avatar";
import { clockTime, dayLabel, relativeTime } from "@/lib/log-time";
import { reviewStatement, type ReviewRecord } from "@/lib/review-statement";

type Member = { id: string; email: string; handle: string | null; displayName?: string | null; avatar?: string | null; disabled: boolean };
type AgentRow = { id: string; handle: string; name: string; disabled: boolean };
type Page = { data: FeedEvent[]; hasMore: boolean; cursor: number; oldest: number | null };
type Actor = { label: string; kind: "agent" | "person" | "key" | "service"; via?: string; person: Member | (AgentRow & { kind: "agent" }) };
const operationLabels: Record<string, string> = { "tasks.comment": "Comment", "tasks.create": "Created task", "tasks.update": "Updated task", "tasks.schema-backfill": "Schema backfill", "views.save": "Saved view", "boards.configure": "Configured board", "boards.create": "Created board", "agents.save": "Saved agent", "pocs.update": "Edited POC details", "tasks.link_external": "Linked a pull request", "tasks.unlink_external": "Removed a pull request link", "decision.objected": "Objection to a decision this task waits on", "milestone.released": "Sent it back to Triage", "milestone.suggestion_dismissed": "Dismissed a milestone suggestion", "context.queue_task": "Updated from a decision" };
/** An operation without wording of its own still reads as words, never as its internal name. */
const plainOperation = (operation: string) => { const words = operation.replace(/[._-]+/g, " ").trim(); return words.charAt(0).toUpperCase() + words.slice(1); };
const noBoards: Board[] = [];
const filters = [["all", "Everything"], ["agents", "Agents only"], ["comments", "Comments only"]] as const;
/** Consecutive entries by one actor read as one block until this much quiet time passes between them. */
const GROUP_GAP_MS = 30 * 60 * 1000;

/** Resolve an audit actor string to a readable name using members and agents. */
function describeActor(actor: string, members: Member[], agents: AgentRow[]): Actor {
    if (actor.startsWith("agent:")) { const agent = agents.find(a => a.id === actor.slice(6)) ?? { id: actor.slice(6), handle: "", name: "Agent (removed)", disabled: true }; return { label: agent.handle ? `@${agent.handle}` : "Agent (removed)", kind: "agent", person: { ...agent, kind: "agent" } }; }
    const memberId = actor.startsWith("user:") ? actor.slice(5) : actor.startsWith("key:") ? actor.slice(actor.lastIndexOf(":") + 1) : "";
    const member = members.find(m => m.id === memberId) ?? { id: memberId, email: "", handle: null, displayName: "Member (removed)", disabled: true };
    if (actor.startsWith("key:")) return { label: personName(member), kind: "key", via: "through an API key", person: member };
    if (actor.startsWith("user:")) return { label: personName(member), kind: "person", person: member };
    return { label: actor === "service:github-links" ? "GitHub sync" : actor, kind: "service", person: member };
}
function assigneeLabel(value: unknown, members: Member[], agents: AgentRow[]): string {
    if (typeof value !== "string" || !value) return "nobody";
    const agent = agents.find(a => a.id === value); if (agent) return `@${agent.handle}`;
    const member = members.find(m => m.id === value); return member ? personName(member) : value;
}
/** Human-readable summary of one feed event, including the comment text and any handoff. */
export function summarize(event: FeedEvent, board: Board | undefined, members: Member[], agents: AgentRow[], teams: { id: string; name: string }[] = []): { headline: string; body?: string; handoff?: string } {
    const data = (event.data ?? {}) as { before?: Record<string, unknown> | null; after?: Record<string, unknown> | null; reason?: string | null; mentions?: string[]; blockersRemoved?: boolean; review?: ReviewRecord; reviewNote?: string; blockedBy?: { before: { key: string }[]; after: { key: string }[] } };
    const offerName = (id: string) => id.startsWith("team:") ? "the " + (teams.find(t => "team:" + t.id === id)?.name ?? "former") + " team" : assigneeLabel(id, members, agents);
    const offer = Array.isArray(data.after?.availableTo) ? data.after.availableTo.map(offerName).join(", ") : "";
    // What a task waits on moved: name the tasks added and removed rather than repeating the whole set.
    const waits = (() => { if (!data.blockedBy) return []; const before = data.blockedBy.before.map(b => b.key), after = data.blockedBy.after.map(b => b.key); const added = after.filter(k => !before.includes(k)), removed = before.filter(k => !after.includes(k)); return [...(added.length ? [`blocked by ${added.join(", ")}`] : []), ...(removed.length ? [`no longer blocked by ${removed.join(", ")}`] : [])]; })();
    if (event.operation === "tasks.comment") {
        const after = data.after as { body?: string; deleted?: boolean } | null;
        return { headline: data.before ? (after?.deleted ? "Removed a comment" : "Edited a comment") : "Commented", body: after?.body };
    }
    if (event.operation === "tasks.update" && data.before && data.after) {
        const changes: string[] = [];
        if (JSON.stringify(data.before.availableTo ?? []) !== JSON.stringify(data.after.availableTo ?? [])) changes.push(offer ? "available to " + offer : "offer cleared");
        if (data.before.assigneeId !== data.after.assigneeId) changes.push(`assigned to ${assigneeLabel(data.after.assigneeId, members, agents)}`);
        if (data.before.statusId !== data.after.statusId) { const label = (id: unknown) => board?.definition.statuses.find(s => s.id === id)?.label ?? String(id); changes.push(`status ${label(data.before.statusId)} to ${label(data.after.statusId)}`); }
        if (data.before.title !== data.after.title) changes.push("renamed");
        if (data.before.description !== data.after.description) changes.push("description changed");
        changes.push(...waits);
        const handoff = data.before.assigneeId !== data.after.assigneeId ? `Handoff from ${assigneeLabel(data.before.assigneeId, members, agents)} to ${assigneeLabel(data.after.assigneeId, members, agents)}` : undefined;
        // The reason is its own comment entry, so the decision shows only who decided and where the task went.
        if (data.review) return { headline: `${reviewStatement(data.review, offerName)}${changes.length ? `: ${changes.join(", ")}` : ""}`, handoff };
        return { headline: data.blockersRemoved ? `All blockers cleared: ${changes.join(", ")}` : changes.length ? `Updated: ${changes.join(", ")}` : "Updated task fields", handoff };
    }
    if (event.operation === "tasks.attach" || event.operation === "tasks.detach") {
        const file = (event.data ?? {}) as { attachment?: { name?: string }; reason?: string | null };
        const name = file.attachment?.name ? `: ${file.attachment.name}` : "";
        return event.operation === "tasks.attach" ? { headline: `Attached a file${name}` } : { headline: `Removed a file${name}`, body: file.reason ?? undefined };
    }
    if (event.operation === "tasks.create") return { headline: `Created task${offer ? ", available to " + offer : ""}${data.after?.assigneeId ? `, assigned to ${assigneeLabel(data.after.assigneeId, members, agents)}` : ""}${waits.length ? `, ${waits.join(", ")}` : ""}` };
    if (event.operation === "milestone.placed") return { headline: data.after?.milestoneId ? "Added it to a milestone" : "Took it out of its milestone" };
    return { headline: operationLabels[event.operation] ?? plainOperation(event.operation) };
}

/** The member or agent behind an actor string, whichever of them wrote the event. */
const actorIdentity = (actor: string) => actor.startsWith("agent:") ? actor.slice(6) : actor.startsWith("user:") || actor.startsWith("key:") ? actor.slice(actor.lastIndexOf(":") + 1) : "";

export function ActivityClient() {
    // Board, feed filter, the people selected, task search and the live toggle stay in the address, so this view is shareable.
    const [params, setParams] = useViewParams();
    const [events, setEvents] = useState<FeedEvent[]>([]), [newest, setNewest] = useState(0), [oldest, setOldest] = useState<number | null>(null), [hasMore, setHasMore] = useState(false);
    const [error, setError] = useState(""), [loading, setLoading] = useState(false);
    const workspace = useWorkspace(), members = workspace.members, agents = workspace.allAgents, boards = workspace.boards ?? noBoards;
    const boardId = boards.find(b => b.id === params.get("boardId"))?.id ?? boards.find(b => !b.archived)?.id ?? boards[0]?.id ?? "", search = params.get("task") ?? "", live = paramFlag(params, "live");
    const who = params.get("who") ?? "";
    const people = useMemo(() => who.split(",").filter(Boolean), [who]);
    const filter = paramOne(params, "show", filters.map(([id]) => id) as (typeof filters)[number][0][], "all");
    const setFilter = (value: (typeof filters)[number][0]) => setParams({ show: value === "all" ? null : value });
    const setPeople = (value: string[]) => setParams({ who: value.join(",") || null });
    const setLive = (value: boolean) => setParams({ live: value });
    const source = useRef<EventSource | null>(null);
    const board = boards.find(b => b.id === boardId);
    // Typing stays instant in the address bar; the feed is only re-read once the reader pauses.
    const [settled, setSettled] = useState(search);
    useEffect(() => { const timer = setTimeout(() => setSettled(search), 300); return () => clearTimeout(timer); }, [search]);
    useEffect(() => { if (boardId) setParams({ boardId }); }, [boardId, setParams]);
    // Newest first, and filtered in the database: the reader opens on what just happened, and searching a
    // task key reaches the whole board rather than only the page already on screen.
    const query = useCallback((before?: number) => ({ boardId, after: 0, ...(before ? { before } : {}), latest: true, agentsOnly: filter === "agents", operations: filter === "comments" ? ["tasks.comment"] : undefined, people: people.length ? people : undefined, search: settled.trim() || undefined, limit: 100 }), [boardId, filter, people, settled]);
    const requestId = useRef(0);
    const load = useCallback(async (before?: number) => {
        if (!boardId) return; setLoading(true); setError("");
        const generation = ++requestId.current;
        try {
            const page = await api<Page>("tasks.events", query(before));
            if (generation !== requestId.current) return;
            setEvents(current => before ? [...current, ...page.data] : page.data);
            if (!before) setNewest(page.cursor);
            setOldest(page.oldest);
            setHasMore(page.hasMore);
        }
        catch (e) { if (generation === requestId.current) setError(e instanceof Error ? e.message : "Activity could not be loaded"); } finally { if (generation === requestId.current) setLoading(false); }
    }, [boardId, query]);
    useEffect(() => { setEvents([]); setHasMore(false); void load(); return () => { requestId.current++; }; }, [load]);
    useEffect(() => {
        source.current?.close(); source.current = null;
        if (!live || !boardId) return;
        const params = new URLSearchParams({ boardId, after: String(newest), agentsOnly: String(filter === "agents") });
        const stream = new EventSource(`/api/pact/events?${params}`); source.current = stream;
        stream.addEventListener("tasks.event", message => {
            const item = JSON.parse((message as MessageEvent).data) as FeedEvent;
            // The stream carries the whole board, so the filters it cannot express are applied to each arrival here.
            if (filter === "comments" && item.operation !== "tasks.comment") return;
            if (people.length && !people.includes(actorIdentity(item.actor))) return;
            const needle = search.trim().toUpperCase();
            if (needle && !`${item.task_key ?? ""} ${item.task_title ?? ""}`.toUpperCase().includes(needle)) return;
            setEvents(current => current.some(e => e.id === item.id) ? current : [item, ...current]);
            setNewest(item.seq);
        });
        stream.addEventListener("ready", () => setError(""));
        stream.addEventListener("resync", () => { stream.close(); setLive(false); void load(); });
        // Native EventSource resumes with Last-Event-ID after transient failure or normal expiry.
        stream.onerror = event => {
            if (event instanceof MessageEvent) {
                try {
                    const error = JSON.parse(event.data);
                    if (["UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND"].includes(error.code)) {
                        stream.close(); setLive(false); setError("Live access ended. Sign in or refresh to continue."); return;
                    }
                } catch { /* transport error */ }
            }
            if (stream.readyState === EventSource.CLOSED) {
                setLive(false); setError("Live feed unavailable. Retry live updates."); return;
            }
            setError("Live updates disconnected; reconnecting automatically.");
        };
        return () => stream.close();
        // The cursor at the moment live mode starts is the resume point; later cursor changes come from the stream itself.
    }, [live, boardId, filter, people, search]);

    // One avatar per run of entries by the same actor, under one heading per day, so the page reads as a log
    // rather than as the same name and face repeated down a column.
    const days = useMemo(() => {
        const out: { label: string; groups: { key: string; actor: string; who: Actor; events: FeedEvent[] }[] }[] = [];
        for (const event of events) {
            const label = dayLabel(event.created_at);
            if (out.at(-1)?.label !== label) out.push({ label, groups: [] });
            const day = out[out.length - 1];
            const run = day.groups.at(-1);
            const gap = run ? new Date(run.events[run.events.length - 1].created_at).getTime() - new Date(event.created_at).getTime() : Infinity;
            if (run && run.actor === event.actor && gap < GROUP_GAP_MS) run.events.push(event);
            else day.groups.push({ key: event.id, actor: event.actor, who: describeActor(event.actor, members, agents), events: [event] });
        }
        return out;
    }, [events, members, agents]);
    const actorIds = useMemo(() => new Set(events.map(e => actorIdentity(e.actor)).filter(Boolean)), [events]);
    const agentCount = useMemo(() => new Set(events.filter(e => e.actor.startsWith("agent:")).map(e => e.actor)).size, [events]);
    // Whoever is in the feed on screen sorts to the top of the list, so the useful names are not buried.
    const selectable = useMemo(() => [
        ...members.filter(m => !m.disabled || people.includes(m.id)).map(m => ({ id: m.id, person: m as Member & { kind?: string }, name: personName(m), agent: false })),
        ...agents.filter(a => !a.disabled || people.includes(a.id)).map(a => ({ id: a.id, person: { ...a, kind: "agent" as const }, name: `@${a.handle}`, agent: true })),
    ].sort((a, b) => Number(actorIds.has(b.id)) - Number(actorIds.has(a.id)) || a.name.localeCompare(b.name)), [members, agents, people, actorIds]);
    const togglePerson = (id: string, on: boolean) => setPeople(on ? [...people, id] : people.filter(v => v !== id));
    const chips = [
        ...people.map(id => ({ key: id, label: selectable.find(p => p.id === id)?.name ?? "Former member", clear: () => togglePerson(id, false) })),
        ...(filter === "all" ? [] : [{ key: "show", label: filters.find(([id]) => id === filter)![1], clear: () => setFilter("all") }]),
        ...(search.trim() ? [{ key: "task", label: `Task: ${search.trim()}`, clear: () => setParams({ task: null }) }] : []),
    ];

    return <main className="pact-page activity-page board-page">
        <PageHeader title="Activity" lede="Every comment, handoff and edit on a board, newest first, including everything agents do through MCP. Open a task to reply in its thread." />
        <p role="alert">{error || workspace.error}</p>
        <section className="board-tools" aria-label="Activity filters">
            <div className="board-toolbar-row">
                <label className="board-search"><Search size={14} aria-hidden="true" /><input type="search" aria-label="Filter by task key or title" placeholder="Task key or title" value={search} onChange={e => setParams({ task: e.target.value })} /></label>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="outline" className={people.length ? "is-active" : undefined}><Users size={14} />People{people.length ? <span className="filter-count">{people.length}</span> : null}<ChevronDown size={14} className="opacity-60" /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent className="min-w-64">
                        <DropdownMenuLabel>Done by</DropdownMenuLabel>
                        {selectable.map(p => <DropdownMenuCheckboxItem key={p.id} checked={people.includes(p.id)} onSelect={e => e.preventDefault()} onCheckedChange={on => togglePerson(p.id, on)}><Avatar person={p.person} size={20} />{p.name}{p.agent && <span className="muted"> agent</span>}</DropdownMenuCheckboxItem>)}
                        {people.length > 0 && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setPeople([])}><X size={14} />Clear people</DropdownMenuItem></>}
                    </DropdownMenuContent>
                </DropdownMenu>
                {boards.length > 1 && <Select value={boardId} onValueChange={v => setParams({ boardId: v })}><SelectTrigger aria-label="Board" size="sm"><SelectValue placeholder="Board" /></SelectTrigger><SelectContent>{boards.map(b => <SelectItem key={b.id} value={b.id}>{b.name}{b.archived ? " (archived)" : ""}</SelectItem>)}</SelectContent></Select>}
                <Select value={filter} onValueChange={v => setFilter(v as typeof filter)}><SelectTrigger aria-label="Show" size="sm"><SelectValue /></SelectTrigger><SelectContent>{filters.map(([id, label]) => <SelectItem key={id} value={id}>{label}</SelectItem>)}</SelectContent></Select>
                <span className="board-toolbar-spacer" />
                <Button variant="outline" size="sm" aria-pressed={live} className={live ? "is-active" : undefined} onClick={() => setLive(!live)}><Radio size={14} />{live ? "Live" : "Live off"}</Button>
                <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} aria-label="Refresh" title="Refresh"><RefreshCw size={14} /></Button>
            </div>
            {chips.length > 0 && <div className="filter-chips">{chips.map(chip => <span key={chip.key} className="filter-chip">{chip.label}<button type="button" aria-label={`Clear ${chip.label}`} onClick={chip.clear}><X size={12} /></button></span>)}</div>}
        </section>
        <p className="activity-count" role="status">{events.length} {events.length === 1 ? "entry" : "entries"}{agentCount ? `, ${agentCount} agent${agentCount === 1 ? "" : "s"}` : ""}<small title="Agents resume from this number">Feed position {newest}</small></p>
        {days.map(day => <section key={day.label} className="activity-day-block">
            <h2 className="activity-day">{day.label}</h2>
            <ol className="activity-feed" aria-label={`Activity on ${day.label}`}>
                {day.groups.map(group => <li key={group.key} className={`activity-group is-${group.who.kind}`}>
                    <Avatar person={group.who.person} size={30} className="activity-avatar" />
                    <div className="activity-stack">
                        <p className="activity-who"><span className={`actor-badge actor-${group.who.kind}`}>{group.who.label}</span>{group.who.via && <span className="activity-via">{group.who.via}</span>}<time dateTime={group.events[0].created_at} title={new Date(group.events[0].created_at).toLocaleString()}>{relativeTime(group.events[0].created_at)}</time></p>
                        {group.events.map(event => { const summary = summarize(event, board, members, agents, workspace.teams); return <div key={event.id} className="activity-entry">
                            <time className="activity-stamp" dateTime={event.created_at} title={new Date(event.created_at).toLocaleString()}>{clockTime(event.created_at)}</time>
                            <div className="activity-body">
                                <p><strong>{summary.headline}</strong>{event.task_id && event.task_key && <> on <Link href={`/tasks?boardId=${event.board_id}&taskId=${event.task_id}`}>{event.task_key}: {event.task_title ?? ""}</Link></>}</p>
                                {summary.handoff && <p className="activity-handoff">{summary.handoff}</p>}
                                {summary.body && <blockquote>{summary.body}</blockquote>}
                            </div>
                        </div>; })}
                    </div>
                </li>)}
            </ol>
        </section>)}
        {loading&&events.length>0&&<LoadingStatus label="Loading activity..."/>}
        {(loading||!workspace.boards&&!workspace.error)&&!events.length&&!error&&<ActivitySkeleton/>}
        {workspace.boards&&!boardId&&!error&&<p>No board yet.</p>}
        {!loading && boardId && !error && !events.length && <p className="muted">{chips.length ? "No activity matches these filters yet." : "Nothing has happened on this board yet."}</p>}
        {hasMore && <Button variant="outline" onClick={() => void load(oldest ?? undefined)} disabled={loading}>Load older</Button>}
    </main>;
}
