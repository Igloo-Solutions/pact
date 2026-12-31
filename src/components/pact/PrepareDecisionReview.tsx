"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Board } from "@/modules/tasks/service";
import { taskStatusLabel } from "@/lib/labels";
import { api, operationKey, SaveError } from "./api";
import { personName, type People, type Proposal } from "./people";
import { boardReviewInstructions } from "@/lib/decision-review";

/** Preparation is ordinary assigned work. Completing it never casts an approval or publishes wording. */
export function PrepareDecisionReview({ proposal: p, people, reload, canRequest }: { proposal: Proposal; people: People; reload: () => Promise<void>; canRequest: boolean }) {
    const [open, setOpen] = useState(false), [boards, setBoards] = useState<Board[]>([]), [boardId, setBoardId] = useState("");
    const [assigneeId, setAssigneeId] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [loadingBoards, setLoadingBoards] = useState(false);
    const [created, setCreated] = useState<{ id: string; task_key: string; boardId: string } | null>(null);
    useEffect(() => {
        if (!open || !canRequest) return;
        setLoadingBoards(true);
        let active = true;
        void api<Board[]>("boards.list").then(items => { if (active) { const live = items.filter(board => !board.archived); setBoards(live); setBoardId(live[0]?.id ?? ""); } }).catch(error => { if (active) setError(error instanceof Error ? error.message : "Could not load boards. Try again."); }).finally(() => { if (active) setLoadingBoards(false); });
        return () => { active = false; };
    }, [open, canRequest]);
    const board = boards.find(board => board.id === boardId);
    const readyStatus = board?.definition.statuses.find(status => !status.retired && status.category === "backlog")
        ?? board?.definition.statuses.find(status => !status.retired && status.category === "active");
    const preparation = p.tasks?.filter(task => task.title.startsWith("Prepare document review:") || task.title.startsWith("Prepare decision review")) ?? [];
    const create = async () => {
        if (!canRequest || !board || !readyStatus || !assigneeId) return;
        setBusy(true); setError("");
        try {
            const send = (notDuplicate?: Record<string, string>) => api<{ id: string; task_key: string }>("tasks.create", { ...(notDuplicate ? { notDuplicate } : {}), boardId, schemaVersion: board.schema_version,
                decisions: [{ decision: p.decision_key ?? p.id, blocking: false }],
                // The task's own text names no decision; it is reached through the decision link, which board readers
                // without documentation access see only as "waiting on a decision".
                patch: { title: "Prepare decision review", assigneeId, statusId: readyStatus.id,
                    description: boardReviewInstructions(window.location.origin) },
                idempotencyKey: operationKey() });
            // Preparation tasks share a generic title. A match already preparing this decision is reported; any other match
            // is named as different work and the task is created.
            let task: { id: string; task_key: string };
            try { task = await send(); }
            catch (err) {
                if (!(err instanceof SaveError) || err.code !== "POSSIBLE_DUPLICATE") throw err;
                const matches = (err.details as { matches?: { key: string; sameDecision?: boolean }[] } | undefined)?.matches ?? [];
                const preparing = matches.filter(m => m.sameDecision);
                if (preparing.length) { setError(`Already being prepared in ${preparing.map(m => m.key).join(", ")}.`); return; }
                task = await send(Object.fromEntries(matches.map(m => [m.key, "Prepares this decision; the other task is not linked to it"])));
            }
            setCreated({ ...task, boardId }); setOpen(false); await reload();
        } catch (error) { setError(error instanceof Error ? error.message : "Could not create the preparation task. Try again."); }
        finally { setBusy(false); }
    };
    return <div className="review-preparation">
        {preparation.length > 0 && <ul>{preparation.map(task => <li key={task.id}><a href={`/tasks?boardId=${task.board_id}&taskId=${task.id}`}>{task.task_key}</a> · {personName(people, task.assigneeId)} · {taskStatusLabel(task.statusId ?? "")}</li>)}</ul>}
        {canRequest && !created && <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => { setError(""); setOpen(!open); }}>Assign preparation task</Button>}
        {created && <p role="status">Preparation requested. <a href={`/tasks?boardId=${created.boardId}&taskId=${created.id}`}>Open {created.task_key}</a> to follow the work.</p>}
        {error && <p role="alert">{error}</p>}
        {canRequest && open && <div className="pact-form" role="region" aria-label="Request document review preparation">
            <p>Assign a review brief to a person or connected agent on a task board. The assignee reads the documents and saves a recommendation back to this decision. An agent must pick up the task through its runner.</p>
            {preparation.length > 0 && <p>Preparation work is already linked above. Create another task only if separate work is needed.</p>}
            <label>Preparation board<select value={boardId} onChange={event => setBoardId(event.target.value)} disabled={busy}>{boards.map(board => <option key={board.id} value={board.id}>{board.name}</option>)}</select></label>
            <label>Preparation assignee<select value={assigneeId} onChange={event => setAssigneeId(event.target.value)} disabled={busy}>
                <option value="">Choose a person or agent</option>
                <optgroup label="Connected agents">{people.agents.filter(agent => !agent.disabled).map(agent => <option key={agent.id} value={agent.id}>{personName(people, agent.id)}</option>)}</optgroup>
                <optgroup label="People">{people.members.filter(member => !member.disabled).map(member => <option key={member.id} value={member.id}>{personName(people, member.id)}</option>)}</optgroup>
            </select></label>
            {loadingBoards ? <p role="status">Loading boards…</p> : !board ? <p role="status">{boards.length ? "Choose a board for this work." : "No active board is available. An administrator can create one, or the facilitator can review the documents here."}</p> : !assigneeId && <p role="status">Choose who will prepare the review before creating the task.</p>}
            {board && !readyStatus && <p role="status">Choose a board with an active or backlog status, or ask an administrator to configure one for preparation work.</p>}
            <div className="board-toolbar"><Button type="button" disabled={busy || !readyStatus || !assigneeId} onClick={() => void create()}>{busy ? "Creating task…" : "Create preparation task"}</Button><Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button></div>
        </div>}
    </div>;
}
