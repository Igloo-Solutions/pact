"use client";
import { myWorkHref } from "@/lib/task-query";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ListSkeleton } from "./Loading";
import Link from "next/link";
import { Activity, ArrowUpRight, Bell, BookOpen, Boxes, FileText, ListTodo, Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Avatar } from "./Avatar";
import { latestVote, type Proposal } from "./people";
import { currentObjections, needsDecision } from "@/modules/context/actionability";
import { api } from "./api";
import { useWorkspace } from "./workspace-data";
import { summarize } from "./ActivityClient";
import { classificationHint, classificationLabel, formatDate, operationLabel, proposalStateLabel } from "@/lib/labels";
import { excerptFromMarkdown } from "@/lib/markdown-text";
import { optionSwatches, prioritySwatch, statusSwatch } from "@/lib/board-colors";
import type { OverviewPage, OverviewTask } from "@/modules/overview";
import type { FeedEvent } from "@/modules/tasks/feed";
import { useNotifications } from "./NotificationProvider";
import { notificationHref as noticeHref } from "@/modules/notifications/contracts";

type Doc = { excerpt?: string; id: string; title: string; category: string | null; revision: number; selected_revision: number | null; classification: string | null; pending_review: number; revision_created_at?: string | null; body?: string | null };
type Source = { id: string; title: string; created_at: string; provenance: { originPath: string }; documents: { recordId: string; title: string }[] };
type Decision = Proposal & { created_at: string };
type Poc = { id: string; title: string; revision?: number; updated_at: string };

function relativeTime(iso: string): string {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
    return formatDate(iso);
}
const today = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };

/** Each panel loads on its own, so one missing permission never blanks the dashboard. */
function useLoad<T>(load: () => Promise<T>, deps: unknown[]): { data?: T; error?: string } {
    const [state, setState] = useState<{ data?: T; error?: string }>({});
    useEffect(() => {
        let active = true;
        setState({});
        load().then(data => { if (active) setState({ data }); }).catch(e => { if (active) setState({ error: e instanceof Error ? e.message : "Could not load" }); });
        return () => { active = false; };
    }, deps);
    return state;
}

function Panel({ title, icon, href, linkLabel, children, order }: { title: string; icon: ReactNode; href: string; linkLabel: string; children: ReactNode; order: number }) {
    return <section className="dash-panel" aria-label={title} style={{ "--order": order } as CSSProperties}>
        <header><h2>{icon}{title}</h2><Link href={href} aria-label={linkLabel}>{linkLabel}<ArrowUpRight size={14} /></Link></header>
        <div className="dash-panel-body">{children}</div>
    </section>;
}
function State({ loading, error, empty, children }: { loading: boolean; error?: string; empty?: string | false; children: ReactNode }) {
    if (error) return <p className="dash-note" role="status">{error === "Editor role required" || /grant|FORBIDDEN|required/i.test(error) ? "You do not have access to this area." : error}</p>;
    if (loading) return <ListSkeleton rows={3} />;
    if (empty) return <p className="dash-note">{empty}</p>;
    return <>{children}</>;
}

