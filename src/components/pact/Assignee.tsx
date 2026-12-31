"use client";
import { createContext, useContext, useState } from "react";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Board, Task } from "@/modules/tasks/service";
import type { TaskData } from "@/modules/tasks/contracts";
import { Avatar, personName, type Person } from "./Avatar";
import { api, operationKey } from "./api";
import { useWorkspace } from "./workspace-data";

type Choice = Person & { id: string; name: string };
export function useChoices() {
    const { members, allAgents, teams } = useWorkspace();
    const people: Choice[] = [
        ...members.map(m => ({ ...m, name: personName(m) })),
        ...allAgents.map(a => ({ ...a, kind: "agent", name: "@" + a.handle })),
    ];
    return [...teams.map(t => ({ id: "team:" + t.id, name: t.name, kind: "team", handle: t.handle, disabled: t.archived })), ...people] as Choice[];
}
export function MemberPicker({ choices, selected, onChange }: { choices: Choice[]; selected: string[]; onChange: (ids: string[]) => void }) {
    return <div className="offer-options">{choices.filter(c => !c.disabled || selected.includes(c.id)).map(c =>
        <label key={c.id}><input aria-label={c.handle ? "@" + c.handle : c.name} type="checkbox" checked={selected.includes(c.id)} onChange={e => onChange(e.target.checked ? [...selected, c.id] : selected.filter(id => id !== c.id))} />
            {c.kind === "team" ? <Users size={18} aria-hidden="true" /> : <Avatar person={{ ...c, email: null }} size={18} />}
            {c.name} {c.disabled ? "(inactive)" : c.kind === "agent" ? "(agent)" : c.handle && c.name !== "@" + c.handle ? <small>@{c.handle}</small> : null}
        </label>)}</div>;
}

type Row = Pick<Task, "id" | "task_key" | "data" | "version" | "availability" | "archived">;
/** The table, detail page and review queue all use the server's live eligibility result. */
export const PreviewingWork = createContext(false);

export function Assignee({ task, board, editable, onSaved, detail, queue }: {
    task: Row; board: Board; editable: boolean; onSaved: () => void; detail?: boolean; queue?: boolean;
}) {
    const choices = useChoices(), { assigneeId, availableTo } = task.data;
    const [open, setOpen] = useState(false), [selected, setSelected] = useState<string[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState("");
    const holder = choices.find(c => c.id === assigneeId), pool = task.availability?.live === false ? [] : choices.filter(c => availableTo?.includes(c.id));
    const names = pool.map(c => c.name), team = pool.some(c => c.kind === "team"), count = team ? 1 : 2;
    const label = names.slice(0, count).join(", ") + (pool.length > count ? " +" + (pool.length - count) : "");
    const closed = task.archived || board.definition.statuses.some(s => s.id === task.data.statusId && ["done", "canceled"].includes(s.category));
    const save = async (operation: "tasks.update" | "tasks.take" | "tasks.release", patch?: TaskData) => {
        setBusy(true); setError("");
        try {
            await api(operation, { boardId: board.id, taskId: task.id, idempotencyKey: operationKey(),
                ...(operation === "tasks.take" ? {} : { expectedVersion: task.version }), ...(patch ? { patch, schemaVersion: board.schema_version } : {}) });
            setOpen(false); onSaved();
        } catch (e) { setError(e instanceof Error ? e.message : "Could not save the assignee"); }
        finally { setBusy(false); }
    };
    const giveBack = editable && !closed && assigneeId && pool.length > 0 && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void save("tasks.release")}>Give back{detail && " to " + label}</Button>;
    const previewing = useContext(PreviewingWork);
    const take = !previewing && editable && task.availability?.canTake && <Button type="button" size="sm" disabled={busy} aria-label={(detail ? "Take this task " : "Take ") + task.task_key} onClick={() => void save("tasks.take")}>{detail ? "Take this task" : "Take"}</Button>;
    return <div className={"offer-control" + (detail ? " offer-detail" : "")}>
        {/* In the table the cell can be cut off at the edge of a wide board, so the pickup action leads. */}
        {!detail && !queue && take}
        {queue ? <span>{pool.length ? "Available to " + names.join(", ") : "Unassigned"}</span> : <Popover open={open} onOpenChange={next => { setSelected(availableTo ?? []); setOpen(next); setError(""); }}>
            <PopoverTrigger asChild><button type="button" className="offer-trigger" role="combobox" aria-label={detail ? "Assignee" : "Assignee for " + task.task_key} disabled={!editable || busy}
                title={pool.length ? (assigneeId ? "Taken from " : "Available to ") + names.join(", ") : undefined}>
                {assigneeId ? <>{holder ? <Avatar person={holder} size={22} withName /> : "Former member"}{pool.length > 0 && <small>from {label}</small>}</>
                    : pool.length && !closed ? <span className="offer-pill">{team ? <Users size={15} aria-hidden="true" /> : pool.slice(0, 3).map(c => <Avatar key={c.id} person={c} size={18} />)}
                        <span>Available · {label}</span></span> : <span className="muted">Unassigned</span>}
            </button></PopoverTrigger>
            <AssignmentEditor choices={choices} assigneeId={assigneeId} selected={selected} setSelected={setSelected} busy={busy} error={error} giveBack={giveBack} save={patch => save("tasks.update", patch)} />
        </Popover>}
        {(detail || queue) && take}
        {detail && giveBack}
        {!open && error && <span role="alert">{error}</span>}
    </div>;
}

