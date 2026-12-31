"use client";
import Link from "next/link";
import { useState } from "react";
import { Bell, BellOff, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { type NotificationAction } from "@/modules/notifications/contracts";
import { useNotifications } from "./NotificationProvider";
import { NotificationItem } from "./NotificationItem";

export function NotificationBell() {
    const { page, error, refresh, update } = useNotifications();
    const [open, setOpen] = useState(false), [pending, setPending] = useState(false), [actionError, setActionError] = useState("");
    const unread = page?.unread ?? 0;
    async function action(kind: NotificationAction, id?: string) {
        setPending(true); setActionError("");
        try { await update(kind, id ? [id] : undefined); }
        catch (e) { setActionError(e instanceof Error ? e.message : "Could not update notifications"); }
        finally { setPending(false); }
    }
    return <Popover open={open} onOpenChange={value => { setOpen(value); if (value) void refresh(); }}>
        <PopoverTrigger asChild><Button variant="ghost" size="icon" className="notification-bell" aria-label={error ? "Notifications, refresh unavailable" : `Notifications${unread ? `, ${unread} unread` : ""}`}>
            <Bell size={19} />{unread > 0 && <span className="notification-badge" aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}{error && <span className="notification-connection-dot" aria-hidden="true" />}
        </Button></PopoverTrigger>
        <PopoverContent align="end" className="notification-popover" aria-label="Notifications">
            <div className="notification-popover-heading"><h2>Notifications{unread > 0 && <span>{unread}</span>}</h2><Link href="/account/notifications" aria-label="Notification settings" onClick={() => setOpen(false)}><Settings2 size={17} /></Link></div>
            {(error || actionError) && <p className="notification-error" role="alert">{actionError || error} <Button variant="ghost" size="sm" onClick={() => void refresh()}>Retry</Button></p>}
            {!page && !error ? <p className="notification-empty">Loading notifications...</p> : page?.data.length ? <ul className="notification-list">
                {page.data.slice(0, 8).map(notice => <NotificationItem key={notice.id} notice={notice} compact pending={pending} onAction={(kind, id) => void action(kind, id)} onOpen={() => setOpen(false)} />)}
            </ul> : page ? <div className="notification-empty"><BellOff size={25} aria-hidden="true" /><strong>{page.preferences.enabled === false ? "In-app alerts are paused" : "You're all caught up"}</strong><p>{page.preferences.enabled === false ? "Your updates are still in notification history." : "Assignments, mentions and updates will appear here."}</p></div> : null}
            <div className="notification-popover-footer"><Button variant="ghost" size="sm" disabled={!unread || pending} onClick={() => void action("read-all")}>Mark all read</Button><Link href="/notifications" onClick={() => setOpen(false)}>View all notifications</Link></div>
        </PopoverContent>
    </Popover>;
}
