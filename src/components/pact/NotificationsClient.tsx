"use client";
import { PageHeader } from "./PageHeader";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, RefreshCw, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { paramOne, useViewParams } from "@/lib/view-params";
import { NOTIFICATION_CATEGORIES, NOTIFICATION_CHOICES, type NotificationAction, type NotificationCategory, type NotificationFilter, type NotificationPage } from "@/modules/notifications/contracts";
import { NotificationItem } from "./NotificationItem";
import { useNotifications } from "./NotificationProvider";
import { api, SaveError } from "./api";

const filters: { key: NotificationFilter; label: string }[] = [{ key: "inbox", label: "Inbox" }, { key: "unread", label: "Unread" }, { key: "archived", label: "Archived" }, { key: "history", label: "All history" }];
export function NotificationsClient() {
    const live = useNotifications();
    const [params, setParams] = useViewParams();
    const filter = paramOne(params, "filter", ["inbox", "unread", "archived", "history"] as const, "inbox");
    const category = paramOne<NotificationCategory | "">(params, "category", ["", ...NOTIFICATION_CATEGORIES], "");
    const cursor = params.get("cursor") || undefined;
    const [page, setPage] = useState<NotificationPage | null>(null), [loading, setLoading] = useState(true), [pending, setPending] = useState(false), [error, setError] = useState("");
    const generation = useRef(0);
    const load = useCallback(async () => {
        const request = ++generation.current;
        setLoading(true);
        try {
            const result = await api<NotificationPage>("notifications.feed", { filter, ...(category ? { category } : {}), ...(cursor ? { cursor } : {}), limit: 100 });
            if (request !== generation.current) return;
            setPage(result); setError("");
        } catch (e) { if (request === generation.current) {
            setError(e instanceof Error ? e.message : "Could not load notifications");
            if (e instanceof SaveError && e.code === "UNAUTHENTICATED") setPage(null);
        } }
        finally { if (request === generation.current) setLoading(false); }
    }, [filter, category, cursor]);
    useEffect(() => { setPage(null); void load(); return () => { generation.current++; }; }, [load]);
    // A successful refresh also updates older/filtered pages beyond the bell's latest 50 entries.
    const previous = useRef(live.revision);
    useEffect(() => {
        const refresh = () => {
            if (previous.current === live.revision || document.visibilityState !== "visible") return;
            previous.current = live.revision;
            // The bell's own read is enough when it holds the whole inbox. A longer inbox is read again, so this list never shrinks to what the bell keeps.
            if (filter === "inbox" && !category && !cursor && live.page && !live.page.nextCursor) {
                generation.current++;
                setPage(live.page); setLoading(false); setError("");
            } else void load();
        };
        refresh();
        document.addEventListener("visibilitychange", refresh);
        return () => document.removeEventListener("visibilitychange", refresh);
    }, [live.revision, live.page, filter, category, cursor, load]);
    async function action(kind: NotificationAction, id?: string) {
        setPending(true); setError("");
        try { await live.update(kind, id ? [id] : undefined); await load(); }
        catch (e) { setError(e instanceof Error ? e.message : "Could not update notifications"); }
        finally { setPending(false); }
    }
    return <main className="pact-page notifications-page">
        <PageHeader title="Notifications" lede="Keep up with your tasks, conversations and decisions." actions={<Link href="/account/notifications" className="notification-settings-link"><Settings2 size={16} />Settings</Link>} />
        <div className="notification-toolbar"><div className="notification-filters" role="group" aria-label="Notification views">{filters.map(f => <Button key={f.key} variant={filter === f.key ? "secondary" : "ghost"} size="sm" aria-pressed={filter === f.key} onClick={() => setParams({ filter: f.key === "inbox" ? null : f.key, cursor: null }, { history: "push" })}>{f.label}{f.key === "unread" && live.page?.unread ? ` (${live.page.unread})` : ""}</Button>)}</div>
            <label className="notification-category"><span className="sr-only">Notification category</span><select value={category} onChange={e => setParams({ category: e.target.value, cursor: null }, { history: "push" })}><option value="">All categories</option>{NOTIFICATION_CHOICES.map(choice => <option value={choice.key} key={choice.key}>{choice.label}</option>)}</select></label>
            <Button variant="outline" size="sm" disabled={!live.page?.unread || pending} onClick={() => void action("read-all")}>Mark all read</Button><Button variant="ghost" size="icon" disabled={loading} aria-label="Refresh notifications" onClick={() => { void live.refresh(); void load(); }}><RefreshCw size={16} /></Button>
        </div>
        {filter === "history" && <p className="notification-history-note">All history includes muted categories and archived notifications. Muting an alert keeps its history.</p>}
        {page?.preferences.enabled === false && ["inbox", "unread"].includes(filter) && <p className="notification-history-note">In-app alerts are paused. Open All history to see your updates, or change your <Link href="/account/notifications">notification settings</Link>.</p>}
        {(error || live.error) && <p className="notification-error" role="alert">{error || live.error} <Button size="sm" variant="ghost" onClick={() => void load()}>Retry</Button></p>}
        {loading && !page ? <p role="status" className="notification-empty">Loading notifications...</p> : page && !page.data.length ? <div className="notification-empty notification-page-empty"><Bell size={30} aria-hidden="true" /><h2>{filter === "unread" ? "You're all caught up" : filter === "archived" ? "No archived notifications" : "No notifications here yet"}</h2><p>{category ? "Try another category or view." : "Assignments, mentions, followed tasks and decisions that need you appear here."}</p></div> : <ul className="notification-list notification-page-list" aria-busy={loading || pending}>{page?.data.map(notice => <NotificationItem key={notice.id} notice={notice} pending={pending} onAction={(kind, id) => void action(kind, id)} />)}</ul>}
        <div className="notification-pagination">{cursor && <Button variant="ghost" disabled={loading} onClick={() => setParams({ cursor: null }, { history: "push" })}>Newest notifications</Button>}{page?.nextCursor && <Button variant="outline" disabled={loading} onClick={() => setParams({ cursor: page.nextCursor }, { history: "push" })}>Older notifications</Button>}</div>
    </main>;
}
