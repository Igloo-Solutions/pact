"use client";
import { ownPoll } from "./notification-poll";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { notificationHref, notificationSummary, type Notification, type NotificationAction, type NotificationPage } from "@/modules/notifications/contracts";
import { api, SaveError } from "./api";

type Context = {
    page: NotificationPage | null; error: string; revision: number; refresh: () => Promise<void>;
    update: (action: NotificationAction, ids?: string[]) => Promise<void>; changed: () => void;
};
const NotificationContext = createContext<Context | null>(null);
export function useNotifications() {
    const value = useContext(NotificationContext);
    if (!value) throw new Error("Notifications require the private workspace provider");
    return value;
}

/** One bounded poll per account across this browser's visible tabs, retained across page navigation. Every tab reads once
 *  when it opens, silently, and tabs hand each other what they read. Only the tab that polls shows pop-ups. */
export function NotificationProvider({ userId, children }: { userId: string; children: ReactNode }) {
    const [page, setPage] = useState<NotificationPage | null>(null), [error, setError] = useState("");
    const [toasts, setToasts] = useState<Notification[]>([]);
    const [revision, setRevision] = useState(0);
    const initialized = useRef(false), seen = useRef(new Set<string>()), busy = useRef(false);
    const controller = useRef<AbortController | null>(null), channel = useRef<BroadcastChannel | null>(null);
    const requestAgain = useRef(false), stopped = useRef(false);
    const pollOwner = useRef<(() => void) | undefined>(undefined);
    const newest = useRef(0);
    /** `asked` is when the request began. An answer to an earlier request than the one shown is older, whichever tab
     *  asked, so it is dropped; a gap of a minute or more means the clock was changed. */
    const receive = useCallback((result: NotificationPage, alerts: boolean, asked: number) => {
        if (asked < newest.current && newest.current - asked < 60_000) return;
        newest.current = asked;
        if (initialized.current && alerts && result.preferences.popups && document.visibilityState === "visible") {
            const fresh = result.data.filter(n => !n.read_at && !seen.current.has(n.id));
            if (fresh.length) setToasts(current => [...fresh.slice(0, 3), ...current].slice(0, 3));
        }
        for (const notice of result.data) seen.current.add(notice.id);
        if (seen.current.size > 1000) seen.current = new Set([...seen.current].slice(-600));
        initialized.current = true; setPage(result); setError(""); setRevision(value => value + 1);
        setToasts(current => current.filter(n => result.preferences.enabled && result.preferences.popups && result.preferences[n.category]
            && result.data.some(row => row.id === n.id && !row.read_at && !row.archived_at)));
    }, []);
    const failed = useCallback((message: string, expired: boolean) => {
        setError(message);
        if (expired) {
            pollOwner.current?.(); pollOwner.current = undefined;
            stopped.current = true; controller.current?.abort();
            setPage(null); setToasts([]); setRevision(value => value + 1);
        }
    }, []);
    const poll = useCallback(async (alerts = false) => {
        if (busy.current) { if (!alerts) requestAgain.current = true; return; }
        if (stopped.current) return;
        busy.current = true;
        const abort = new AbortController(), asked = Date.now(); controller.current = abort;
        try {
            const result = await api<NotificationPage>("notifications.feed", { limit: 50 }, abort.signal);
            if (abort.signal.aborted) return;
            receive(result, alerts, asked);
            channel.current?.postMessage({ page: result, asked });
        } catch (e) {
            if (abort.signal.aborted) return;
            const message = e instanceof Error ? e.message : "Could not refresh notifications";
            const expired = e instanceof SaveError && e.code === "UNAUTHENTICATED";
            failed(message, expired);
            channel.current?.postMessage({ message, expired });
        } finally {
            busy.current = false;
            if (requestAgain.current && !stopped.current) { requestAgain.current = false; void poll(false); }
        }
    }, [receive, failed]);
    const refresh = useCallback(() => poll(false), [poll]);
    const changed = useCallback(() => { void poll(false); }, [poll]);
    const update = useCallback(async (action: NotificationAction, ids?: string[]) => {
        await api("notifications.update", { action, ...(ids ? { ids } : {}) });
        setToasts(current => ids ? current.filter(n => !ids.includes(n.id)) : []);
        await poll(false);
    }, [poll]);
    useEffect(() => {
        stopped.current = false;
        const name = `pact-notifications-${userId}`;
        let leader = false;
        if (typeof BroadcastChannel !== "undefined") {
            channel.current = new BroadcastChannel(name);
            channel.current.onmessage = ({ data }) => {
                if (stopped.current) return;
                if (data?.message) failed(data.message, data.expired);
                // Another tab may be the first to see something new; the pop-up still belongs here.
                else if (data?.page) receive(data.page, leader, data.asked);
            };
        }
        const visible = () => {
            if (document.visibilityState !== "visible" || stopped.current) {
                pollOwner.current?.(); pollOwner.current = undefined;
            } else if (!pollOwner.current) {
                pollOwner.current = ownPoll(channel.current ? navigator.locks : undefined, name, () => {
                    leader = true;
                    void poll(true);
                    const timer = window.setInterval(() => void poll(true), 20_000);
                    return () => { leader = false; window.clearInterval(timer); controller.current?.abort(); };
                });
            }
        };
        const focus = () => { if (leader && document.visibilityState === "visible") void poll(true); };
        void poll(false);
        visible();
        document.addEventListener("visibilitychange", visible); window.addEventListener("focus", focus);
        return () => {
            stopped.current = true; pollOwner.current?.(); pollOwner.current = undefined; controller.current?.abort();
            document.removeEventListener("visibilitychange", visible); window.removeEventListener("focus", focus);
            channel.current?.close(); channel.current = null;
        };
    }, [poll, userId, receive, failed]);
    useEffect(() => {
        if (!toasts.length) return;
        const timer = window.setTimeout(() => setToasts(current => current.slice(0, -1)), 10_000);
        return () => window.clearTimeout(timer);
    }, [toasts]);
    return <NotificationContext value={{ page, error, revision, refresh, update, changed }}>
        {children}
        <div className="notification-toasts" role="region" aria-label="New notifications" aria-live="polite" aria-relevant="additions">
            {toasts.map(notice => <article className="notification-toast" key={notice.id}>
                <div><small>{notificationSummary(notice)}</small><Link href={notificationHref(notice)} onClick={() => {
                    setToasts(current => current.filter(n => n.id !== notice.id));
                    void update("read", [notice.id]).catch(() => { setError("Could not mark the notification read. Try again from Notifications."); });
                }}>{notice.data.title}</Link></div>
                <Button variant="ghost" size="icon" aria-label={`Dismiss notification: ${notice.data.title}`} onClick={() => setToasts(current => current.filter(n => n.id !== notice.id))}><X size={16} /></Button>
            </article>)}
        </div>
    </NotificationContext>;
}
