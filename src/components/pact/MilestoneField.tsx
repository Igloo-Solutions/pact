"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Board, Task } from "@/modules/tasks/service";
import { api, operationKey } from "./api";
import { errorText, milestoneStatusLabel, type MilestoneRow } from "./milestone-parts";

/**
 * The task drawer's milestone. A top-level task goes on a planned milestone straight away. An active milestone's
 * approvers decide its scope, so choosing one asks them instead: the person names the "Reached when" check the task
 * serves and why, and the task keeps its current milestone until every approver approves. A subtask follows its
 * parent and shows that milestone read-only.
 */
export function MilestoneField({ task, board, milestones, editable, onSaved }: { task: Task; board: Board; milestones: MilestoneRow[]; editable: boolean; onSaved: () => Promise<void> }) {
    const [pending, setPending] = useState<MilestoneRow>(), [check, setCheck] = useState(""), [reason, setReason] = useState("");
    const [hints, setHints] = useState<string[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
    if (task.data.parentId) return <div className="prop"><span className="prop-label">Milestone</span><span className="prop-static milestone-inherited">
        {task.milestone ? <a href={`/milestones?id=${task.milestone.id}`} className="milestone-chip is-inherited"><strong>{task.milestone.key}</strong> {task.milestone.title}</a> : <span className="muted">None</span>}
        <small className="muted"> Follows its parent task</small></span></div>;
    const currentId = task.data.milestoneId ?? task.milestone?.id ?? "";
    const current = milestones.find(m => m.id === currentId);
    const choices = milestones.filter(m => m.status === "planned" || m.status === "active" || m.id === currentId);
    // An archived milestone is left out of the list; the task still carries its key and title.
    const unlisted = !current && task.milestone?.id === currentId ? task.milestone : undefined;
    const shown = pending ?? current;
    const save = async (milestoneId: string | null, scopeRequest?: { check: string; checkRevision?: number; reason: string }) => {
        setBusy(true); setError(""); setHints([]);
        try {
            const saved = await api<Task>("tasks.update", { boardId: board.id, taskId: task.id, expectedVersion: task.version, schemaVersion: board.schema_version, idempotencyKey: operationKey(), patch: { milestoneId }, ...(scopeRequest ? { scopeRequest } : {}) });
            setHints(saved.hints ?? []);
            setPending(undefined); setCheck(""); setReason("");
            await onSaved();
        } catch (e) { setError(errorText(e, "Save failed")); } finally { setBusy(false); }
    };
    const choose = (value: string) => {
        setHints([]); setError("");
        if (value === (currentId || "none")) { setPending(undefined); return; }
        const picked = milestones.find(m => m.id === value);
        if (picked?.status === "active") { setPending(picked); setCheck(""); setReason(""); return; }
        setPending(undefined);
        void save(value === "none" ? null : value);
    };
    return <div className="milestone-field">
        <div className="prop"><span className="prop-label">Milestone</span>
            <Select value={pending?.id ?? (currentId || "none")} disabled={!editable || busy} onValueChange={choose}>
                <SelectTrigger aria-label="Milestone" size="sm" className="prop-control"><SelectValue placeholder="None" /></SelectTrigger>
                <SelectContent><SelectItem value="none">None</SelectItem>{unlisted && <SelectItem value={unlisted.id}>{unlisted.key} · {unlisted.title}</SelectItem>}{choices.map(m => <SelectItem key={m.id} value={m.id} disabled={!!m.locked_at && m.id !== currentId}>{m.key} · {m.title}{m.locked_at ? " (locked)" : m.status !== "planned" ? ` (${milestoneStatusLabel[m.status].toLowerCase()})` : ""}</SelectItem>)}</SelectContent>
            </Select>
        </div>
        {shown?.belongs.trim() && <p className="milestone-belongs"><span className="muted">Belongs if:</span> {shown.belongs}</p>}
        {pending && <form className="milestone-inline-form" aria-label={`Ask to add this task to ${pending.key}`} onSubmit={e => { e.preventDefault(); // The check's ID and the wording shown are sent, so a reordered or reworded list cannot file this against another check.
            void save(pending.id, { check, checkRevision: pending.checks.find(c => c.id === check)?.text_revision, reason: reason.trim() }); }}>
            <p className="muted">{pending.key} is active. Its approvers decide whether this task joins it; until then the task keeps {current ? current.key : "no milestone"}.</p>
            <label>Which Reached-when check does this serve?<select required value={check} onChange={e => setCheck(e.target.value)}><option value="">Choose a check</option>{pending.checks.map((c, i) => <option key={c.id} value={c.id}>{i + 1}. {c.text}</option>)}</select></label>
            <label>Why it belongs<textarea required rows={2} maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} /></label>
            <div className="admin-actions"><Button size="sm" disabled={busy || !check || !reason.trim()}>Ask approvers</Button><Button type="button" size="sm" variant="ghost" onClick={() => setPending(undefined)}>Cancel</Button></div>
        </form>}
        {hints.length > 0 && <aside className="task-hints" aria-label="Milestone notes"><ul>{hints.map(h => <li key={h}>{h}</li>)}</ul></aside>}
        {error && <p role="alert">{error}</p>}
    </div>;
}
