"use client";
import { SaveError } from "./api";

export type DuplicateMatch = { id: string; key: string; title: string; match: "title" | "body"; score: number };

/** The open tasks a refused create was held against, or null when the refusal was for another reason. */
export function duplicateMatches(error: unknown): DuplicateMatch[] | null {
    if (!(error instanceof SaveError) || error.code !== "POSSIBLE_DUPLICATE") return null;
    const matches = (error.details as { matches?: DuplicateMatch[] } | undefined)?.matches;
    return Array.isArray(matches) && matches.length ? matches : null;
}

/** One reason answers every held match, keyed the way tasks.create expects. */
export function notDuplicate(matches: DuplicateMatch[] | null, reason: string) {
    return matches && reason.trim() ? { notDuplicate: Object.fromEntries(matches.map(m => [m.key, reason.trim()])) } : {};
}

/** Shown in place of a plain error when a new task's title closely matches open work: the person opens the
 *  existing task, or says why theirs is different and creates it anyway. */
export function DuplicatePrompt({ boardId, matches, reason, onReason }: { boardId: string; matches: DuplicateMatch[]; reason: string; onReason: (value: string) => void }) {
    return <div className="duplicate-prompt" role="alert">
        <p>{matches.length === 1 ? "This looks like an open task:" : "This looks like these open tasks:"}</p>
        <ul>{matches.map(m => <li key={m.id}><a href={`/tasks?boardId=${boardId}&taskId=${m.id}`} target="_blank" rel="noreferrer">{m.key}</a> {m.title}</li>)}</ul>
        <label>If it is different work, say how<textarea aria-label="Why this is different work" value={reason} maxLength={1000} rows={2} onChange={e => onReason(e.target.value)} placeholder="What this task covers that the other does not" /></label>
    </div>;
}
