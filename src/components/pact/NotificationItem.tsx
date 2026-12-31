"use client";
import Link from "next/link";
import { AtSign, Bell, CalendarDays, Check, MessageSquare, Scale, UserRound, Archive, ArchiveRestore, Circle, History, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { notificationHref, notificationSummary, type Notification, type NotificationAction } from "@/modules/notifications/contracts";

const icons = { assigned: UserRound, offered: UserRound, mentioned: AtSign, comments: MessageSquare, updates: Bell, decisions: Scale, digest: CalendarDays, releases: History, intake: Mail };
export function notificationTime(value: string) {
    const seconds = Math.max(0, (Date.now() - new Date(value).getTime()) / 1000);
    if (seconds < 60) return "Just now";
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(new Date(value));
}
export function NotificationItem({ notice, compact = false, pending, onAction, onOpen }: {
    notice: Notification; compact?: boolean; pending?: boolean;
    onAction: (action: NotificationAction, id: string) => void; onOpen?: () => void;
}) {
    const Icon = icons[notice.category] || Bell;
    return <li className={`notification-item${notice.read_at ? "" : " is-unread"}${compact ? " is-compact" : ""}`}>
        <span className="notification-icon" aria-hidden="true"><Icon size={17} /></span>
        <div className="notification-copy">
            <span className="notification-summary">{notificationSummary(notice)}{!notice.read_at && <span className="notification-unread-dot" role="img" aria-label="Unread" />}</span>
            <Link href={notificationHref(notice)} onClick={() => { if (!notice.read_at) onAction("read", notice.id); onOpen?.(); }}>{notice.data.title}</Link>
            {!compact && notice.data.preview && <p>{notice.data.preview}</p>}
            {/* Why requests were turned down or stopped applying, one line per request, each linking to its milestone's requests. */}
            {notice.data.reasons?.length ? <ul className="notification-reasons" aria-label="Reasons">{notice.data.reasons.slice(0, compact ? 2 : 50).map((r, i) => <li key={`${r.requestId}-${i}`}>
                {r.milestoneId ? <Link href={`/milestones?id=${encodeURIComponent(r.milestoneId)}#scope-requests`} onClick={() => { if (!notice.read_at) onAction("read", notice.id); onOpen?.(); }}>{r.label || "A request"}</Link> : <strong>{r.label || "A request"}</strong>}: {r.reason}
            </li>)}{compact && notice.data.reasons.length > 2 && <li className="muted">and {notice.data.reasons.length - 2} more</li>}</ul>
                : notice.data.why && <p className="notification-why">{notice.data.why}</p>}
            <div className="notification-meta">{(notice.data.taskKey || notice.data.decisionKey) && <span>{notice.data.taskKey || notice.data.decisionKey}</span>}<time dateTime={notice.created_at} title={new Date(notice.created_at).toLocaleString()}>{notificationTime(notice.created_at)}</time></div>
        </div>
        <div className="notification-item-actions">
            <Button variant="ghost" size="icon" disabled={pending} aria-label={`${notice.read_at ? "Mark unread" : "Mark read"}: ${notice.data.title}`} title={notice.read_at ? "Mark unread" : "Mark read"} onClick={() => onAction(notice.read_at ? "unread" : "read", notice.id)}>{notice.read_at ? <Circle size={15} /> : <Check size={16} />}</Button>
            {!compact && <Button variant="ghost" size="icon" disabled={pending} aria-label={`${notice.archived_at ? "Restore" : "Archive"}: ${notice.data.title}`} title={notice.archived_at ? "Restore to inbox" : "Archive"} onClick={() => onAction(notice.archived_at ? "restore" : "archive", notice.id)}>{notice.archived_at ? <ArchiveRestore size={16} /> : <Archive size={16} />}</Button>}
        </div>
    </li>;
}