function AssignmentEditor({ choices, assigneeId, selected, setSelected, busy, error, giveBack, save }: {
    choices: Choice[]; assigneeId?: string | null; selected: string[]; setSelected: (ids: string[]) => void;
    busy: boolean; error?: string; giveBack?: React.ReactNode; save: (patch: TaskData) => Promise<void>;
}) {
    return <PopoverContent className="offer-editor" aria-label="Change assignee">
        <strong>Assign to</strong>
        <div role="listbox" aria-label="Assign to" className="offer-options">
            <button type="button" role="option" aria-selected={!assigneeId} disabled={busy} onClick={() => void save({ assigneeId: null })}>Unassigned</button>
            {choices.filter(c => !c.disabled && c.kind !== "team").map(c => <button type="button" key={c.id} role="option" aria-selected={assigneeId === c.id} disabled={busy} onClick={() => void save({ assigneeId: c.id })}><Avatar person={c} size={18} />{c.name}{c.kind === "agent" && " (agent)"}</button>)}
        </div>
        <strong>Make available to</strong>
        <MemberPicker choices={choices} selected={selected} onChange={setSelected} />
        <div className="board-toolbar"><Button type="button" size="sm" disabled={busy || selected.length > 50} onClick={() => void save({ availableTo: selected })}>Save</Button>{giveBack}</div>
        {selected.length > 50 && <p role="alert">Choose up to 50 people, agents or teams.</p>}
        {error && <p role="alert">{error}</p>}
    </PopoverContent>;
}

export function BulkAssignee({ apply }: { apply: (patch: TaskData) => Promise<void> }) {
    const choices = useChoices();
    const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [selected, setSelected] = useState<string[]>([]);
    const save = async (patch: TaskData) => {
        setBusy(true);
        try {
            // An explicit bulk offer also reopens rows already held from this same pool.
            await apply(patch.availableTo?.length ? { ...patch, assigneeId: null } : patch);
            setOpen(false);
        } finally { setBusy(false); }
    };
    return <Popover open={open} onOpenChange={next => { setSelected([]); setOpen(next); }}>
        <PopoverTrigger asChild><Button type="button" size="sm" variant="outline" disabled={busy}>Assignee...</Button></PopoverTrigger>
        <AssignmentEditor choices={choices} selected={selected} setSelected={setSelected} busy={busy} save={save} />
    </Popover>;
}