export function ProjectOverview() {
    const [salutation, setSalutation] = useState("Welcome");
    useEffect(() => { setSalutation(greeting()); }, []);
    const { me, boards, members, allAgents, teams, error: boardsError } = useWorkspace();
    const activeBoards = boards?.filter(b => !b.archived) ?? [];
    const board = activeBoards[0];
    const multiple = activeBoards.length > 1;
    // Read again only when the set of boards changes, not each time the workspace refreshes its lists.
    const boardsKey = boards ? activeBoards.map(b => `${b.id}:${b.schema_version}`).join(",") : undefined;
    const work = useLoad(async () => {
        if (!boards) return undefined;
        const results = await api<OverviewPage[]>("tasks.overview", { boardIds: activeBoards.map(b => b.id) });
        const byBoard = new Map(results.map(row => [row.boardId, row]));
        const pages = activeBoards.flatMap(source => {
            const page = byBoard.get(source.id);
            if (!page) return [];
            const ranked = (task: OverviewTask) => ({ task, source, rank: source.definition.priorities.findIndex(p => p.id === task.data.priorityId) });
            return [{ source, assigned: page.assigned.map(ranked), offered: page.offered.map(ranked), counts: page.counts }];
        });
        if (activeBoards.length && !pages.length) throw new Error("Could not load work from any board.");
        const merge = (field: "assigned" | "offered", limit: number) => pages.flatMap(page => page[field])
            .sort((a, b) => (a.task.data.dueDate ?? "9999").localeCompare(b.task.data.dueDate ?? "9999")
                || b.rank - a.rank || a.task.task_key.localeCompare(b.task.task_key, undefined, { numeric: true })).slice(0, limit);
        const counts = pages.reduce((sum, { counts }) => ({
            open: sum.open + counts.open, overdue: sum.overdue + counts.overdue, available: sum.available + counts.available,
        }), { open: 0, overdue: 0, available: 0 });
        return { pages, counts, mine: merge("assigned", 8), offered: merge("offered", 4), partial: pages.length < activeBoards.length };
    }, [boardsKey]);
    const events = useLoad(async () => board ? (await api<{ data: FeedEvent[] }>("tasks.events", { boardId: board.id, latest: true, limit: 8 })).data : [], [board?.id]);
    const notificationState = useNotifications();
    const notices = notificationState.page?.data;
    const [noticeError, setNoticeError] = useState("");
    const docs = useLoad(() => api<Doc[]>("context.read", { area: "records", summary: true, excerptLength: 800, sort: "recent", limit: 6 }), []);
    const totals = useLoad(() => api<{ documents: number; categories: number; decisions: number; awaiting: number; triage?: number }>("context.totals"), []);
    const sources = useLoad(() => api<Source[]>("context.read", { area: "sources", summary: true, excerptLength: 100, limit: 5 }), []);
    const review = useLoad(async () => {
        const [recent, awaiting] = await Promise.all([
            api<Decision[]>("context.read", { area: "review", summary: true, limit: 6 }),
            api<Decision[]>("context.read", { area: "review", summary: true, awaiting: me.id, limit: 6 }),
        ]);
        return [...new Map([...awaiting, ...recent].map(item => [item.id, item])).values()].slice(0, 6);
    }, [me.id]);
    const pocs = useLoad(async () => (await api<{ data: Poc[] }>("pocs.list", {})).data, []);

    const taskHref = (id?: string | null) => myWorkHref(board?.id, id);
    const { mine = [], offered = [], counts, pages = [] } = work.data ?? {};
    const overdue = counts?.overdue ?? 0;
    const more = (available: boolean) => pages.map(({ source, counts }) => {
        const rows = available ? offered : mine;
        const remaining = (available ? counts.available : counts.open) - rows.filter(row => row.source.id === source.id).length;
        return remaining > 0 && <p key={source.id} className="dash-more"><Link href={available ? `/tasks?boardId=${source.id}&view=available` : myWorkHref(source.id)}>
            {remaining} more {available ? "available " : ""}on {source.name}
        </Link></p>;
    });
    const unread = notificationState.page?.unread ?? 0;
    const name = me.displayName?.trim() || me.email.split("@")[0]?.split(".")[0] || "";
    const categoryCount = totals.data?.categories ?? 0;
    // A decision this reader has to make comes first on the dashboard, because nobody else can move it.
    const myDecision = (d: Decision) => needsDecision(d, me.id);
    // Once you have agreed you have done your part, so the decision leaves your dashboard and waits with
    // the people it is still waiting on. A reworded decision comes back, because rewording voids your vote.
    const agreedByMe = (d: Decision) => d.approvers.includes(me.id) && latestVote(d, me.id)?.decision === "approve";
    const decisions = (review.data ?? []).filter(d => !agreedByMe(d) && !currentObjections(d).length).sort((a, b) => Number(myDecision(b)) - Number(myDecision(a)));
    const myDecisions = totals.data?.awaiting ?? 0, toTriage = totals.data?.triage ?? 0;
    const stat = (value: number | string | undefined, label: string, href: string, alert = false, late = false) => <Link href={href} className={`dash-stat${alert ? late ? " is-late" : " is-alert" : ""}`}><strong>{value ?? "–"}</strong><span>{label}</span></Link>;

    return <main className="pact-page overview-page dash-page" data-ready={boards || boardsError ? "true" : undefined}>
        <header className="dash-header"><div><h1>{salutation}{name ? `, ${name.charAt(0).toUpperCase()}${name.slice(1)}` : ""}</h1></div>
            <div className="dash-stats count-strip">{stat(counts?.open, "Open tasks for you", myWorkHref(pages.find(p => p.counts.open)?.source.id ?? board?.id))}{stat(counts?.overdue, "Overdue", board ? `/tasks?boardId=${pages.find(p => p.counts.overdue)?.source.id ?? board.id}&view=overdue&assignee=${encodeURIComponent(me.id)}` : "/tasks", overdue > 0, true)}{stat(totals.data?.decisions, "Decisions to make", "/decisions", (totals.data?.decisions ?? 0) > 0)}{stat(totals.data?.awaiting, "Waiting on you", "/decisions?mine=1", myDecisions > 0)}{stat(totals.data?.documents, "Wiki documents", "/knowledge")}{stat(notificationState.page?.unread, "Unread updates", "/notifications", unread > 0)}</div>
        </header>
        <div className="dash-grid"><div className="dash-column">
            <Panel title="My tasks" icon={<ListTodo size={16} />} href="/tasks" linkLabel="Open board" order={1}>
                {work.data?.partial && <p role="status">Some boards could not load. Counts and tasks cover the boards that responded.</p>}
                <State loading={(!boards || !work.data) && !work.error && !boardsError} error={work.error ?? (boardsError || undefined)} empty={mine.length === 0 && "Nothing is assigned to you right now."}>
                    <ol className="dash-list dash-tasks">{mine.map(({ task: t, source }) => { const { priorities, statuses } = source.definition, status = statuses.find(s => s.id === t.data.statusId), sw = optionSwatches("status", statuses)[t.data.statusId ?? ""] ?? statusSwatch(status?.category), pw = optionSwatches("priority", priorities)[t.data.priorityId ?? ""] ?? prioritySwatch(t.data.priorityId ?? ""), late = !!t.data.dueDate && t.data.dueDate < today(source.timezone); return <li key={t.id}><Link href={myWorkHref(source.id, t.id)}><strong>{t.data.title}</strong><span className="dash-key">{t.task_key}{multiple && <span>{source.name}</span>}</span></Link><span className="dash-pill" style={{ background: sw.bg, color: sw.fg }}>{status?.label ?? t.data.statusId}</span><span className="dash-pill" style={{ background: pw.bg, color: pw.fg }}>{priorities.find(p => p.id === t.data.priorityId)?.label ?? t.data.priorityId}</span><span className={`dash-when${late ? " is-late" : ""}`}>{t.data.dueDate ? `${late ? "Was due " : "Due "}${formatDate(t.data.dueDate)}` : "No due date"}</span></li>; })}</ol>
                    {more(false)}
                </State>
                {!!offered.length && <>
                    <h3 className="dash-subhead">Available to you{counts ? ` (${counts.available})` : ""}</h3>
                    <ol className="dash-list dash-tasks">{offered.map(({ task: t, source }) => <li key={t.id}><Link href={myWorkHref(source.id, t.id)}><strong>{t.data.title}</strong><span className="dash-key">{t.task_key}{multiple && <span>{source.name}</span>}</span></Link><span className="dash-when">{t.data.dueDate ? `Due ${formatDate(t.data.dueDate)}` : "No due date"}</span></li>)}</ol>
                    {more(true)}
                </>}
            </Panel>
            <Panel title="Latest activity" icon={<Activity size={16} />} href="/activity" linkLabel="All activity" order={4}>
                <State loading={(!boards || !events.data) && !events.error && !boardsError} error={events.error ?? (boardsError || undefined)} empty={events.data?.length === 0 && "No activity yet."}>
                    <ol className="dash-list dash-activity">{(events.data ?? []).map(event => { const agents = allAgents; const s = summarize(event, board, members, agents, teams); const id = event.actor.split(":")[1]; const person = event.actor.startsWith("agent:") ? agents.find(a => a.id === id) : members.find(m => m.id === (event.actor.startsWith("key:") ? event.actor.split(":")[2] : id)); const label = person ? ("name" in person ? person.name : person.displayName?.trim() || (person.handle ? `@${person.handle}` : person.email)) : "Someone"; return <li key={event.id}><Avatar person={person ? ("name" in person ? { email: person.handle, displayName: person.name } : person) : { email: "?" }} size={24} /><div><p><strong>{label}</strong> {s.headline.charAt(0).toLowerCase()}{s.headline.slice(1)}{s.handoff && !/assigned to/.test(s.headline) ? `. ${s.handoff}` : ""}</p>{event.task_id && event.task_key && <Link href={taskHref(event.task_id)}>{event.task_key} {event.task_title ?? ""}</Link>}</div><time dateTime={event.created_at}>{relativeTime(event.created_at)}</time></li>; })}</ol>
                </State>
            </Panel>
            <Panel title="Latest sources" icon={<FileText size={16} />} href="/sources" linkLabel="All sources" order={6}>
                <State loading={!sources.data && !sources.error} error={sources.error} empty={sources.data?.length === 0 && "Nothing has been captured yet."}>
                    <ol className="dash-list dash-sources">{(sources.data ?? []).map(s => <li key={s.id}><div><Link href={`/sources?id=${s.id}`}><strong>{s.title}</strong></Link><p>{s.documents.length ? `Informs ${s.documents.map(d => d.title).join(", ")}` : "Source only"}</p></div><time dateTime={s.created_at}>{relativeTime(s.created_at)}</time></li>)}</ol>
                </State>
            </Panel>
            </div><div className="dash-column">
            <Panel title="Decisions" icon={<Scale size={16} />} href="/decisions" linkLabel="All decisions" order={2}>
                <State loading={!review.data && !review.error} error={review.error} empty={decisions.length === 0 && (review.data?.length ? "You have agreed to everything waiting on you. The rest sits with the other deciders." : "Nothing is waiting to be decided.")}>
                    <ol className="dash-list">{decisions.slice(0, 6).map(p => <li key={p.id}><Link href={`/decisions?id=${p.id}`}><strong>{p.title}</strong></Link><Badge variant={myDecision(p) ? "default" : "outline"}>{myDecision(p) ? "Waiting on you" : proposalStateLabel(p.state)}</Badge><time dateTime={p.created_at}>{relativeTime(p.created_at)}</time></li>)}</ol>
                    {(myDecisions > 0 || toTriage > 0 || (totals.data?.decisions ?? 0) > 6) && <p className="dash-more">
                        {toTriage > 0 && <Link href="/decisions?state=draft">{toTriage} {toTriage === 1 ? "draft needs" : "drafts need"} deciders</Link>}
                        {myDecisions > 0 && <Link href="/decisions?mine=1">{myDecisions} waiting on your agreement</Link>}
                        {(totals.data?.decisions ?? 0) > 6 && <Link href="/decisions">{(totals.data?.decisions ?? 0) - 6} more waiting</Link>}
                    </p>}
                </State>
            </Panel>
            <Panel title="Your updates" icon={<Bell size={16} />} href="/notifications" linkLabel="All notifications" order={3}>
                <State loading={!notices && !notificationState.error} error={notificationState.error || noticeError} empty={notices?.length === 0 && "You're all caught up. Assignments, mentions, followed tasks and decisions that need you appear here."}>
                    <div className="overview-updates">{(notices ?? []).slice(0, 6).map(n => <article key={n.id}><span className={n.read_at ? "notice-dot read" : "notice-dot"} /><div><Link href={noticeHref(n)}>{n.data.title}</Link><p>{operationLabel(n.data.operation)}{n.data.decisionKey ? `, ${n.data.decisionKey}` : ""}</p></div>{!n.read_at && <Button variant="ghost" size="sm" onClick={async () => { try { await notificationState.update("read", [n.id]); setNoticeError(""); } catch (e) { setNoticeError(e instanceof Error ? e.message : "Could not mark notification read"); } }}>Mark read</Button>}</article>)}</div>
                </State>
            </Panel>
            <Panel title="Recently updated documents" icon={<BookOpen size={16} />} href="/knowledge" linkLabel="Open wiki" order={5}>
                <State loading={!docs.data && !docs.error} error={docs.error} empty={docs.data?.length === 0 && "No documents yet. Capture a source to begin."}>
                    <ul className="dash-doc-cards">{(docs.data ?? []).map(d => { const status = d.pending_review > 0 ? "under review" : d.classification; return <li key={d.id}><Link href={`/knowledge?id=${d.id}`}><strong>{d.title}</strong><span className="dash-doc-excerpt">{excerptFromMarkdown(d.excerpt ?? d.body ?? "", 110, d.title) || "Awaiting a reviewed baseline."}</span><small><span title={classificationHint(status)}>{classificationLabel(status, "Draft")}</span><span>{d.category ?? "Uncategorized"}</span><span>Version {d.revision}{d.revision_created_at ? `, ${relativeTime(d.revision_created_at)}` : ""}</span></small></Link></li>; })}</ul>
                    {totals.data && <p className="dash-more"><Link href="/knowledge">Browse all {totals.data.documents} document{totals.data.documents === 1 ? "" : "s"} in {categoryCount} categor{categoryCount === 1 ? "y" : "ies"}</Link></p>}
                </State>
            </Panel>
            <Panel title="POCs" icon={<Boxes size={16} />} href="/pocs" linkLabel="All POCs" order={7}>
                <State loading={!pocs.data && !pocs.error} error={pocs.error} empty={pocs.data?.length === 0 && "No POCs have been checked in yet. Create one on the POCs page and check in the complete project."}>
                    <ol className="dash-list dash-pocs">{(pocs.data ?? []).slice(0, 6).map(p => <li key={p.id}><Link href={`/pocs?poc=${p.id}`}><strong>{p.title}</strong></Link>{p.revision !== undefined && <span className="dash-when">Version {p.revision}</span>}<time dateTime={p.updated_at}>{relativeTime(p.updated_at)}</time></li>)}</ol>
                </State>
            </Panel>
            </div>
        </div>
    </main>;
}
