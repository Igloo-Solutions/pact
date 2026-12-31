"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Inbox, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ListSkeleton } from "@/components/pact/Loading";
import { ConfirmDialog } from "@/components/settings/kit";
import { api } from "@/components/pact/api";
import { formatWhen } from "./adminApi";
import { FILTERS, REASONS, filterCount, type FilterId, type Message } from "./inbound-email-shared";

type Page = { data: Message[]; nextOffset: number | null };
const STATE_LABELS: Record<string, string> = { received: "Received", processed: "Processed", ignored: "Screened out", unrouted: "Unrouted", failed: "Failed", refused: "Refused", dismissed: "Dismissed" };
const PAGE = 200;

/** The Messages tab: every message the forwarder delivered and what became of it, filtered by state and
 *  searchable by sender, recipient or subject, with the actions each state allows. */
export function MessagesPanel({ counts, filter, setFilter, onChanged, setNotice, setError }: { counts: Record<string, number>; filter: FilterId; setFilter: (filter: FilterId) => void; onChanged: () => Promise<void>; setNotice: (text: string) => void; setError: (text: string) => void }) {
    const [messages, setMessages] = useState<Message[]>(), [nextOffset, setNextOffset] = useState<number | null>(null);
    const [search, setSearch] = useState(""), [query, setQuery] = useState(""), [more, setMore] = useState(false), [acting, setActing] = useState<string | null>(null), [dismissing, setDismissing] = useState<Message | null>(null);
    useEffect(() => { const timer = window.setTimeout(() => setQuery(search.trim()), 300); return () => window.clearTimeout(timer); }, [search]);
    const fetchPage = useCallback((offset: number) => api<Page>("inbound_email.list", {
        ...(filter === "attention" ? { attention: true } : filter === "all" ? {} : { state: filter }), ...(query ? { search: query } : {}), limit: PAGE, offset,
    }), [filter, query]);
    // Every new filter or search starts a generation; an answer from an older one is dropped, so a slow page of
    // one filter can never land in another's list.
    const generation = useRef(0);
    const reload = useCallback(async () => {
        const mine = generation.current, page = await fetchPage(0);
        if (mine === generation.current) { setMessages(page.data); setNextOffset(page.nextOffset); }
    }, [fetchPage]);
    useEffect(() => {
        const mine = ++generation.current;
        setMessages(undefined); setNextOffset(null);
        fetchPage(0).then(page => { if (mine === generation.current) { setMessages(page.data); setNextOffset(page.nextOffset); } })
            .catch(error => { if (mine === generation.current) { setMessages([]); setError(error instanceof Error ? error.message : "Messages unavailable"); } });
    }, [fetchPage, setError]);

    const loadMore = async () => {
        if (nextOffset === null) return;
        const mine = generation.current;
        setMore(true);
        try {
            const page = await fetchPage(nextOffset);
            if (mine !== generation.current) return;
            setMessages(list => [...(list ?? []), ...page.data.filter(entry => !list?.some(existing => existing.id === entry.id))]); setNextOffset(page.nextOffset);
        }
        catch (error) { if (mine === generation.current) setError(error instanceof Error ? error.message : "Messages unavailable"); }
        finally { setMore(false); }
    };
    const resolve = async (message: Message, action: "retry" | "accept" | "dismiss") => {
        setError(""); setNotice(""); setActing(message.id);
        try {
            const result = await api<{ state: string; reason: string | null }>("inbound_email.resolve", { id: message.id, action });
            setNotice(result.state === "processed" ? "The message became a task." : result.state === "dismissed" ? "Message dismissed." : `Still ${STATE_LABELS[result.state]?.toLowerCase() ?? result.state}: ${REASONS[result.reason ?? ""] ?? result.reason ?? "no reason recorded"}.`);
            await Promise.all([reload(), onChanged()]);
        } catch (error) { setError(error instanceof Error ? error.message : "Action failed"); }
        finally { setActing(null); }
    };
    const label = FILTERS.find(entry => entry.id === filter)?.label ?? "";

    return <div className="intake-panel">
        <div className="intake-panel__head">
            <div><h2>Messages</h2><p>Everything the forwarder delivered and what became of it. Nothing is dropped: fix the cause, then retry. The text of a message is never shown here.</p></div>
            <div className="intake-toolbar">
                <label className="intake-search"><Search size={14} aria-hidden="true" /><span className="sr-only">Search messages</span><input type="search" maxLength={200} value={search} onChange={event => setSearch(event.target.value)} placeholder="Sender, recipient or subject" /></label>
                <Button type="button" variant="outline" size="sm" onClick={() => { setError(""); void Promise.all([reload(), onChanged()]).catch(error => setError(error instanceof Error ? error.message : "Messages unavailable")); }}><RefreshCw aria-hidden="true" />Refresh</Button>
            </div>
        </div>
        <div className="intake-filters" role="group" aria-label="Message state">
            {FILTERS.map(entry => <button key={entry.id} type="button" aria-pressed={filter === entry.id} className={`intake-filter${filter === entry.id ? " is-active" : ""}${entry.id === "attention" && filterCount(counts, "attention") ? " is-alert" : ""}`} onClick={() => setFilter(entry.id)}>
                {entry.label}{" "}<small>{filterCount(counts, entry.id)}</small></button>)}
        </div>
        {!messages ? <ListSkeleton rows={3} /> : !messages.length
            ? <div className="empty-panel"><Inbox aria-hidden="true" /><strong>{query ? "No match" : filter === "attention" ? "Nothing needs attention" : "No messages here"}</strong><p>{query ? <>No {label.toLowerCase()} messages match {query}.</> : filter === "attention" ? "Every message so far became a task or a comment, or was dismissed." : `Messages under ${label} will show up here.`}</p></div>
            : <div className="table-scroll"><table className="plain-table is-stacking intake-messages"><thead><tr><th>Received</th><th>From</th><th>To</th><th>Subject</th><th>Result</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>
                {messages.map(message => <tr key={message.id}>
                    <td className="intake-when" data-label="Received">{formatWhen(message.receivedAt)}</td>
                    <td data-label="From"><span>{message.senderName || message.senderAddress || <span className="muted">unknown</span>}{message.senderName && message.senderAddress && <small>{message.senderAddress}</small>}</span></td>
                    <td data-label="To">{message.originalRecipient ?? <span className="muted">unknown</span>}</td>
                    <td className="intake-subject" data-label="Subject">{message.subject || <span className="muted">(no subject)</span>}</td>
                    <td data-label="Result"><span>{message.taskId && message.boardId
                        ? <><Link href={`/tasks?boardId=${message.boardId}&taskId=${message.taskId}`}>{message.taskKey}</Link>{message.boardName && <small>on {message.boardName}</small>}</>
                        : <><span className={`state-tag${["failed", "unrouted", "refused"].includes(message.state) ? " is-bad" : message.state === "processed" ? " is-good" : ""}`}>{STATE_LABELS[message.state] ?? message.state}</span>{message.reason && <small>{REASONS[message.reason] ?? message.reason}</small>}</>}
                        {message.state === "failed" && <small>Attempt {message.attempts}</small>}{message.duplicates > 0 && <small>Delivered {message.duplicates + 1} times</small>}</span></td>
                    <td><div className="intake-row-actions">
                        {["failed", "unrouted", "received"].includes(message.state) && message.retryable && <Button type="button" variant="outline" size="sm" disabled={acting === message.id} onClick={() => void resolve(message, "retry")}>Retry</Button>}
                        {message.state === "ignored" && message.retryable && <Button type="button" variant="outline" size="sm" disabled={acting === message.id} onClick={() => void resolve(message, "accept")}>Accept</Button>}
                        {["failed", "unrouted", "received", "ignored", "refused"].includes(message.state) && <Button type="button" variant="ghost" size="sm" disabled={acting === message.id} onClick={() => setDismissing(message)}>Dismiss</Button>}
                    </div></td>
                </tr>)}
            </tbody></table></div>}
        {messages && nextOffset !== null && <p className="intake-more"><Button type="button" variant="outline" size="sm" disabled={more} onClick={() => void loadMore()}>{more ? "Loading…" : "Load more"}</Button></p>}
        <ConfirmDialog open={!!dismissing} title="Dismiss this message?" confirmLabel="Dismiss" busyLabel="Dismissing" onOpenChange={open => { if (!open) setDismissing(null); }} onConfirm={async () => { if (dismissing) await resolve(dismissing, "dismiss"); setDismissing(null); }}>PACT clears its copy of {dismissing?.subject || "the message"}. The mailbox keeps the original.</ConfirmDialog>
    </div>;
}
