"use client";
import { PageHeader } from "./PageHeader";
import Link from "next/link";
import { useState } from "react";
import { Plus, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "./workspace-data";
import { api, operationKey } from "./api";
import { ListSkeleton } from "./Loading";
import type { Board } from "@/modules/tasks/service";

/** Every board in the project. A board owns its task key prefix, timezone, statuses and custom
 *  fields; tasks always belong to one board. Administrators create boards here and open each
 *  board's settings from its gear. */
export function BoardsClient() {
    const workspace = useWorkspace(), boards = workspace.boards, admin = workspace.me.role === "admin", [error, setError] = useState(""), [creating, setCreating] = useState(false);
    const [name, setName] = useState(""), [key, setKey] = useState(""), [timezone, setTimezone] = useState("America/New_York"), [busy, setBusy] = useState(false);
    const create = async (event: React.FormEvent) => {
        event.preventDefault(); setBusy(true); setError("");
        try { await api("boards.create", { name, key, timezone, idempotencyKey: operationKey() }); setName(""); setKey(""); setCreating(false); }
        catch (e) { setError(e instanceof Error ? e.message : "Create failed"); }
        finally { setBusy(false); }
    };
    const active = boards?.filter(b => !b.archived) ?? [], archived = boards?.filter(b => b.archived) ?? [];
    return <main className="pact-page boards-page">
        <PageHeader title="Boards" lede="A board is where tasks live. Each one has its own task keys, timezone, statuses and custom fields, and agents are granted access board by board." actions={admin && <Button onClick={() => setCreating(open => !open)} aria-expanded={creating}><Plus size={15} />New board</Button>} />
        {(error || workspace.error) && <p role="alert">{error || workspace.error}</p>}
        {creating && admin && <form className="pact-form board-create" onSubmit={create} aria-label="Create a board">
            <h2>Create a board</h2>
            <label>Name<input required maxLength={120} value={name} onChange={e => setName(e.target.value)} placeholder="Operations" /></label>
            <label>Board key<input required pattern="[A-Z][A-Z0-9]{1,15}" value={key} onChange={e => setKey(e.target.value.toUpperCase())} placeholder="OPS" /><small className="muted">Uppercase letters and digits. It starts as the board's task key prefix and cannot change later. The prefix can, in board settings.</small></label>
            <label>Timezone<input required value={timezone} onChange={e => setTimezone(e.target.value)} placeholder="America/New_York" /><small className="muted">Governs due dates and any scheduled tasks on this board.</small></label>
            <div className="admin-actions"><Button disabled={busy || !name.trim() || !key}>Create board</Button><Button type="button" variant="ghost" onClick={() => setCreating(false)}>Cancel</Button></div>
        </form>}
        {!boards && !workspace.error && <ListSkeleton rows={2} />}
        {boards && !boards.length && <p>No boards yet.{admin ? " Create the first board to start tracking tasks." : " An administrator creates the first board."}</p>}
        {active.length > 0 && <div className="card-grid board-grid">{active.map(board => <BoardCard key={board.id} board={board} admin={admin} />)}</div>}
        {archived.length > 0 && <><h2>Archived boards</h2><div className="card-grid board-grid">{archived.map(board => <BoardCard key={board.id} board={board} admin={admin} />)}</div></>}
    </main>;
}

function BoardCard({ board, admin }: { board: Board; admin: boolean }) {
    const fields = board.definition.fields.filter(f => !f.retired).length;
    return <article className="card board-card" aria-label={board.name}>
        <div className="board-card-head"><Link href={`/tasks?boardId=${board.id}`}><strong>{board.name}</strong></Link>
            {admin && <Link className="board-card-gear" href={`/boards/${board.id}/settings`} aria-label={`Settings for ${board.name}`} title="Board settings"><Settings2 size={16} /></Link>}</div>
        <small>{board.key}, {board.timezone}{board.archived ? ", archived" : ""}</small>
        <small className="library-count">{board.definition.statuses.length} statuses, {fields} custom field{fields === 1 ? "" : "s"}</small>
        <p className="board-card-links"><Link href={`/tasks?boardId=${board.id}`}>Open tasks</Link><Link href={`/activity?boardId=${board.id}`}>Activity</Link></p>
    </article>;
}
